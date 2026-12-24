// SPDX-License-Identifier: MIT

/**
 * The agent loop: discover, compare, push, wait — for as long as the process lives.
 *
 * Everything that decides *when* comes from the server. The `202` configuration
 * carries the interval, the resource cap and the scope status, and this loop
 * obeys all three: it waits what it is told, truncates what it is told, and a
 * scope that is not approved yet is asked about without discovering anything,
 * then pushed to in the very cycle that finds it approved.
 *
 * Two properties make a long-running agent cheap. An estate whose content hash
 * has not moved sends a signed heartbeat instead of a snapshot — an unchanged
 * estate writes no bytes — and the sequence number is derived from the clock, so
 * a restart resumes with a strictly larger `seq` while the agent persists
 * nothing but its key.
 *
 * An estate the server does not take — it is overloaded, it limits its callers,
 * it cannot be reached — is kept and sent again after a back-off. It is
 * discovered again only once it is as old as the server's interval: a server
 * in trouble must not cost the customer one reading of the cloud per attempt.
 *
 * A key the server refuses does not end the process. A supervisor would start
 * it again, it would discover the whole estate again, and be refused again:
 * the same wait, at the cost of a restart loop. The agent reads its key again
 * where it is kept — a rotation may have put another one there — and
 * otherwise says which fingerprint to arm and asks again later, discovering
 * nothing until the key is taken. A `hello` the server puts off, or takes for a
 * scope that waits for approval, is held the same way.
 *
 * A run that ends (`--once`) answers for its last cycle: it is a success only
 * if the server took that cycle's message, or holds the scope for approval.
 */
import type { Coverage } from '@mihari/cloudmap';
import { buildEnvelope } from '@mihari/cloudmap/protocol';
import type { AgentConfig, EnvelopeKind, Heartbeat } from '@mihari/cloudmap/protocol';

import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { describeError, exitCodeFor } from '../errors.js';
import type { CliError } from '../errors.js';
import { acceptedOf, configOf, failureFor, fetchConfig, lastSeqOf, sourceIdOf } from '../push/client.js';
import type { IngestResponse } from '../push/client.js';
import type { SigningIdentity } from '../push/credentials.js';
import { buildHello, scopeOf } from '../push/envelope.js';
import { reportRedactions } from '../push/redactions.js';
import { prepareChunks, sendChunk, sendControl } from '../push/session.js';
import type { SessionConfig } from '../push/session.js';
import { EXIT_OK, EXIT_PARTIAL, EXIT_REFUSED } from '../usage.js';
import { intervalOf, MAX_DELAY_MS, paceFor } from './backoff.js';
import type { Pacing } from './backoff.js';
import { withCoverage } from './discovery.js';
import type { Discovery } from './discovery.js';
import { applyServerLimits } from './limits.js';

/** The server does not know this `(source, agent)` pair yet. */
export const HELLO_REQUIRED = 'HELLO_REQUIRED';
/** The scope is pinned to another key than the one the agent signs with. */
export const AGENT_KEY_MISMATCH = 'AGENT_KEY_MISMATCH';
/** Somebody disabled the scope: nothing is taken from it until it is enabled. */
const SCOPE_DISABLED = 'SCOPE_DISABLED';
/** The source spent its bytes for the day: nothing is taken from it before some of them are a day old. */
const BYTE_BUDGET = 'BYTE_BUDGET';

/** How long the agent waits before it presents again a key the server refuses. */
export const KEY_REFUSED_DELAY_MS = 60_000;

/** How the loop reacts to one response. */
export type ResponseVerdict = 'ok' | 'hello' | 'retry' | 'fatal';

/** Statuses below 500 that mean "wait and try again" rather than "stop". */
const RETRY_STATUSES: ReadonlySet<number> = new Set([402, 408, 425, 429]);

/**
 * Classifies one ingest response for a process that must survive the night.
 * Every 5xx is a "try again", those a proxy in front of the server answers for
 * it included.
 */
export const verdictFor = (response: IngestResponse): ResponseVerdict => {
  if (response.status < 400) return 'ok';
  if (response.status === 403 && response.errorCode === HELLO_REQUIRED) return 'hello';
  if (response.status >= 500 || RETRY_STATUSES.has(response.status)) return 'retry';
  return 'fatal';
};

/** What one agent run needs. Credentials are resolved before it starts. */
export interface AgentOptions {
  readonly session: Omit<SessionConfig, 'sourceId' | 'scope'>;
  readonly discovery: Discovery;
  /** Envelope kind of every push; `snapshot` for a live agent. */
  readonly kind?: EnvelopeKind;
  /** Stop after this many cycles; `--once` is 1. Unbounded when absent. */
  readonly maxCycles?: number | undefined;
  /** Local fallbacks, used until the server sends its own configuration. */
  readonly config?: Partial<AgentConfig> | undefined;
  /** Coverage rows to add to every snapshot — the start-up self-check's findings. */
  readonly coverage?: readonly Coverage[] | undefined;
  /**
   * Reads the key again where it is kept, when there is such a place; asked
   * when the server refuses the key in use. A pod's Secret can hold a rotated
   * key the running agent has not read. `undefined` when the store is empty.
   */
  readonly reloadKey?: (() => Promise<SigningIdentity | undefined>) | undefined;
}

/** What `hello` is built from: the discovered snapshot. */
type HelloFrom = Parameters<typeof buildHello>[0];

/** Who signs, and under which agent id. */
type Signer = Pick<SessionConfig, 'key' | 'agent'>;

/** A `hello` that did not open the way to a push: what it is sent again with, without a discovery. */
interface HeldHello {
  readonly from: HelloFrom;
  /** The key is refused until someone arms it, the scope waits for someone to approve it, or the server asked to come back later. */
  readonly because: 'key' | 'approval' | 'later';
}

/** An estate the server has not taken yet: what is sent again without a discovery. */
interface UnsentEstate {
  readonly snapshot: HelloFrom;
  /** When its discovery ended, on the clock of {@link AgentDeps.now}. */
  readonly discoveredAt: number;
}

/** Injected surroundings, so the loop is tested without a real clock. */
export interface AgentDeps {
  readonly io: CliIo;
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly random?: () => number;
}

/** What the run did. */
export interface AgentSummary {
  readonly cycles: number;
  readonly pushes: number;
  readonly heartbeats: number;
  readonly exitCode: number;
}

interface LoopState {
  readonly config: Partial<AgentConfig>;
  readonly sourceId?: string | undefined;
  readonly scope?: string | undefined;
  readonly lastHash?: string | undefined;
  readonly lastSeq: number;
  readonly attempt: number;
  readonly helloSent: boolean;
  readonly pushes: number;
  readonly heartbeats: number;
  readonly status: 'complete' | 'partial';
  readonly stop: boolean;
  /** The key read again from its store, once the one the session started with was refused. */
  readonly signer?: Signer | undefined;
  readonly held?: HeldHello | undefined;
  /** The last estate discovered, until the server takes it. */
  readonly unsent?: UnsentEstate | undefined;
  /** The agent id an administrator was asked to approve, for as long as the wait for it lasts. */
  readonly announced?: string | undefined;
  /** Exit code of a run that would end now, when the server did not take the last cycle's message. */
  readonly failure?: number | undefined;
}

const MS_PER_SEC = 1000;

const initialState: LoopState = Object.freeze({
  config: {},
  lastSeq: 0,
  attempt: 0,
  helloSent: false,
  pushes: 0,
  heartbeats: 0,
  status: 'complete' as const,
  stop: false,
});

/** Sequence numbers come from the clock, so a restart never repeats one. */
const nextSeq = (state: LoopState, now: number): number => Math.max(state.lastSeq + 1, Math.floor(now / MS_PER_SEC));

const merge = (state: LoopState, response: IngestResponse): LoopState => ({
  ...state,
  config: { ...state.config, ...configOf(response.body) },
  sourceId: sourceIdOf(response.body) ?? state.sourceId,
  // Never lower: the clock may have gone backwards, the server's counter never does.
  lastSeq: Math.max(state.lastSeq, lastSeqOf(response.body) ?? 0),
});

const sessionOf = (options: AgentOptions, state: LoopState): SessionConfig => ({
  ...options.session,
  ...(state.signer ?? {}),
  sourceId: state.sourceId ?? '',
  scope: state.scope ?? '',
});

/** The agent as the server knows it: the session's, or the one of the key read again. */
const agentOf = (options: AgentOptions, state: LoopState): SessionConfig['agent'] => state.signer?.agent ?? options.session.agent;

/** `true` once the server took the `hello` for a scope that is approved and not disabled: it may be sent the estate. */
const mayPush = (state: LoopState): boolean => state.held === undefined && state.config.scopeStatus !== 'disabled';

/**
 * Holds a `hello` the server answers with "later", at either of its two
 * questions; any other refusal is thrown.
 */
const putOff = (route: 'config' | 'hello', response: IngestResponse, state: LoopState, from: HelloFrom, deps: AgentDeps): LoopState => {
  const failure = failureFor(route, response);
  if (verdictFor(response) !== 'retry') throw failure;
  note(deps.io, failure.message);
  return { ...state, helloSent: false, held: { from, because: 'later' }, failure: failure.exitCode };
};

/**
 * Holds the `hello` of a scope that waits for approval, and says which
 * fingerprint to confirm: once for each key and each wait.
 *
 * It is `hello` that is said again, not `config` that is asked: `config`
 * answers `pending` for a scope the server does not know as well, so an agent
 * whose source was rejected would wait for the approval of nothing. A `hello`
 * for a scope that waits changes nothing on the server, and opens one that is gone.
 */
const awaitApproval = (options: AgentOptions, state: LoopState, from: HelloFrom, deps: AgentDeps): LoopState => {
  const { id } = agentOf(options, state);
  if (state.announced !== id) {
    line(deps.io, `Fingerprint: ${id.toUpperCase()}`);
    note(deps.io, 'The scope is pending: an administrator must confirm that fingerprint before this agent is accepted.');
  }
  return {
    ...state,
    helloSent: false,
    held: { from, because: 'approval' },
    announced: id,
    failure: undefined,
    // The server holds nothing of a scope that waits for approval, whatever was
    // pushed to it before it was deleted: what follows the approval is a push.
    lastHash: undefined,
    // That push reads the estate again: an approval can take days.
    unsent: undefined,
    config: { ...state.config, scopeStatus: 'pending' },
  };
};

/**
 * Sends `hello`, after asking `GET config` — token only — for the `sourceId`
 * its signature is bound to when it is not known yet. A scope that is not
 * approved is waited for ({@link awaitApproval}); a key the server refuses is
 * read again from its store, or waited with ({@link refusedKey}); a question
 * the server puts off is asked again at the next cycle; a scope that was
 * disabled ends the run, as its configuration would.
 *
 * @param reread - whether the store may still be asked for another key: once
 *   per `hello`, so a store that never answers twice the same cannot hold it.
 */
const sayHello = async (options: AgentOptions, state: LoopState, from: HelloFrom, deps: AgentDeps, reread = true): Promise<LoopState> => {
  let known = state;
  if (known.sourceId === undefined) {
    const config = await fetchConfig(options.session.baseUrl, options.session.token, known.scope ?? '');
    if (config.status >= 400) return putOff('config', config, known, from, deps);
    known = merge(known, config);
  }
  const response = await sendControl(sessionOf(options, known), 'hello', buildHello(from, agentOf(options, known)), nextSeq(known, deps.now()));
  if (response.status === 409 && response.errorCode === AGENT_KEY_MISMATCH) {
    return await refusedKey(options, known, from, deps, reread, failureFor('hello', response));
  }
  if (response.status === 403 && response.errorCode === SCOPE_DISABLED) {
    return { ...known, held: undefined, config: { ...known.config, scopeStatus: 'disabled', reason: failureFor('hello', response).message } };
  }
  if (response.status >= 400) return putOff('hello', response, known, from, deps);
  const merged = merge(known, response);
  return acceptedOf(response.body) === false || merged.config.scopeStatus === 'pending'
    ? awaitApproval(options, merged, from, deps)
    : { ...merged, held: undefined, announced: undefined, helloSent: true };
};

/**
 * The server refuses the key: the scope is pinned to another one.
 *
 * Two causes look the same from here. The key was rotated by another process
 * (`agent --rotate-key` run beside this one) and the store holds the new one:
 * the agent takes it and says hello again, once. Or the key in the store is
 * the refused one — the store lost the approved key, or the scope was re-pinned
 * — and only an owner or admin can settle it: the agent repeats what the server
 * asks for, says which fingerprint is its own and waits, without discovering.
 */
const refusedKey = async (options: AgentOptions, state: LoopState, from: HelloFrom, deps: AgentDeps, reread: boolean, refusal: CliError): Promise<LoopState> => {
  const current = agentOf(options, state);
  const stored = reread ? await storedKey(options, deps) : undefined;
  if (stored !== undefined && stored.agentId !== current.id) {
    note(deps.io, `the key this agent held is refused and its store holds another one: signing with ${stored.agentId.toUpperCase()} from now on`);
    const signer: Signer = { key: stored, agent: { ...current, id: stored.agentId, publicKey: stored.publicKey } };
    return await sayHello(options, { ...state, signer }, from, deps, false);
  }
  line(deps.io, `Fingerprint: ${current.id.toUpperCase()}`);
  note(deps.io, refusal.message);
  note(
    deps.io,
    'The server refuses this key. In Mihari > Infrastructure > Sources, an owner or admin arms the fingerprint above ("Arm next key" in the Key tab), or rejects the source if it was never approved.',
  );
  return { ...state, helloSent: false, held: { from, because: 'key' }, unsent: undefined, announced: undefined, failure: refusal.exitCode };
};

/**
 * The key the store holds now. A store that cannot be read is not a reason to
 * stop: the agent still has the key it holds, and an administrator may arm it.
 */
const storedKey = async (options: AgentOptions, deps: AgentDeps): Promise<SigningIdentity | undefined> => {
  try {
    return await options.reloadKey?.();
  } catch (error) {
    note(deps.io, `the key could not be read again: ${describeError(error)}`);
    return undefined;
  }
};

/**
 * The server does not take a message for now: its estate stays at hand, and is
 * sent again after a back-off. Not when the daily byte budget is spent: it comes
 * back over hours, and every attempt would upload the estate for nothing. The
 * next one is an interval later, with the estate of that moment.
 */
const notTaken = (what: string, response: IngestResponse, state: LoopState, deps: AgentDeps): LoopState => {
  const failure = failureFor(what, response);
  note(deps.io, failure.message);
  return { ...merge(state, response), unsent: response.errorCode === BYTE_BUDGET ? undefined : state.unsent, failure: failure.exitCode };
};

/** A heartbeat is the whole message an unchanged estate sends. */
const beat = async (options: AgentOptions, state: LoopState, deps: AgentDeps): Promise<LoopState> => {
  const agent = agentOf(options, state);
  const body: Heartbeat = {
    agent: { id: agent.id, version: agent.version },
    scope: { externalId: state.scope ?? '' },
    stats: { pushes: state.pushes },
  };
  const seq = nextSeq(state, deps.now());
  const response = await sendControl(sessionOf(options, state), 'heartbeat', body, seq);
  const verdict = verdictFor(response);
  if (verdict === 'fatal') throw failureFor('heartbeat', response);
  if (verdict === 'hello') return { ...state, helloSent: false };
  if (verdict === 'retry') return notTaken('heartbeat', response, state, deps);
  const merged = merge(state, response);
  const taken = acceptedOf(response.body) === false ? 0 : 1;
  return { ...merged, unsent: undefined, heartbeats: state.heartbeats + taken, lastSeq: Math.max(merged.lastSeq, seq) };
};

/** Result of one push attempt: the state to keep, and whether it must be retried. */
interface PushOutcome {
  readonly state: LoopState;
  readonly retry: boolean;
}

/** Sends every chunk of one envelope, stopping at the first response that is not `ok`. */
const sendChunks = async (options: AgentOptions, state: LoopState, snapshotHash: string, seq: number, deps: AgentDeps, chunks: Awaited<ReturnType<typeof prepareChunks>>): Promise<PushOutcome> => {
  const kind = options.kind ?? 'snapshot';
  let current = state;
  for (const chunk of chunks) {
    const response = await sendChunk(sessionOf(options, current), kind, chunk);
    const verdict = verdictFor(response);
    if (verdict === 'fatal') throw failureFor(`chunk ${String(chunk.index + 1)}/${String(chunk.total)}`, response);
    if (verdict === 'hello') return { state: { ...current, helloSent: false }, retry: true };
    if (verdict === 'retry') {
      const refused = notTaken(kind, response, current, deps);
      // The next attempt is another message: its limits may have moved, and chunks of this one may have landed.
      return { state: { ...refused, lastSeq: Math.max(refused.lastSeq, seq) }, retry: true };
    }
    if (acceptedOf(response.body) === false) {
      const answered = { ...merge(current, response), lastHash: undefined, failure: EXIT_REFUSED };
      // Nothing is wrong with the seq of a scope that waits for approval: `awaitApproval` says what is.
      if (answered.config.scopeStatus === 'pending') return { state: answered, retry: true };
      // A 2xx the server did not act on. It answers this for any seq at or below
      // the one it already holds, so recording lastHash here would convince the
      // agent the estate is up to date and downgrade every later cycle to a
      // heartbeat — the map freezing while the log says "pushed".
      note(deps.io, `server did not accept seq ${String(seq)} (it holds ${String(lastSeqOf(response.body) ?? seq)}); retrying with a higher one`);
      return { state: answered, retry: true };
    }
    current = merge(current, response);
  }
  return { state: { ...current, unsent: undefined, lastHash: snapshotHash, lastSeq: Math.max(current.lastSeq, seq), pushes: current.pushes + 1 }, retry: false };
};

/** What a cycle sent: the state to keep, and whether the server asked for a `hello` instead of taking it. */
interface Delivery {
  readonly state: LoopState;
  readonly helloRequired: boolean;
}

/** Sends the one message of a cycle: a heartbeat for an unchanged estate, the snapshot otherwise. */
const deliver = async (options: AgentOptions, state: LoopState, snapshot: HelloFrom, deps: AgentDeps): Promise<Delivery> => {
  if (snapshot.id === state.lastHash) {
    note(deps.io, 'estate unchanged; sending a heartbeat instead of a snapshot');
    const beaten = await beat(options, state, deps);
    return { state: beaten, helloRequired: !beaten.helloSent };
  }
  const seq = nextSeq(state, deps.now());
  const envelope = buildEnvelope({ snapshot, agent: agentOf(options, state), seq, kind: options.kind ?? 'snapshot' });
  const chunks = await prepareChunks(sessionOf(options, state), envelope);
  const pushed = await sendChunks(options, state, snapshot.id, seq, deps, chunks);
  if (!pushed.retry) line(deps.io, `pushed seq ${String(seq)}: ${String(snapshot.resources.length)} resources, ${String(snapshot.relationships.length)} relationships`);
  return { state: pushed.state, helloRequired: !pushed.state.helloSent };
};

/** A state with an estate to send. */
type Holding = LoopState & { readonly unsent: UnsentEstate };

/** The estate the server has not taken yet, or the one discovered now when there is none or a discovery is due. */
const holdEstate = async (options: AgentOptions, state: LoopState, deps: AgentDeps): Promise<Holding> => {
  const { unsent } = state;
  if (unsent !== undefined && deps.now() - unsent.discoveredAt < intervalOf(state.config)) return { ...state, unsent };
  const { snapshot, status, redactions } = withCoverage(await options.discovery.discover(), options.coverage ?? []);
  reportRedactions(redactions, deps.io, `${options.discovery.describe} handed over unscrubbed data`);
  return { ...state, scope: scopeOf(snapshot).externalId, status, unsent: { snapshot, discoveredAt: deps.now() } };
};

/** Applies the server's limits to the estate, and pushes what is left when it changed. */
const pushEstate = async (options: AgentOptions, state: LoopState, estate: HelloFrom, deps: AgentDeps): Promise<LoopState> => {
  const limited = await applyServerLimits(estate, state.config);
  if (limited.dropped > 0) note(deps.io, `server cap: ${String(limited.dropped)} resource(s) left out of this push`);
  if (limited.excluded > 0) note(deps.io, `server exclusions: ${String(limited.excluded)} resource(s) of excluded kinds left out`);

  // A scope disabled and enabled since the last message is known, and waits for approval again.
  const settled = (after: LoopState): LoopState => (after.config.scopeStatus === 'pending' ? awaitApproval(options, after, estate, deps) : after);
  const sent = await deliver(options, state, limited.snapshot, deps);
  if (!sent.helloRequired) return settled(sent.state);
  // The server no longer knows this pair: the key was rotated beside this
  // agent, or the scope was re-pinned. The snapshot is at hand, so hello is
  // said now and the message sent once more, rather than an interval later.
  // Once: a server that keeps asking is asked again an interval later, since
  // each attempt sends it the estate twice.
  const again = await sayHello(options, sent.state, estate, deps);
  if (!mayPush(again)) return again;
  const resent = await deliver(options, again, limited.snapshot, deps);
  return resent.helloRequired ? { ...resent.state, unsent: undefined, failure: EXIT_REFUSED } : settled(resent.state);
};

/** The next wait: a refused key has its own, whatever the server's configuration says. */
const paceOf = (state: LoopState, deps: AgentDeps): Pacing => {
  if (state.held?.because === 'key') {
    return { delayMs: KEY_REFUSED_DELAY_MS, stop: false, reason: 'key refused; asking again without discovering' };
  }
  // A `hello` the server puts off waits for the server, not for somebody, even
  // where the last status it gave is `pending`: the wait is a back-off.
  const putOffWhilePending = state.held?.because === 'later' && state.config.scopeStatus === 'pending';
  const config = putOffWhilePending ? { ...state.config, scopeStatus: 'active' as const } : state.config;
  // An estate is sent again within the interval it is due in. A `hello` is not
  // tied to one, and servers count those that may open a scope by the hour.
  const maxMs = state.helloSent ? Math.min(MAX_DELAY_MS, intervalOf(config)) : MAX_DELAY_MS;
  return paceFor(config, { attempt: state.attempt, maxMs, ...(deps.random === undefined ? {} : { random: deps.random }) });
};

/**
 * Runs one cycle and turns a survivable failure into a back-off.
 *
 * A cycle that starts with a held `hello` — a key to arm, a scope to approve, a
 * server to wait for — says it again first, without discovering. The cycle that
 * gets the answer goes on to push: whoever approved the source is watching for
 * its inventory, and the server's interval only spaces one push from the next.
 */
const runCycle = async (options: AgentOptions, state: LoopState, deps: AgentDeps): Promise<LoopState> => {
  // What a failure falls back to. The answer waited for moves it: what fails
  // afterwards is neither the key nor the approval, and starts its own back-off.
  let reached: LoopState = { ...state, failure: undefined };
  try {
    if (reached.held !== undefined) {
      reached = await sayHello(options, reached, reached.held.from, deps);
      if (!mayPush(reached)) return paced(reached, state);
      reached = { ...reached, attempt: 0 };
    }
    const before = reached;
    const holding = await holdEstate(options, before, deps);
    const { snapshot } = holding.unsent;
    // From here on, what fails keeps the estate: the next cycle sends it, not another discovery.
    reached = holding;
    if (!reached.helloSent) {
      // Held until the server takes it: one that is lost is said again first, and the age of the estate is judged after.
      reached = { ...holding, held: { from: snapshot, because: 'later' } };
      reached = await sayHello(options, reached, snapshot, deps);
    }
    return paced(mayPush(reached) ? await pushEstate(options, reached, snapshot, deps) : reached, before);
  } catch (error) {
    if (isFatal(error)) throw error;
    note(deps.io, `cycle failed: ${describeError(error)}`);
    return { ...reached, attempt: reached.attempt + 1, failure: exitCodeFor(error) };
  }
};

/** `true` when the server has yet to take something: the `hello` it put off, or the estate that was discovered. */
const awaitsServer = (state: LoopState): boolean => state.held?.because === 'later' || state.unsent !== undefined;

/** Counts how many times in a row the server did not take what it was sent, which is what the loop backs off by; anything else starts again from none. */
const paced = (next: LoopState, before: LoopState): LoopState => {
  if (!awaitsServer(next)) return { ...next, attempt: 0 };
  return { ...next, attempt: awaitsServer(before) ? before.attempt + 1 : 1 };
};

/** Exit codes that stop the agent instead of being retried: bad credentials and server refusals. */
const isFatal = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'exitCode' in error && typeof (error as { exitCode: unknown }).exitCode === 'number'
    ? (error as { exitCode: number }).exitCode >= 4
    : false;

/**
 * Runs the agent until its cycle budget is spent, its scope is disabled, or a
 * fatal failure stops it.
 *
 * @param options - endpoint, identity and discovery source.
 * @param deps - output, clock and sleep, injected so a test drives them.
 * @returns what the run did and the exit code to return.
 */
export const runAgent = async (options: AgentOptions, deps: AgentDeps): Promise<AgentSummary> => {
  let state: LoopState = {
    ...initialState,
    config: { ...options.config },
  };
  let cycles = 0;
  const budget = options.maxCycles ?? Number.POSITIVE_INFINITY;

  while (cycles < budget) {
    state = await runCycle(options, state, deps);
    cycles += 1;
    const pace = paceOf(state, deps);
    if (pace.stop) {
      note(deps.io, pace.reason);
      return { cycles, pushes: state.pushes, heartbeats: state.heartbeats, exitCode: EXIT_REFUSED };
    }
    if (cycles >= budget) break;
    note(deps.io, `next cycle in ${String(Math.round(pace.delayMs / MS_PER_SEC))}s (${pace.reason})`);
    await deps.sleep(pace.delayMs);
  }

  return {
    cycles,
    pushes: state.pushes,
    heartbeats: state.heartbeats,
    exitCode: state.failure ?? (state.status === 'partial' ? EXIT_PARTIAL : EXIT_OK),
  };
};
