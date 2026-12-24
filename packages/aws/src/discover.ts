// SPDX-License-Identifier: MIT

/**
 * The scan.
 *
 * Order, and why: identity first (`sts:GetCallerIdentity` decides the account
 * every engine id is hashed with), then the region list, then the tagging index
 * — which is both the preflight counter and the source of the `unknown` nodes
 * for services no handler covers — and only then the per-service listings, four
 * regions and three services at a time.
 *
 * Failure is data. A handler never throws at this level: it returns coverage
 * rows, and the run ends `partial` with everything the other services produced.
 * The one precondition that is allowed to be fatal is the identity: without an
 * account id there is no `nativeId → id` recipe, so there is nothing to emit.
 */
import { CloudmapError, buildContainment, applyContainment, computeStats, contentHash, validateSnapshot } from '@mihari/cloudmap';
import type { Coverage, Relationship, Resource, ScopeRef, Snapshot } from '@mihari/cloudmap';

import { GLOBAL_REGION } from './api/operations.js';
import type { AwsApi } from './api/operations.js';
import { GLOBAL_HANDLERS, REGIONAL_HANDLERS, readIdentity, readRegions, scanTagIndex, scopeNodes, unknownTaggedNodes } from './handlers/index.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler, TaggedResource } from './handlers/index.js';
import { dedupeEdges } from './normalize/edge.js';
import { nodeContext } from './normalize/node.js';
import { applyExposure } from './relations/exposure.js';
import { pruneDangling, resolvePending } from './relations/resolve.js';
import { coverageRow, mergeCoverage, runStatus } from './runtime/coverage.js';
import type { PaginateOptions } from './runtime/paginate.js';
import { planRegions } from './runtime/regions.js';
import { createSemaphore } from './runtime/semaphore.js';

/** Raised when `sts:GetCallerIdentity` cannot answer; without it nothing can be identified. */
export const E_AWS_IDENTITY_UNAVAILABLE = 'E_AWS_IDENTITY_UNAVAILABLE';

/** Default fan-out of 05-TECH-DOC.md §11.1. */
export const DEFAULT_CONCURRENCY = Object.freeze({ regions: 4, services: 3 });

/** Options of {@link scanAws}; credentials are deliberately absent (see `credentials.ts`). */
export interface ScanOptions {
  /** `self` scans the caller's own account; `account` is the same code path with a wider region plan. */
  readonly scope?: 'self' | 'account';
  /** Restricts the region loop; unknown names are reported, never scanned. */
  readonly regions?: readonly string[];
  /** Restricts the services; names are {@link ServiceHandler.service} keys. */
  readonly services?: readonly string[];
  /** Preflight ceiling: above this many tagged resources the scan stops before listing. */
  readonly maxResources?: number | undefined;
  /** Bounds one run's region loop; the result carries `resumeAfter` for the next one. */
  readonly maxRegions?: number | undefined;
  /** Resumes after the region a previous run finished. */
  readonly resumeAfter?: string | undefined;
  readonly concurrency?: { readonly regions: number; readonly services: number } | undefined;
  /** `false` skips `lambda:GetFunctionConfiguration` and `ecs:DescribeTaskDefinition` (§7.1). */
  readonly envHeuristic?: boolean | undefined;
  /** Retry and page-ceiling knobs handed to every call. */
  readonly paginate?: PaginateOptions | undefined;
  /** Stamped on every `provenance.observedAt`; defaults to now. */
  readonly observedAt?: string | undefined;
  readonly onProgress?: ((progress: ScanProgress) => void) | undefined;
}

/** Reported after each (region, service) unit. */
export interface ScanProgress {
  readonly region: string;
  readonly service: string;
  readonly count: number;
  readonly coverage: readonly Coverage[];
}

/** What a scan produced. */
export interface ScanResult {
  readonly snapshot: Snapshot;
  /** `partial` as soon as one coverage row is not `ok`; never `failed`. */
  readonly status: 'complete' | 'partial';
  /** Region to resume after when the run was bounded. */
  readonly resumeAfter?: string | undefined;
  readonly identity: string;
}

const contextFor = (
  api: AwsApi,
  node: ReturnType<typeof nodeContext>,
  region: string,
  options: ScanOptions,
  tagIndex?: ReadonlyMap<string, Readonly<Record<string, string>>>,
): ScanContext => ({
  api,
  node,
  region,
  paginate: options.paginate ?? {},
  envHeuristic: options.envHeuristic ?? true,
  ...(tagIndex === undefined ? {} : { tagIndex }),
});

/**
 * ARN → tags from the index pass, handed to every handler.
 *
 * The pass has already listed every tagged ARN of the region, so a service whose
 * describe response carries no tags reads them from here instead of paying for a
 * per-resource `List*Tags` call and the IAM action it would need.
 */
const tagsByArn = (tagged: readonly TaggedResource[]): ReadonlyMap<string, Readonly<Record<string, string>>> =>
  new Map(tagged.map((item) => [item.arn, item.tags] as const));

const selected = (handlers: readonly ServiceHandler[], services: readonly string[] | undefined): readonly ServiceHandler[] =>
  services === undefined ? handlers : handlers.filter((handler) => services.includes(handler.service));

const runHandlers = async (
  handlers: readonly ServiceHandler[],
  ctx: ScanContext,
  gate: ReturnType<typeof createSemaphore>,
  onProgress: ScanOptions['onProgress'],
): Promise<readonly ServiceBatch[]> =>
  Promise.all(
    handlers.map((handler) =>
      gate.run(async () => {
        const batch = await handler.run(ctx);
        onProgress?.({ region: ctx.region, service: handler.service, count: batch.resources.length, coverage: batch.coverage });
        return batch;
      }),
    ),
  );

const flatten = (batches: readonly ServiceBatch[]) => ({
  resources: batches.flatMap((batch) => batch.resources),
  relationships: batches.flatMap((batch) => batch.relationships),
  coverage: batches.flatMap((batch) => batch.coverage),
  pending: batches.flatMap((batch) => batch.pending ?? []),
});

/** The preflight of 05-TECH-DOC.md §11.1: refuse a scan wider than the caller allowed. */
const preflight = (tagged: readonly TaggedResource[], maxResources: number | undefined): Coverage | undefined =>
  maxResources !== undefined && tagged.length > maxResources
    ? coverageRow({
        service: 'tag',
        status: 'truncated',
        rows: tagged.length,
        error: `${tagged.length} tagged resources exceed maxResources=${maxResources}; narrow the scan with --regions, --services or a filter`,
      })
    : undefined;

/** Assembles resources and edges into a validated snapshot. */
const assemble = async (
  resources: readonly Resource[],
  relationships: readonly Relationship[],
  pending: readonly PendingEdge[],
  coverage: readonly Coverage[],
  scopes: readonly ScopeRef[],
  takenAt: string,
): Promise<Snapshot> => {
  const resolved = [...relationships, ...resolvePending(resources, pending)];
  const containment = buildContainment(resources, resolved);
  const placed = applyExposure(applyContainment(resources, containment), resolved);
  // `contains` is carried by `parentId`; the model never stores it twice.
  const edges = dedupeEdges(pruneDangling(placed, resolved).filter((edge) => edge.type !== 'contains'));
  const ordered = [...placed].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const snapshot: Snapshot = {
    schema: 'cloudmap.snapshot/v1',
    id: await contentHash({ resources: ordered, relationships: edges }),
    takenAt,
    kind: 'live',
    scopes: [...scopes],
    coverage: [...mergeCoverage(coverage)],
    resources: ordered,
    relationships: [...edges],
    stats: computeStats(ordered, edges),
  };
  return validateSnapshot(snapshot);
};

/** What {@link runHandlerPasses} needs; assembled once by {@link scanAws}. */
interface PassInput {
  readonly api: AwsApi;
  readonly node: ReturnType<typeof nodeContext>;
  readonly globalCtx: ScanContext;
  readonly options: ScanOptions;
  readonly regionGate: ReturnType<typeof createSemaphore>;
  readonly serviceGate: ReturnType<typeof createSemaphore>;
}

/** Runs every handler, adds the container and `unknown` nodes, and assembles the snapshot. */
const runHandlerPasses = async (
  input: PassInput,
  regions: readonly string[],
  tagged: readonly TaggedResource[],
  baseCoverage: readonly Coverage[],
  scopes: readonly ScopeRef[],
  takenAt: string,
): Promise<Snapshot> => {
  const { api, node, globalCtx, options, regionGate, serviceGate } = input;
  const tagIndex = tagsByArn(tagged);
  const regional = await Promise.all(
    regions.map((region) =>
      regionGate.run(() =>
        runHandlers(
          selected(REGIONAL_HANDLERS, options.services),
          contextFor(api, node, region, options, tagIndex),
          serviceGate,
          options.onProgress,
        ),
      ),
    ),
  );
  const global = await runHandlers(
    selected(GLOBAL_HANDLERS, options.services),
    { ...globalCtx, tagIndex },
    serviceGate,
    options.onProgress,
  );
  const merged = flatten([...regional.flat(), ...global]);
  const known = new Set(merged.resources.map((resource) => resource.nativeId));
  const extra = await unknownTaggedNodes(globalCtx, tagged, known);
  const containers = await scopeNodes(globalCtx, regions);
  return assemble(
    [...containers, ...merged.resources, ...extra.resources],
    merged.relationships,
    merged.pending,
    [...baseCoverage, ...merged.coverage, ...extra.coverage],
    scopes,
    takenAt,
  );
};

/** Reads the identity, or refuses the scan: without an account there is no id recipe. */
const bootstrapIdentity = async (api: AwsApi, options: ScanOptions, takenAt: string) => {
  const bootstrap = contextFor(api, nodeContext({ account: 'pending', observedAt: takenAt }), GLOBAL_REGION, options);
  const identity = await readIdentity(bootstrap);
  if (identity.identity === undefined) {
    throw new CloudmapError(
      E_AWS_IDENTITY_UNAVAILABLE,
      'sts:GetCallerIdentity did not answer, so the account every resource id is derived from is unknown; grant sts:GetCallerIdentity from `cloudmap policy aws`',
      { cause: identity.coverage },
    );
  }
  return { identity: identity.identity, coverage: identity.coverage };
};

/** The region plan of one run, plus the coverage rows it owes for what it left out. */
const regionPlanOf = async (ctx: ScanContext, options: ScanOptions) => {
  const available = await readRegions(ctx);
  const plan = planRegions({
    available: available.regions,
    ...(options.regions === undefined ? {} : { requested: options.regions }),
    ...(options.resumeAfter === undefined ? {} : { resumeAfter: options.resumeAfter }),
    ...(options.maxRegions === undefined ? {} : { maxRegions: options.maxRegions }),
  });
  const coverage = [
    ...available.coverage,
    ...plan.unavailable.map((region) =>
      coverageRow({ service: 'ec2', region, status: 'unsupported', error: `${region} is not enabled for this account` }),
    ),
    ...(plan.truncated
      ? [coverageRow({ service: 'ec2', status: 'truncated', error: `region loop bounded; resume after ${plan.resumeAfter ?? ''}` })]
      : []),
  ];
  return { plan, coverage };
};

/**
 * Runs a scan against the port.
 *
 * @param api - the AWS API port; an adapter binds it to the SDK using the
 *   ambient credential chain of the process.
 * @param options - see {@link ScanOptions}.
 * @returns the snapshot, the run status and the resume point.
 * @throws {@link CloudmapError} `E_AWS_IDENTITY_UNAVAILABLE` when STS refused.
 */
export const scanAws = async (api: AwsApi, options: ScanOptions = {}): Promise<ScanResult> => {
  const takenAt = options.observedAt ?? new Date().toISOString();
  const { identity, coverage: identityCoverage } = await bootstrapIdentity(api, options, takenAt);
  const node = nodeContext({ account: identity.account, partition: identity.partition, observedAt: takenAt });
  const globalCtx = contextFor(api, node, GLOBAL_REGION, options);
  const { plan, coverage: regionCoverage } = await regionPlanOf(globalCtx, options);

  const regionGate = createSemaphore(options.concurrency?.regions ?? DEFAULT_CONCURRENCY.regions);
  const serviceGate = createSemaphore(options.concurrency?.services ?? DEFAULT_CONCURRENCY.services);
  const indexes = await Promise.all(
    plan.regions.map((region) => regionGate.run(() => scanTagIndex(contextFor(api, node, region, options)))),
  );
  const tagged = indexes.flatMap((index) => index.tagged);
  const stopped = preflight(tagged, options.maxResources);
  const baseCoverage = [...identityCoverage, ...regionCoverage, ...indexes.flatMap((index) => index.coverage)];
  const scopes: readonly ScopeRef[] = [{ provider: 'aws', externalId: identity.account, platform: identity.partition }];

  if (stopped !== undefined) {
    const nodes = await scopeNodes(globalCtx, plan.regions);
    const snapshot = await assemble(nodes, [], [], [...baseCoverage, stopped], scopes, takenAt);
    return {
      snapshot,
      status: 'partial',
      ...(plan.resumeAfter === undefined ? {} : { resumeAfter: plan.resumeAfter }),
      identity: identity.arn,
    };
  }

  const snapshot = await runHandlerPasses(
    { api, node, globalCtx, options, regionGate, serviceGate },
    plan.regions,
    tagged,
    baseCoverage,
    scopes,
    takenAt,
  );
  return {
    snapshot,
    status: runStatus(snapshot.coverage),
    ...(plan.resumeAfter === undefined ? {} : { resumeAfter: plan.resumeAfter }),
    identity: identity.arn,
  };
};
