// SPDX-License-Identifier: MIT

/**
 * `createKubeSource` — the adapter that binds the collector's port to a real
 * cluster.
 *
 * The collector asks a {@link KubeSource} for one informer per watched kind;
 * this builds each of them as a {@link createWatcher} over a {@link KubeClient}.
 * The client is resolved lazily and through a dynamic import, so a process that
 * only reads a file or normalises a snapshot never loads the Kubernetes client
 * library, and a test never needs one.
 *
 * The adapter also refuses, out of its own code rather than by trusting the
 * caller, to open anything the shipped ClusterRole does not grant: `secrets`
 * and `configmaps` have no rule, no informer and no code path, and asking for
 * one produces a coverage row instead of a request. `policy.ts` proves the
 * watched set is a subset of the granted set; this is the same check at
 * run time, on whatever resource a caller actually passes.
 */
import { CloudmapError } from '@mihari/cloudmap';

import type { KubeClient } from './client.js';
import type { KubeSource, WatchHandle } from './collector.js';
import { isRecord } from './json.js';
import { grantKey, uncoveredResources } from './policy.js';
import { NEVER_WATCHED } from './resources.js';
import type { WatchedResource } from './resources.js';
import { createWatcher } from './watcher.js';

/** The shipped ClusterRole grants no `get/list/watch` on the resource that was asked for. */
export const E_NOT_GRANTED = 'E_K8S_NOT_GRANTED';

/** The source cannot run a `SelfSubjectRulesReview`, so the self-check did not run. */
export const E_REVIEW_UNAVAILABLE = 'E_K8S_REVIEW_UNAVAILABLE';

/** Options of {@link createKubeSource}. */
export interface KubeSourceOptions {
  /** The client to drive; when absent one is built from the ambient configuration. */
  readonly client?: KubeClient | undefined;
  /** Path of an explicit kubeconfig (`--kubeconfig`); ignored in a pod. */
  readonly kubeconfig?: string | undefined;
  /** Context to select inside it (`--context`). */
  readonly context?: string | undefined;
  /** Objects per list page; defaults to the client's own page size. */
  readonly pageLimit?: number | undefined;
  /** How a reconnect waits, injected so a test runs without a clock. */
  readonly delay?: ((ms: number) => Promise<void>) | undefined;
  /** Jitter source of the reconnect back-off. */
  readonly random?: (() => number) | undefined;
}

/** A source that can also answer the agent's start-up permission probe. */
export interface ReviewingKubeSource extends KubeSource {
  /** The `SelfSubjectRulesReview` of this cluster, as the API server answers it. */
  review(): Promise<unknown>;
}

/** A handle for a watch that was never opened. */
const NO_WATCH: WatchHandle = Object.freeze({ stop: (): void => {} });

/**
 * Why this resource must not be watched, or `undefined` when it may be.
 *
 * @param resource - the resource the collector asked for.
 * @returns the refusal, worded so the collector's coverage row reads `denied`.
 */
const refusal = (resource: WatchedResource): CloudmapError | undefined => {
  const key = grantKey(resource.group, resource.plural);
  if (NEVER_WATCHED.includes(resource.plural)) {
    return new CloudmapError(E_NOT_GRANTED, `${E_NOT_GRANTED}: this adapter cannot list or watch ${key}, which it never reads and the shipped ClusterRole never grants`);
  }
  if (uncoveredResources([resource]).length > 0) {
    return new CloudmapError(E_NOT_GRANTED, `${E_NOT_GRANTED}: this adapter cannot list or watch ${key}: the shipped ClusterRole grants no get/list/watch on it`);
  }
  return undefined;
};

/** The client the source drives; built once, on the first watch, never at construction. */
const resolveClient = async (options: KubeSourceOptions): Promise<KubeClient> => {
  if (options.client !== undefined) return options.client;
  const { createSdkClient } = await import('./sdk.js');
  return createSdkClient({
    ...(options.kubeconfig === undefined ? {} : { kubeconfig: options.kubeconfig }),
    ...(options.context === undefined ? {} : { context: options.context }),
  });
};

/**
 * Creates the adapter over a real cluster.
 *
 * @param options - an injected client, or the kubeconfig and context to build one from.
 * @returns the source the collector watches through; nothing is opened until it does.
 */
export const createKubeSource = (options: KubeSourceOptions = {}): ReviewingKubeSource => {
  const state = { client: undefined as Promise<KubeClient> | undefined };
  const client = async (): Promise<KubeClient> => {
    state.client ??= resolveClient(options);
    return await state.client;
  };

  return {
    watch: async (resource, onEvent, onError): Promise<WatchHandle> => {
      const refused = refusal(resource);
      if (refused !== undefined) {
        onError(refused);
        return NO_WATCH;
      }
      try {
        const watcher = createWatcher({
          client: await client(),
          resource,
          onEvent,
          onError,
          ...(options.pageLimit === undefined ? {} : { pageLimit: options.pageLimit }),
          ...(options.delay === undefined ? {} : { delay: options.delay }),
          ...(options.random === undefined ? {} : { random: options.random }),
        });
        await watcher.start();
        return watcher;
      } catch (error) {
        // A source that cannot be built is one denied kind, never a crashed run.
        onError(error);
        return NO_WATCH;
      }
    },
    review: async (): Promise<unknown> => {
      const resolved = await client();
      if (resolved.review === undefined) {
        throw new CloudmapError(E_REVIEW_UNAVAILABLE, `${E_REVIEW_UNAVAILABLE}: this client cannot create a SelfSubjectRulesReview, so the permission self-check did not run`);
      }
      return await resolved.review();
    },
  };
};

/** Anything that can answer the permission probe, whoever built it. */
interface Reviewer {
  review(): Promise<unknown>;
}

const isReviewer = (value: unknown): value is Reviewer => isRecord(value) && typeof value['review'] === 'function';

/**
 * The start-up permission probe the CLI looks for on a provider package.
 *
 * @param source - the source `createKubeSource` returned.
 * @returns the `SelfSubjectRulesReview` the API server answered.
 * @throws CloudmapError `E_K8S_REVIEW_UNAVAILABLE` when the source cannot run one.
 */
export const selfSubjectRulesReview = async (source: unknown): Promise<unknown> => {
  if (!isReviewer(source)) {
    throw new CloudmapError(E_REVIEW_UNAVAILABLE, `${E_REVIEW_UNAVAILABLE}: this source runs no SelfSubjectRulesReview, so the permission self-check did not run`);
  }
  return await source.review();
};
