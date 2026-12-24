// SPDX-License-Identifier: MIT

/**
 * The provider plugin contract of 03-ARCHITECTURE.md §3.
 *
 * One interface, in the SDK-free core, that every discovery provider package
 * implements: `@mihari/cloudmap-aws`, `@mihari/cloudmap-k8s`, and whatever a
 * host writes for a cloud this repository has never heard of. Nothing here
 * imports a cloud SDK, opens a socket or reads a credential — the file is types
 * plus one structural validator, so the core stays the neutral vocabulary the
 * two sides agree on rather than a dependency either of them inherits.
 *
 * Three properties are load-bearing:
 *
 * - **Structural, never nominal.** A provider satisfies this by *shape*. It
 *   does not `implements DiscoveryProvider`, does not subclass anything and
 *   gains no import it did not already have; a package can even be compiled
 *   against a core it never mentions. That is what keeps the contract free.
 * - **Streaming, not materialising.** `discover()` returns an
 *   `AsyncIterable<Batch>` so a consumer writes NDJSON, chunks a push or draws
 *   a partial map while the estate is still being read. A provider that has to
 *   build everything first can still conform by yielding one batch, but the
 *   type says out loud what the contract is aiming at.
 * - **No credential surface.** {@link DiscoverOptions} carries no key, secret,
 *   token or profile. A provider uses the ambient credential chain of the
 *   process it runs in; there is no member here through which a secret could be
 *   passed, which is the interface-level half of the §3 credentials rule.
 *
 * @example
 * ```ts
 * import { assertDiscoveryProvider } from '@mihari/cloudmap';
 *
 * const provider = assertDiscoveryProvider(await import('@mihari/cloudmap-aws'), '@mihari/cloudmap-aws');
 * for await (const batch of provider.discover({ scope: 'self', signal: AbortSignal.timeout(600_000) })) {
 *   write(batch);
 * }
 * ```
 */
import { CloudmapError } from './errors.js';
import type { Kind } from './model/kinds.js';
import type { Relationship } from './model/relationship.js';
import { PROVIDER_IDS } from './model/resource.js';
import type { ProviderId, Resource, ScopeRef } from './model/resource.js';
import type { Coverage } from './model/snapshot.js';
import type { PolicyFormat } from './policy/types.js';

/** How wide a run reaches: the caller's own account, or every account it can see. */
export const DISCOVERY_SCOPES = Object.freeze(['self', 'account'] as const);

/** One of {@link DISCOVERY_SCOPES}. */
export type DiscoveryScope = (typeof DISCOVERY_SCOPES)[number];

/** Fan-out ceiling of one run; §3's default is 4 regions × 3 services. */
export interface DiscoverConcurrency {
  readonly regions: number;
  readonly services: number;
}

/** Reported after each (region, service) unit, while the run is still going. */
export interface DiscoverProgress {
  /** Absent for an API called once per partition rather than once per region. */
  readonly region?: string | undefined;
  readonly service: string;
  /** Resources this unit contributed. */
  readonly count: number;
  readonly coverage: readonly Coverage[];
}

/**
 * The previous run's resource ids.
 *
 * A provider still emits full batches when this is set: delta computation is
 * `diffSnapshots()` in the agent, never the provider's job (§3, "Deltas"). The
 * member exists so a provider *may* skip work it can prove is unchanged.
 */
export interface PreviousRun {
  readonly ids: ReadonlySet<string>;
}

/**
 * What a caller asks a provider for. Deliberately credential-free.
 *
 * Every optional member is `?: T | undefined` rather than `?: T` because the
 * repository compiles with `exactOptionalPropertyTypes`: a caller building
 * options by spreading may legitimately hand over an explicit `undefined`.
 */
export interface DiscoverOptions {
  readonly scope: DiscoveryScope;
  /** Restricts the region loop; a name the account cannot use is a coverage row, never a throw. */
  readonly regions?: readonly string[] | undefined;
  /** Restricts the services; the names are the provider's own service keys. */
  readonly services?: readonly string[] | undefined;
  /** Kinds the caller does not want normalised at all. */
  readonly excludedKinds?: readonly Kind[] | undefined;
  /** Resource-count preflight: above this the provider stops and reports `truncated`. */
  readonly maxResources?: number | undefined;
  readonly concurrency?: DiscoverConcurrency | undefined;
  /** Cancellation, required: callers pass `AbortSignal.timeout(10 min)` per region. */
  readonly signal: AbortSignal;
  readonly onProgress?: ((progress: DiscoverProgress) => void) | undefined;
  readonly previous?: PreviousRun | undefined;
}

/** The cancellation channel alone: what `describeScope` and `selfCheck` take. */
export type SignalOptions = Pick<DiscoverOptions, 'signal'>;

/**
 * One unit of discovery — conventionally one (region, service) pair.
 *
 * Batches are ordered by `(region, service, nativeId)` and carry no timestamp
 * of their own, so two runs over an unchanged estate produce the same bytes.
 * Coverage travels *with* the batch: a denied service is a row here, and the
 * run that contains it is `partial`, never `failed`.
 */
export interface Batch {
  readonly resources: readonly Resource[];
  readonly relationships: readonly Relationship[];
  readonly coverage: readonly Coverage[];
}

/**
 * What a provider can say about its estate before reading it.
 *
 * `scope` is a {@link ScopeRef} — the discovered-scope shape of
 * `Snapshot.scopes[]` and the wire envelope — and not the per-resource
 * `Scope`, which is a placement (`account`/`region`/`zone`) and has nowhere to
 * put a cluster's display name or platform. §3's prose says "Scope"; the model
 * that shipped splits the two, and this is the half a caller can push.
 */
export interface ScopeDescription {
  readonly scope: ScopeRef;
  /** Cheap per-type counts, when the provider has an index that can answer without a full read. */
  readonly counts?: Readonly<Record<string, number>> | undefined;
  /** The principal the run would use: a role ARN, a service-account name. Never a secret. */
  readonly identity: string;
}

/**
 * One least-privilege policy document a provider prints.
 *
 * Structurally a subset of the engine's `PolicyEntry`, so a package whose
 * `policy()` re-exports `policies.aws` conforms without restating anything.
 */
export interface ProviderPolicy {
  readonly format: PolicyFormat;
  readonly text: string;
}

/** What an optional start-up permission probe answers. */
export interface SelfCheckResult {
  /** `false` when the credentials in play grant more than discovery needs. */
  readonly ok: boolean;
  /** Write actions the principal holds that discovery never uses. */
  readonly excessWrites: readonly string[];
}

/**
 * The contract every discovery provider package satisfies.
 *
 * Mihari never implements this: the worker consumes pushed snapshots only
 * (ADR-2). It is the customer-side agent, the CLI and third-party packages that
 * do.
 */
export interface DiscoveryProvider {
  /** The provider this package speaks for; also the `provider` of every resource it emits. */
  readonly id: ProviderId;
  /**
   * Names the estate without reading it.
   *
   * @param options - the cancellation signal.
   * @returns the scope, the principal, and per-type counts when they are cheap.
   */
  describeScope(options: SignalOptions): Promise<ScopeDescription>;
  /**
   * Reads the estate, one batch at a time.
   *
   * @param options - see {@link DiscoverOptions}; never a credential.
   * @returns batches as they are produced; partial results are normal.
   */
  discover(options: DiscoverOptions): AsyncIterable<Batch>;
  /**
   * The least-privilege policy this provider needs, ready to print.
   *
   * @returns one document per format the provider supports.
   */
  policy(): readonly ProviderPolicy[];
  /**
   * Optional start-up probe of the credentials in play.
   *
   * @param options - the cancellation signal.
   * @returns whether the principal is scoped to discovery, and what it holds beyond it.
   */
  selfCheck?(options: SignalOptions): Promise<SelfCheckResult>;
}

/** Raised by {@link assertDiscoveryProvider} when an object is not a provider. */
export const E_PROVIDER_CONTRACT = 'E_PROVIDER_CONTRACT';

/** The members {@link checkDiscoveryProvider} looks for, in the order it reports them. */
export const PROVIDER_CONTRACT_MEMBERS = Object.freeze({
  required: Object.freeze(['describeScope', 'discover', 'policy'] as const),
  optional: Object.freeze(['selfCheck'] as const),
});

/** What {@link checkDiscoveryProvider} answers. */
export interface ProviderConformance {
  readonly ok: boolean;
  /** One line per member that is missing or of the wrong runtime type; empty when `ok`. */
  readonly problems: readonly string[];
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isProviderId = (value: unknown): value is ProviderId =>
  typeof value === 'string' && (PROVIDER_IDS as readonly string[]).includes(value);

const idProblem = (value: Readonly<Record<string, unknown>>): readonly string[] => {
  if (isProviderId(value['id'])) return [];
  return [`id ${JSON.stringify(value['id'] ?? null)} is not one of ${PROVIDER_IDS.join(', ')}`];
};

const memberProblems = (value: Readonly<Record<string, unknown>>): readonly string[] => [
  ...PROVIDER_CONTRACT_MEMBERS.required.filter((name) => typeof value[name] !== 'function').map((name) => `${name} is not a function`),
  ...PROVIDER_CONTRACT_MEMBERS.optional
    .filter((name) => value[name] !== undefined && typeof value[name] !== 'function')
    .map((name) => `${name} is present but is not a function`),
];

/**
 * Checks an object against the contract, structurally, without calling it.
 *
 * It is a shape check and nothing more: `discover()` is not invoked, so nothing
 * a provider might do on its first call can happen here. What this catches is
 * the failure a duck-typing consumer catches too late — a package built against
 * an older contract, or a `--provider-module` pointed at the wrong file — and
 * it names *every* problem at once so one run tells the operator the whole
 * story.
 *
 * @param value - any value; typically a freshly imported provider module.
 * @returns `{ ok: true, problems: [] }`, or every problem found.
 */
export const checkDiscoveryProvider = (value: unknown): ProviderConformance => {
  if (!isRecord(value)) return { ok: false, problems: Object.freeze(['not an object']) };
  const problems = Object.freeze([...idProblem(value), ...memberProblems(value)]);
  return { ok: problems.length === 0, problems };
};

/**
 * Type guard over {@link checkDiscoveryProvider}.
 *
 * @param value - any value.
 * @returns `true` when `value` has the shape of a {@link DiscoveryProvider}.
 */
export const isDiscoveryProvider = (value: unknown): value is DiscoveryProvider => checkDiscoveryProvider(value).ok;

/**
 * Narrows a value to a {@link DiscoveryProvider} or refuses it with a coded error.
 *
 * @param value - any value; typically a freshly imported provider module.
 * @param label - how to name the value in the message (a package name, a path).
 * @returns the same value, typed.
 * @throws CloudmapError `E_PROVIDER_CONTRACT` listing every problem found.
 */
export const assertDiscoveryProvider = (value: unknown, label = 'value'): DiscoveryProvider => {
  const result = checkDiscoveryProvider(value);
  if (result.ok) return value as DiscoveryProvider;
  throw new CloudmapError(
    E_PROVIDER_CONTRACT,
    `${label} does not satisfy DiscoveryProvider: ${result.problems.join('; ')}`,
    { cause: result.problems },
  );
};
