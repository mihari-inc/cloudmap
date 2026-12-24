// SPDX-License-Identifier: MIT

/**
 * `terraform show -json <plan>` reader (`format_version` 1.x).
 *
 * The snapshot is built from `planned_values` — the estate as it will be after
 * apply — plus the rows a pure `delete` removes, which only exist in
 * `resource_changes[].change.before`. `change.actions` never lands on a
 * `Resource` (the v1 model has no field for it): it is returned beside the
 * snapshot as a {@link TerraformPlanOverlay}, keyed by engine id, so a caller
 * can tint a map without the snapshot ceasing to be an ordinary `declared`
 * snapshot. `configuration.root_module.resources[].expressions.*.references[]`
 * become `declared` `depends_on` edges.
 */
import { isRecord, sensitivePathsFromMirror } from './attributes.js';
import { buildSnapshot } from './build.js';
import { addressId } from './resource.js';
import { assertShowFormatVersion, readModule, stripIndex } from './tf-show-state.js';
import type {
  BuildInput,
  DeclaredReference,
  ImportOptions,
  PlanAction,
  PlanActionKind,
  PlanChange,
  TerraformImport,
  TerraformPlanOverlay,
  TfAttributes,
  TfInstance,
} from './types.js';
import { PLAN_ACTIONS } from './types.js';

const ACTION_SET: ReadonlySet<string> = new Set(PLAN_ACTIONS);

const readActions = (value: unknown): readonly PlanAction[] =>
  Array.isArray(value) ? value.filter((a): a is PlanAction => typeof a === 'string' && ACTION_SET.has(a)) : [];

/** `['delete','create']` and `['create','delete']` are one `replace`; anything else is its single verb. */
export const planActionKind = (actions: readonly PlanAction[]): PlanActionKind =>
  actions.includes('delete') && actions.includes('create') ? 'replace' : (actions[0] ?? 'no-op');

interface RawChange {
  readonly address: string;
  readonly type: string;
  readonly name: string;
  readonly index: string | number | null;
  readonly actions: readonly PlanAction[];
  readonly before: unknown;
  readonly beforeSensitive: unknown;
}

const readChange = (entry: unknown): readonly RawChange[] => {
  if (!isRecord(entry) || entry['mode'] !== 'managed') return [];
  const { address, type, name } = entry;
  const change = entry['change'];
  if (typeof address !== 'string' || typeof type !== 'string' || typeof name !== 'string' || !isRecord(change)) return [];
  const index = entry['index'];
  return [
    {
      address,
      type,
      name,
      index: typeof index === 'string' || typeof index === 'number' ? index : null,
      actions: readActions(change['actions']),
      before: change['before'],
      beforeSensitive: change['before_sensitive'],
    },
  ];
};

/** Every `resource_changes[]` row of a plan document. */
export const readChanges = (document: Record<string, unknown>): readonly RawChange[] => {
  const changes = document['resource_changes'];
  return Array.isArray(changes) ? changes.flatMap(readChange) : [];
};

/** A row that only disappears is absent from `planned_values`; it is recovered from `change.before`. */
const deletedInstances = (changes: readonly RawChange[]): readonly TfInstance[] =>
  changes.flatMap((change) => {
    if (planActionKind(change.actions) !== 'delete' || !isRecord(change.before)) return [];
    return [
      {
        address: change.address,
        configAddress: stripIndex(change.address),
        module: change.address.startsWith('module.') ? change.address.slice(0, change.address.lastIndexOf(`.${change.type}.`)) : '',
        type: change.type,
        name: change.name,
        indexKey: change.index,
        attributes: change.before as TfAttributes,
        sensitivePaths: sensitivePathsFromMirror(change.beforeSensitive),
        dependencies: [],
      },
    ];
  });

const referencesIn = (node: unknown): readonly string[] => {
  if (Array.isArray(node)) return node.flatMap(referencesIn);
  if (!isRecord(node)) return [];
  const own = Array.isArray(node['references']) ? node['references'].filter((r): r is string => typeof r === 'string') : [];
  const nested = Object.entries(node).flatMap(([key, value]) => (key === 'references' ? [] : referencesIn(value)));
  return [...own, ...nested];
};

const configResource = (entry: unknown, prefix: string): readonly DeclaredReference[] => {
  if (!isRecord(entry) || typeof entry['address'] !== 'string' || !isRecord(entry['expressions'])) return [];
  const from = `${prefix}${entry['address']}`;
  return Object.entries(entry['expressions']).flatMap(([attribute, node]) =>
    referencesIn(node).map((to) => ({ from, to: `${prefix}${to}`, attribute })),
  );
};

/** Walks `configuration.root_module` and its `module_calls`, collecting every reference expression. */
export const readConfiguration = (module: unknown, prefix = ''): readonly DeclaredReference[] => {
  if (!isRecord(module)) return [];
  const own = Array.isArray(module['resources']) ? module['resources'] : [];
  const calls = isRecord(module['module_calls']) ? Object.entries(module['module_calls']) : [];
  return [
    ...own.flatMap((entry) => configResource(entry, prefix)),
    ...calls.flatMap(([name, call]) => (isRecord(call) ? readConfiguration(call['module'], `${prefix}module.${name}.`) : [])),
  ];
};

const planInstances = (document: Record<string, unknown>, changes: readonly RawChange[]): readonly TfInstance[] => {
  const planned = document['planned_values'];
  const prior = document['prior_state'];
  const root = isRecord(planned) && isRecord(planned['root_module'])
    ? planned['root_module']
    : isRecord(prior) && isRecord(prior['values']) && isRecord((prior['values'] as Record<string, unknown>)['root_module'])
      ? (prior['values'] as Record<string, unknown>)['root_module']
      : undefined;
  return [...readModule(root), ...deletedInstances(changes)];
};

const overlayOf = (changes: readonly RawChange[], byAddress: ReadonlyMap<string, string>): TerraformPlanOverlay => {
  const list: readonly PlanChange[] = changes.map((change) => {
    const resourceId = byAddress.get(change.address);
    return {
      address: change.address,
      type: change.type,
      actions: change.actions,
      action: planActionKind(change.actions),
      ...(resourceId === undefined ? {} : { resourceId }),
    };
  });
  const byResourceId = Object.fromEntries(list.flatMap((c) => (c.resourceId === undefined ? [] : [[c.resourceId, c] as const])));
  return { changes: list, byResourceId };
};

/** `tf:<address>` → engine id, read back from the built snapshot. */
const addressIndex = (resources: TerraformImport['snapshot']['resources']): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  for (const resource of resources) {
    for (const alias of [resource.nativeId, ...resource.akas]) {
      if (alias.startsWith('tf:') && !map.has(alias)) map.set(alias, resource.id);
    }
  }
  return map;
};

/** Parses `terraform show -json` plan output into a `declared` snapshot plus the plan overlay. */
export const importTfShowPlan = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  const document = assertShowFormatVersion(input);
  const changes = readChanges(document);
  const terraformVersion = document['terraform_version'];
  const build: BuildInput = {
    instances: planInstances(document, changes),
    source: 'terraform-plan',
    references: readConfiguration(isRecord(document['configuration']) ? document['configuration']['root_module'] : undefined),
    ...(typeof terraformVersion === 'string' ? { ref: `terraform@${terraformVersion}` } : {}),
  };
  const imported = await buildSnapshot(build, options);
  const aliases = addressIndex(imported.snapshot.resources);
  const byAddress = new Map(changes.flatMap((c) => {
    const id = aliases.get(addressId(c.address));
    return id === undefined ? [] : [[c.address, id] as const];
  }));
  return { ...imported, plan: overlayOf(changes, byAddress) };
};
