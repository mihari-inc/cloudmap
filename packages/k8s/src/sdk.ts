// SPDX-License-Identifier: MIT

/**
 * The one file that imports the Kubernetes client library.
 *
 * Everything above it — the watcher, the collector, the normalisation — is
 * written against the ports of `client.ts` and `collector.ts` and is tested
 * against hand-written API objects. This file is the seam: it builds a
 * `KubeConfig` (from the pod's service account when the agent runs in a pod,
 * from a kubeconfig otherwise), and binds `list`, `watch` and the start-up
 * `SelfSubjectRulesReview` to it. `source.ts` imports it dynamically, so a
 * process that only normalises a file never loads the library at all.
 *
 * Two details of the library are load-bearing here. Its `Watch` aborts every
 * request after thirty seconds, so an `AbortError`/`TimeoutError` is a **clean
 * close** the watcher resumes from, not a failure worth a coverage row. And its
 * generated models are classes without an index signature, whose
 * `creationTimestamp` is a `Date` rather than the string the API server sends,
 * so the JSON crosses into `KubeObject` once, through {@link asKubeObjects},
 * rather than being handled as a library model anywhere above.
 */
import { existsSync } from 'node:fs';

import { AuthorizationV1Api, KubeConfig, KubernetesObjectApi, Watch } from '@kubernetes/client-node';
import { CloudmapError } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import type { KubeClient, ListOptions, ListPage, PhaseHandler, WatchPhase, WatchStream } from './client.js';
import { kubeConfigSource } from './client.js';
import { asRecords, isRecord } from './json.js';
import { apiVersionOf, listPathOf } from './resources.js';
import type { WatchedResource } from './resources.js';

/** Where the kubelet mounts the service account token of a pod. */
export const IN_CLUSTER_TOKEN_PATH = '/var/run/secrets/kubernetes.io/serviceaccount/token';

/** Namespace the start-up review asks about when the deployment names none. */
export const DEFAULT_REVIEW_NAMESPACE = 'default';

/** Watch timeout handed to the API server, in seconds. */
export const WATCH_TIMEOUT_SECONDS = 300;

/** Raised when the kubeconfig cannot produce the connection that was asked for. */
export const E_KUBECONFIG = 'E_K8S_KUBECONFIG';

/** Environment of the process, injected so the choice of configuration is testable. */
export type Environment = Readonly<Record<string, string | undefined>>;

/** Whether a file exists, injected for the same reason. */
export type FileProbe = (path: string) => boolean;

/** Options of {@link createSdkClient} and {@link loadKubeConfig}. */
export interface SdkClientOptions {
  /** Path of an explicit kubeconfig (`--kubeconfig`). */
  readonly kubeconfig?: string | undefined;
  /** Context to select inside it (`--context`). */
  readonly context?: string | undefined;
  readonly env?: Environment | undefined;
  readonly exists?: FileProbe | undefined;
}

/**
 * Whether the process is running inside a pod with a mounted service account.
 *
 * The environment variable alone is not enough: it is set for every pod, while
 * the token is what an in-cluster config actually reads.
 *
 * @param env - the process environment.
 * @param exists - the file probe.
 * @returns `true` when both the service host and the mounted token are present.
 */
export const inPod = (env: Environment = process.env, exists: FileProbe = existsSync): boolean => {
  const host = env['KUBERNETES_SERVICE_HOST'];
  return host !== undefined && host !== '' && exists(IN_CLUSTER_TOKEN_PATH);
};

/**
 * The namespace the `SelfSubjectRulesReview` asks about.
 *
 * @param env - the process environment; the Helm chart sets one of these from the downward API.
 * @returns the namespace, or {@link DEFAULT_REVIEW_NAMESPACE}.
 */
export const reviewNamespace = (env: Environment = process.env): string =>
  env['CLOUDMAP_NAMESPACE'] ?? env['POD_NAMESPACE'] ?? DEFAULT_REVIEW_NAMESPACE;

/**
 * Builds the connection settings: the pod's service account in a cluster, a
 * kubeconfig outside one.
 *
 * @param options - explicit kubeconfig and context, and the injected probes.
 * @returns the loaded config.
 * @throws CloudmapError `E_K8S_KUBECONFIG` when the requested context is unknown.
 */
export const loadKubeConfig = (options: SdkClientOptions = {}): KubeConfig => {
  const config = new KubeConfig();
  const source = kubeConfigSource(options, inPod(options.env ?? process.env, options.exists ?? existsSync));
  if (source === 'file') config.loadFromFile(options.kubeconfig ?? '');
  else if (source === 'in-cluster') config.loadFromCluster();
  else config.loadFromDefault();
  if (options.context === undefined) return config;
  if (config.getContextObject(options.context) === null) {
    const known = config.getContexts().map((context) => context.name).join(', ');
    throw new CloudmapError(
      E_KUBECONFIG,
      `${E_KUBECONFIG}: this kubeconfig defines no context named "${options.context}"; it defines ${known === '' ? 'none' : known}`,
    );
  }
  config.setCurrentContext(options.context);
  return config;
};

/**
 * The API server's JSON as the structural objects of `api-types.ts`.
 *
 * @param value - the `items` of a list response.
 * @returns every record in it, unmodified.
 */
export const asKubeObjects = (value: unknown): readonly KubeObject[] => asRecords(value).map((record) => record as KubeObject);

/**
 * The frames this collector acts on. A `Map` rather than an object literal
 * because the key comes off the wire: `PHASES['constructor']` on a plain object
 * answers with a function.
 */
const PHASES: ReadonlyMap<string, WatchPhase> = new Map<string, WatchPhase>([
  ['ADDED', 'ADDED'],
  ['MODIFIED', 'MODIFIED'],
  ['DELETED', 'DELETED'],
  ['BOOKMARK', 'BOOKMARK'],
  ['ERROR', 'ERROR'],
]);

/**
 * One frame of a watch stream, as a phase this package knows.
 *
 * @param phase - the `type` of the frame, whatever the API server sent.
 * @returns the phase, or `undefined` for one this collector does not act on.
 */
export const toWatchPhase = (phase: string): WatchPhase | undefined => PHASES.get(phase);

/**
 * A list response, as the {@link ListPage} the watcher pages with.
 *
 * @param answer - the response body, unparsed and untrusted.
 * @returns its items, its `resourceVersion` and its `continue` token; empty for anything else.
 */
export const toListPage = (answer: unknown): ListPage => {
  const meta = isRecord(answer) ? asRecords([answer['metadata']])[0] : undefined;
  const version = meta?.['resourceVersion'];
  const token = meta?.['_continue'];
  return {
    items: asKubeObjects(isRecord(answer) ? answer['items'] : []),
    ...(typeof version === 'string' ? { resourceVersion: version } : {}),
    ...(typeof token === 'string' && token !== '' ? { continue: token } : {}),
  };
};

/** Names the library uses for its own thirty-second abort: a close, not a failure. */
const CLEAN_CLOSE = new Set(['AbortError', 'TimeoutError']);

/**
 * What ended a watch stream: `undefined` when it simply closed, the error
 * otherwise.
 *
 * The library aborts every watch request after thirty seconds, so the common
 * case by far is its own `TimeoutError`. Reporting that as a failure would put
 * a `timeout` coverage row on every kind of every snapshot; it is a close, and
 * the watcher resumes from the last `resourceVersion` it saw.
 *
 * @param error - what the library's `done` callback was called with.
 * @returns the error worth reporting, or `undefined` for a clean close.
 */
export const closeReason = (error: unknown): unknown => {
  if (error === null || error === undefined) return undefined;
  if (error instanceof Error && CLEAN_CLOSE.has(error.name)) return undefined;
  if (isRecord(error) && error['error'] === 'Connection closed on server') return undefined;
  return error;
};

/**
 * Binds the {@link KubeClient} port to `@kubernetes/client-node`.
 *
 * @param options - explicit kubeconfig and context, and the injected probes.
 * @returns a client that lists, watches and reviews; it opens nothing until called.
 */
export const createSdkClient = (options: SdkClientOptions = {}): KubeClient => {
  const config = loadKubeConfig(options);
  const objects = KubernetesObjectApi.makeApiClient(config);
  const watcher = new Watch(config);
  return {
    list: async (resource: WatchedResource, page: ListOptions): Promise<ListPage> => {
      const answer: unknown = await objects.list(
        apiVersionOf(resource),
        resource.kind,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        page.limit,
        page.continue,
      );
      return toListPage(answer);
    },
    watch: async (resource: WatchedResource, resourceVersion: string, onPhase: PhaseHandler, onClose): Promise<WatchStream> => {
      const controller = await watcher.watch(
        listPathOf(resource),
        { resourceVersion, allowWatchBookmarks: true, timeoutSeconds: WATCH_TIMEOUT_SECONDS },
        (phase: string, object: unknown) => {
          const known = toWatchPhase(phase);
          if (known !== undefined && isRecord(object)) onPhase(known, object as KubeObject);
        },
        (error: unknown) => {
          onClose(closeReason(error));
        },
      );
      return {
        abort: (): void => {
          controller.abort();
        },
      };
    },
    review: async (): Promise<unknown> =>
      await config
        .makeApiClient(AuthorizationV1Api)
        .createSelfSubjectRulesReview({ body: { spec: { namespace: reviewNamespace(options.env ?? process.env) } } }),
  };
};
