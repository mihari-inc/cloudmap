// SPDX-License-Identifier: MIT

/**
 * The two API calls a watcher makes, and nothing else.
 *
 * `listAll` walks the paginated initial list; `openWatch` turns one watch
 * stream into a single promise that says *how* it ended — expired, closed
 * cleanly, or closed on an error. Keeping both out of the loop of `watcher.ts`
 * means the loop is a decision table over three outcomes rather than a nest of
 * callbacks, and each of the three is reachable from a hand-written client.
 */
import type { KubeObject, WatchEventType } from './api-types.js';
import { uidOf } from './api-types.js';
import type { CloseHandler, KubeClient, ListPage, PhaseHandler, WatchStream } from './client.js';
import { MAX_LIST_PAGES, isExpired, statusError } from './client.js';
import { apiVersionOf } from './resources.js';
import type { WatchedResource } from './resources.js';

/** How one open watch ended. */
export type WatchOutcome =
  | { readonly kind: 'expired' }
  | { readonly kind: 'closed'; readonly error?: unknown };

/** What a stream hands back to its watcher. */
export interface StreamSink {
  /** One object event, pruned by the watcher before it goes further. */
  readonly deliver: (type: WatchEventType, object: KubeObject) => void;
  /** A bookmark frame: no object, only a newer `resourceVersion` to resume from. */
  readonly bookmark: (object: KubeObject) => void;
  /** `true` once the watcher has been stopped. */
  readonly stopped: () => boolean;
  /** Hands the open stream over so `stop()` can abort it. */
  readonly attach: (stream: WatchStream) => void;
}

/** What one full list produced. */
export interface ListResult {
  /** Uids the list carried — anything held and missing from it is gone. */
  readonly uids: ReadonlySet<string>;
  /** `resourceVersion` of the list: where the watch starts. */
  readonly resourceVersion: string;
}

/**
 * A listed object, with the type of its list.
 *
 * An API server names the kind once, on the list (`PodList`), and leaves
 * `apiVersion` and `kind` off every item; only a watch frame carries them.
 * Everything above reads an object by its `apiVersion/kind`, so an item without
 * them would be held as an unknown kind and never reach the graph.
 *
 * @param resource - the kind that was listed.
 * @param item - one item of the answer.
 * @returns the item, typed as `resource`.
 */
const typedAs = (resource: WatchedResource, item: KubeObject): KubeObject => ({
  ...item,
  apiVersion: apiVersionOf(resource),
  kind: resource.kind,
});

/**
 * Walks one kind's list, page by page, delivering every object as `ADDED`,
 * typed as the kind that was listed.
 *
 * @param client - the client to list through.
 * @param resource - the kind to list.
 * @param limit - objects per page.
 * @param sink - where the objects go.
 * @returns the uids seen and the `resourceVersion` to watch from.
 */
export const listAll = async (client: KubeClient, resource: WatchedResource, limit: number, sink: StreamSink): Promise<ListResult> => {
  const uids = new Set<string>();
  let token: string | undefined;
  let resourceVersion = '';
  for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
    const answer: ListPage = await client.list(resource, token === undefined ? { limit } : { limit, continue: token });
    for (const item of answer.items) {
      const object = typedAs(resource, item);
      const uid = uidOf(object);
      if (uid !== undefined) uids.add(uid);
      sink.deliver('ADDED', object);
    }
    resourceVersion = answer.resourceVersion ?? resourceVersion;
    token = answer.continue === undefined || answer.continue === '' ? undefined : answer.continue;
    if (token === undefined || sink.stopped()) break;
  }
  return { uids, resourceVersion };
};

/**
 * Opens one watch and resolves when it ends.
 *
 * @param client - the client to watch through.
 * @param resource - the kind to watch.
 * @param from - the `resourceVersion` to resume at.
 * @param sink - where the events go.
 * @returns how the stream ended; it never rejects.
 */
export const openWatch = async (client: KubeClient, resource: WatchedResource, from: string, sink: StreamSink): Promise<WatchOutcome> =>
  await new Promise<WatchOutcome>((resolve) => {
    let settled = false;
    const finish = (outcome: WatchOutcome): void => {
      if (settled) return;
      settled = true;
      resolve(outcome);
    };
    const onPhase: PhaseHandler = (phase, object) => {
      if (phase === 'ERROR') {
        finish(isExpired(object) ? { kind: 'expired' } : { kind: 'closed', error: statusError(object) });
        return;
      }
      if (phase === 'BOOKMARK') sink.bookmark(object);
      else sink.deliver(phase, object);
    };
    const onClose: CloseHandler = (error) => {
      if (error !== undefined && isExpired(error)) finish({ kind: 'expired' });
      else finish(error === undefined ? { kind: 'closed' } : { kind: 'closed', error });
    };
    void client.watch(resource, from, onPhase, onClose).then(sink.attach, (error: unknown) => {
      finish({ kind: 'closed', error });
    });
  });
