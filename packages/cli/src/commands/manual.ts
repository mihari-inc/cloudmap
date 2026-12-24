// SPDX-License-Identifier: MIT

/**
 * `cloudmap manual <apply|inspect>` — the manual intent layer, from the command line.
 *
 * A map is an OBSERVATION: an agent pushed a signed snapshot and every position on it
 * was computed from what it saw. The manual layer is how a human adds things BESIDE that
 * observation without ever editing it — an append-only log of intents, reconciled
 * last-write-wins per slot (ADR-15/16). The editor that produces such a log is the paid
 * canvas; the log itself is an open document, so the two operations that make it
 * meaningful are here.
 *
 *   `apply`   folds a log onto a snapshot and prints the COMPOSED VIEW. Never a snapshot:
 *             the fold is what an operator currently believes, drawn over what an agent
 *             observed, and giving it a snapshot's shape is exactly how a drawn label
 *             would end up in a content hash or a resource-change history.
 *   `inspect` explains ONE op: what it asserts, which slot it owns, who asserted it and
 *             when, whether it is still the revision that applies — and, against a
 *             snapshot, what it actually changes.
 *
 * The closed allowlist of ownable fields is enforced by the engine's schema, not by this
 * command: an op naming `state` or `tags` fails to parse here and is reported with the
 * validation exit code, the same as any other document that does not validate.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { validateSnapshot } from '@mihari/cloudmap';
import type { Relationship, Resource } from '@mihari/cloudmap';
import { compose, composedEdge, composedNode, effectiveOps, reconcileBySlot, reconcileOp, safeParseManualOp, slotKey } from '@mihari/cloudmap/manual';
import type { ComposedEdge, ComposedNode, ComposedView, ManualOp, ManualOpLog } from '@mihari/cloudmap/manual';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import { readJsonFile, writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/** No subcommand, or one this build does not have. */
export const E_MANUAL_SUBCOMMAND = 'E_MANUAL_SUBCOMMAND';
/** The file is not an op log. */
export const E_MANUAL_LOG = 'E_MANUAL_LOG';
/** A row of the log is not a valid op (a non-allowlisted field, a missing envelope). */
export const E_MANUAL_OP = 'E_MANUAL_OP';
/** A required flag was not given. */
export const E_MANUAL_FLAG = 'E_MANUAL_FLAG';
/** No op in the log carries the requested id. */
export const E_MANUAL_OP_UNKNOWN = 'E_MANUAL_OP_UNKNOWN';
/** `--format` is not one of the documented values. */
export const E_MANUAL_FORMAT = 'E_MANUAL_FORMAT';

/** The verbs of this command, in the order the help lists them. */
export const MANUAL_SUBCOMMANDS: readonly string[] = Object.freeze(['apply', 'inspect']);

/** Output formats of both verbs. */
export const MANUAL_FORMATS: readonly string[] = Object.freeze(['text', 'json']);

/** Op ids listed when the requested one is absent, before the rest is counted. */
export const MAX_LISTED_OPS = 12;

/** Issues of one malformed row printed before the rest is counted. */
export const MAX_PRINTED_ISSUES = 5;

const meta = { name: 'manual', description: 'Fold a manual op log onto a snapshot, and explain one op' };

const args = {
  // Optional to the parser, required by `execute`: citty's own message would name the
  // argument without ever naming the verbs it accepts.
  subcommand: { type: 'positional', required: false, description: `What to do (${MANUAL_SUBCOMMANDS.join('|')})`, valueHint: MANUAL_SUBCOMMANDS.join('|') },
  file: { type: 'positional', required: false, description: 'apply: the snapshot to fold onto; inspect: the op log', valueHint: 'graph.json' },
  ops: { type: 'string', description: 'Op log to fold (apply)' },
  op: { type: 'string', description: 'Id of the op to explain (inspect)' },
  snapshot: { type: 'string', description: 'Observation the explained op is read against (inspect)' },
  format: { type: 'string', description: `Output format (${MANUAL_FORMATS.join('|')})`, default: 'text' },
  out: { type: 'string', alias: 'o', description: 'Write the document here instead of stdout' },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

const formatOf = (value: string | undefined): string => {
  const format = value ?? 'text';
  if (!MANUAL_FORMATS.includes(format)) throw new CliError(E_MANUAL_FORMAT, `unknown --format "${format}"; use ${MANUAL_FORMATS.join(', ')}`);
  return format;
};

const required = (value: string | undefined, flag: string, why: string): string => {
  if (value === undefined || value === '') throw new CliError(E_MANUAL_FLAG, `pass ${flag}: ${why}`);
  return value;
};

/**
 * Reads an append-only log: a JSON array of ops, each parsed by the engine's own schema
 * so a row naming a field outside the closed allowlist is refused here rather than
 * quietly ignored downstream.
 */
export const readOpLog = async (path: string): Promise<ManualOpLog> => {
  const document = await readJsonFile(path);
  if (!Array.isArray(document)) {
    throw new CliError(E_MANUAL_LOG, `${path} is not an op log: a manual log is a JSON array of ops, in any order`, EXIT_VALIDATION);
  }
  return Object.freeze(
    document.map((row, index) => {
      const parsed = safeParseManualOp(row);
      if (parsed.success) return parsed.data;
      const issues = parsed.error.issues
        .slice(0, MAX_PRINTED_ISSUES)
        .map((issue) => `${issue.path.map(String).join('.') || '<root>'}: ${issue.message}`)
        .join('; ');
      throw new CliError(E_MANUAL_OP, `${path} op ${String(index)} does not validate — ${issues}`, EXIT_VALIDATION);
    }),
  );
};

const readSnapshotRows = async (path: string): Promise<{ readonly id: string; readonly resources: readonly Resource[]; readonly relationships: readonly Relationship[] }> => {
  const snapshot = validateSnapshot(await readJsonFile(path));
  return { id: snapshot.id, resources: snapshot.resources, relationships: snapshot.relationships };
};

const pinText = (node: ComposedNode): string => (node.pin === null ? '' : ` pin=(${String(node.pin.x)},${String(node.pin.y)})`);

const costText = (node: ComposedNode): string =>
  node.costAssumption === null ? '' : ` cost=${String(node.costAssumption.monthlyEstimate)} ${node.costAssumption.currency}`;

const nodeLine = (node: ComposedNode): string =>
  [
    `  ${node.origin.padEnd(8)} ${node.id}  ${node.label}`,
    node.owned.length === 0 ? '' : ` [${node.owned.join(',')}]`,
    node.parentId === null ? '' : ` parent=${node.parentId}`,
    pinText(node),
    node.notes.length === 0 ? '' : ` notes=${String(node.notes.length)}`,
    costText(node),
    node.promotedTo === null ? '' : ` promoted->${node.promotedTo}`,
    node.hidden ? ' hidden' : '',
  ].join('');

/** The composed view as text: counts first, then one line per node and per edge. */
export const renderViewText = (view: ComposedView, snapshotId: string, rows: number, live: number): string => {
  const drawnNodes = view.nodes.filter((node) => node.origin === 'drawn').length;
  const drawnEdges = view.edges.filter((edge) => edge.origin === 'drawn').length;
  const lines = [
    `snapshot ${snapshotId}`,
    `ops      ${String(rows)} in the log, ${String(live)} applying`,
    `nodes    ${String(view.nodes.length)} (${String(drawnNodes)} drawn, ${String(view.nodes.filter((node) => node.hidden).length)} hidden)`,
    `edges    ${String(view.edges.length)} (${String(drawnEdges)} drawn)`,
    '',
    'nodes:',
    ...view.nodes.map(nodeLine),
    '',
    'edges:',
    ...view.edges.map((edge) => `  ${edge.origin.padEnd(8)} ${edge.key}${edge.hidden ? ' hidden' : ''}`),
  ];
  return `${lines.join('\n')}\n`;
};

/**
 * The view as JSON, with the observation behind each node left out: it is already in the
 * snapshot, and repeating it here would produce a document that reads like one.
 */
const viewJson = (view: ComposedView): string =>
  `${JSON.stringify(
    {
      nodes: view.nodes.map(({ resource: _observation, ...node }) => node),
      edges: view.edges,
    },
    null,
    2,
  )}\n`;

const runApply = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const format = formatOf(parsed.format);
  const snapshotPath = required(parsed.file, '<snapshot>', 'apply folds a log onto an observation');
  const opsPath = required(parsed.ops, '--ops <file>', 'apply folds an op log');

  const [snapshot, log] = await Promise.all([readSnapshotRows(snapshotPath), readOpLog(opsPath)]);
  const view = compose(snapshot.resources, snapshot.relationships, log);
  const live = effectiveOps(log).length;

  await writeText(parsed.out, format === 'json' ? viewJson(view) : renderViewText(view, snapshot.id, log.length, live), io);
  note(io, `folded ${String(log.length)} ops (${String(live)} applying) onto ${String(snapshot.resources.length)} observed resources`);
  note(io, 'this is a view, not a snapshot: nothing here is signed, hashed or pushed');
  return EXIT_OK;
};

/** What one op asserts, in one value. */
const assertionOf = (op: ManualOp): unknown => {
  switch (op.op) {
    case 'node.add':
    case 'node.rename':
      return op.label;
    case 'node.reparent':
      return op.parentId;
    case 'node.hide':
    case 'edge.hide':
      return op.hidden;
    case 'node.promote':
      return op.observedId;
    case 'edge.add':
      return `${op.relType} ${op.from} -> ${op.to}`;
    case 'pin.set':
      return op.pin;
    case 'note.add':
    case 'note.edit':
      return op.body;
    case 'note.remove':
      return null;
    default:
      return op.costAssumption;
  }
};

const targetOf = (op: ManualOp): string => ('nodeId' in op ? op.nodeId : 'edgeKey' in op ? op.edgeKey : `${op.from} -> ${op.to}`);

const edgeEffect = (edge: ComposedEdge | undefined): readonly string[] =>
  edge === undefined
    ? ['effect   none: the view holds no such edge — an edge whose endpoints the view does not carry is dropped, never drawn to nowhere']
    : [`effect   edge ${edge.key} is ${edge.origin}${edge.hidden ? ', hidden' : ''}`];

/**
 * The slot as the observation has it, then as the view has it. An assertion is only
 * legible next to what it overrides, and for the four fields an observation never
 * carries (pin, note, cost, hidden) the honest "before" is that there was none.
 */
const beforeAfter = (op: ManualOp, node: ComposedNode, observed: Resource | undefined): string => {
  switch (op.op) {
    case 'node.hide':
      return `hidden: false -> ${String(node.hidden)}`;
    case 'pin.set':
      return `pin: none -> ${node.pin === null ? 'none' : `(${String(node.pin.x)},${String(node.pin.y)})`}`;
    case 'cost.assume':
      return `costAssumption: none -> ${node.costAssumption === null ? 'none' : `${String(node.costAssumption.monthlyEstimate)} ${node.costAssumption.currency}`}`;
    case 'note.add':
    case 'note.edit':
    case 'note.remove':
      return `notes: ${String(node.notes.length)} on this node`;
    case 'node.reparent':
      return `parentId: ${observed?.parentId ?? 'null'} -> ${node.parentId ?? 'null'}`;
    case 'node.promote':
      return `promotedTo: ${node.promotedTo ?? 'null'}`;
    default:
      return `label: ${observed === undefined ? '(nothing observed)' : JSON.stringify(observed.name)} -> ${JSON.stringify(node.label)}`;
  }
};

/** What the op does to the observation, read off the composed view. */
const effectOf = (op: ManualOp, view: ComposedView, resources: readonly Resource[]): readonly string[] => {
  if (op.op === 'edge.hide') return edgeEffect(composedEdge(view, op.edgeKey));
  if (op.op === 'edge.add') return edgeEffect(view.edges.find((candidate) => candidate.from === op.from && candidate.to === op.to));
  const node = composedNode(view, op.nodeId);
  if (node === undefined) return ['effect   none: the view holds no such node'];

  const observed = resources.find((resource) => resource.id === op.nodeId);
  const origin = observed === undefined ? 'drawn — no observation behind it' : `observed as ${JSON.stringify(observed.name)}`;
  return [`effect   ${beforeAfter(op, node, observed)}`, `origin   ${node.id} is ${origin}`];
};

/** One op, explained. */
export interface Explanation {
  readonly op: string;
  readonly opId: string;
  readonly slot: string;
  readonly target: string;
  readonly field: string | null;
  readonly asserts: unknown;
  readonly actor: string;
  readonly at: number;
  readonly atIso: string;
  readonly version: number;
  readonly revisions: number;
  readonly withdrawn: boolean;
  readonly applies: boolean;
  /** The op that owns this slot instead, when this one lost it. */
  readonly shadowedBy?: string;
}

/** The winning revision of `opId`, and how it stands against the rest of the log. */
export const explainOp = (log: ManualOpLog, opId: string): Explanation => {
  const revisions = log.filter((op) => op.opId === opId);
  const [first, ...rest] = revisions;
  if (first === undefined) {
    const known = [...new Set(log.map((op) => op.opId))];
    const shown = known.slice(0, MAX_LISTED_OPS).join(', ');
    const more = known.length > MAX_LISTED_OPS ? `, +${String(known.length - MAX_LISTED_OPS)} more` : '';
    throw new CliError(E_MANUAL_OP_UNKNOWN, `no op "${opId}" in this log; it holds ${shown}${more}`);
  }
  const winner = rest.reduce(reconcileOp, first);
  const slot = slotKey(winner);
  const owner = reconcileBySlot(log).get(slot);
  const lost = owner !== undefined && owner.opId !== winner.opId;

  return {
    op: winner.op,
    opId: winner.opId,
    slot,
    target: targetOf(winner),
    field: 'field' in winner ? winner.field : null,
    asserts: assertionOf(winner),
    actor: winner.actor,
    at: winner.updated,
    atIso: new Date(winner.updated).toISOString(),
    version: winner.version,
    revisions: revisions.length,
    withdrawn: winner.isDeleted,
    applies: !winner.isDeleted && !lost,
    ...(lost && owner !== undefined ? { shadowedBy: `${owner.opId} v${String(owner.version)}` } : {}),
  };
};

const statusLine = (explained: Explanation): string => {
  if (explained.withdrawn) return 'status   withdrawn: the assertion was taken back, and the row is kept so no older revision can win';
  if (explained.shadowedBy !== undefined) return `status   shadowed: ${explained.shadowedBy} owns this slot instead`;
  return 'status   applies — the winning revision of its slot';
};

const explanationText = (explained: Explanation, effect: readonly string[]): string =>
  `${[
    `op       ${explained.op} (version ${String(explained.version)}, ${String(explained.revisions)} revision(s) of it in this log)`,
    `opId     ${explained.opId}`,
    `slot     ${explained.slot}`,
    `target   ${explained.target}`,
    `field    ${explained.field ?? '— (a structural assertion owns no field)'}`,
    `asserts  ${JSON.stringify(explained.asserts)}`,
    `actor    ${explained.actor}`,
    `at       ${explained.atIso} (epoch ${String(explained.at)})`,
    statusLine(explained),
    ...effect,
  ].join('\n')}\n`;

const runInspect = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const format = formatOf(parsed.format);
  const logPath = required(parsed.file, '<ops>', 'inspect reads an op log');
  const opId = required(parsed.op, '--op <opId>', 'inspect explains one assertion');

  const log = await readOpLog(logPath);
  const explained = explainOp(log, opId);

  const winner = log.filter((op) => op.opId === opId).reduce(reconcileOp);
  const observation = parsed.snapshot === undefined ? undefined : await readSnapshotRows(parsed.snapshot);
  const effect =
    observation === undefined
      ? ['effect   pass --snapshot <file> to read this assertion against the observation it decorates']
      : effectOf(winner, compose(observation.resources, observation.relationships, log), observation.resources);

  await writeText(
    parsed.out,
    format === 'json' ? `${JSON.stringify({ ...explained, effect: observation === undefined ? undefined : effect }, null, 2)}\n` : explanationText(explained, effect),
    io,
  );
  return EXIT_OK;
};

const RUNNERS: Readonly<Record<string, (parsed: Parsed, io: CliIo) => Promise<number>>> = Object.freeze({
  apply: runApply,
  inspect: runInspect,
});

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const runner = RUNNERS[parsed.subcommand ?? ''];
  if (runner === undefined) {
    throw new CliError(E_MANUAL_SUBCOMMAND, `unknown manual subcommand "${parsed.subcommand ?? ''}"; use ${MANUAL_SUBCOMMANDS.join(', ')}`);
  }
  return await runner(parsed, io);
};

/** The `manual` command. */
export const command: CliCommand = { meta, args, execute };
