// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { KubeObject, WatchEventType } from './api-types.js';
import type { CloseHandler, KubeClient, ListOptions, ListPage, PhaseHandler, WatchStream } from './client.js';
import type { WatchedResource } from './resources.js';
import { listAll, openWatch } from './watch-stream.js';
import type { StreamSink } from './watch-stream.js';

const PODS: WatchedResource = Object.freeze({ group: '', version: 'v1', plural: 'pods', kind: 'Pod', namespaced: true });

const pod = (uid: string): KubeObject => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name: uid, namespace: 'shop', uid, resourceVersion: '10' } });

interface Recorder extends StreamSink {
  readonly delivered: readonly (readonly [WatchEventType, string | undefined])[];
  readonly bookmarks: readonly KubeObject[];
  readonly attached: readonly WatchStream[];
}

const recorder = (stopAfter = Number.POSITIVE_INFINITY): Recorder => {
  const delivered: (readonly [WatchEventType, string | undefined])[] = [];
  const bookmarks: KubeObject[] = [];
  const attached: WatchStream[] = [];
  return {
    delivered,
    bookmarks,
    attached,
    deliver: (type, object) => {
      delivered.push([type, object.metadata?.uid]);
    },
    bookmark: (object) => {
      bookmarks.push(object);
    },
    stopped: (): boolean => delivered.length >= stopAfter,
    attach: (stream) => {
      attached.push(stream);
    },
  };
};

describe('listAll', () => {
  it('walks every page and reports the uids it saw', async () => {
    const pages: ListPage[] = [
      { items: [pod('uid-1')], resourceVersion: '100', continue: 'token-1' },
      { items: [pod('uid-2')], resourceVersion: '100' },
    ];
    const asked: ListOptions[] = [];
    const client: KubeClient = {
      list: async (_resource: WatchedResource, options: ListOptions): Promise<ListPage> => {
        asked.push(options);
        return pages[asked.length - 1] ?? { items: [] };
      },
      watch: async () => ({ abort: (): void => {} }),
    };
    const sink = recorder();

    const result = await listAll(client, PODS, 500, sink);

    expect([...result.uids]).toEqual(['uid-1', 'uid-2']);
    expect(result.resourceVersion).toBe('100');
    expect(asked).toEqual([{ limit: 500 }, { limit: 500, continue: 'token-1' }]);
  });

  it('gives a listed object the type of its list, which the API server leaves off every item', async () => {
    const { apiVersion: _apiVersion, kind: _kind, ...listed } = pod('uid-1');
    const client: KubeClient = {
      list: async (): Promise<ListPage> => ({ items: [listed], resourceVersion: '100' }),
      watch: async () => ({ abort: (): void => {} }),
    };
    const objects: KubeObject[] = [];
    const sink: StreamSink = { ...recorder(), deliver: (_type, object) => objects.push(object) };

    await listAll(client, PODS, 500, sink);

    expect(objects).toEqual([pod('uid-1')]);
  });

  it('stops mid-list once the watcher has been stopped', async () => {
    const client: KubeClient = {
      list: async (): Promise<ListPage> => ({ items: [pod('uid-1')], resourceVersion: '100', continue: 'token-1' }),
      watch: async () => ({ abort: (): void => {} }),
    };
    const sink = recorder(1);

    const result = await listAll(client, PODS, 500, sink);

    expect(sink.delivered).toHaveLength(1);
    expect([...result.uids]).toEqual(['uid-1']);
  });
});

describe('openWatch', () => {
  const client = (open: (phase: PhaseHandler, close: CloseHandler) => void): KubeClient => ({
    list: async (): Promise<ListPage> => ({ items: [] }),
    watch: async (_resource: WatchedResource, _from: string, phase: PhaseHandler, close: CloseHandler) => {
      queueMicrotask(() => open(phase, close));
      return { abort: (): void => {} };
    },
  });

  it('reads a stream that ends on a 410 as an expiry, whether it arrives as a frame or an error', async () => {
    const asFrame = await openWatch(client((phase) => phase('ERROR', { kind: 'Status', reason: 'Expired', code: 410 })), PODS, '100', recorder());
    const asError = await openWatch(client((_phase, close) => close(new Error('410 Gone'))), PODS, '100', recorder());

    expect(asFrame).toEqual({ kind: 'expired' });
    expect(asError).toEqual({ kind: 'expired' });
  });

  it('settles once, however many times the library calls back', async () => {
    const outcome = await openWatch(
      client((phase, close) => {
        close();
        close(new Error('and again'));
        phase('ADDED', pod('uid-late'));
      }),
      PODS,
      '100',
      recorder(),
    );

    expect(outcome).toEqual({ kind: 'closed' });
  });

  it('hands the open stream to the watcher so it can be aborted', async () => {
    const sink = recorder();

    await openWatch(client((_phase, close) => close()), PODS, '100', sink);

    expect(sink.attached).toHaveLength(1);
  });
});
