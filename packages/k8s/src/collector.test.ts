// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CLUSTER_UID, UID, clusterObjects, webPod } from './__fixtures__/cluster.js';
import type { KubeObject, WatchEvent } from './api-types.js';
import { createCollector } from './collector.js';
import type { KubeSource } from './collector.js';
import { WATCHED_RESOURCES } from './resources.js';
import type { WatchedResource } from './resources.js';

interface Fake {
  readonly source: KubeSource;
  readonly emit: (event: WatchEvent) => void;
  readonly fail: (plural: string, error: unknown) => void;
  readonly stopped: readonly string[];
  readonly opened: readonly string[];
}

/** A source that replays the hand-written objects: no cluster, no client library. */
const fakeSource = (objects: readonly KubeObject[] = clusterObjects): Fake => {
  const events = new Map<string, (event: WatchEvent) => void>();
  const pluralByKind = new Map(WATCHED_RESOURCES.map((resource) => [resource.kind, resource.plural] as const));
  const errors = new Map<string, (error: unknown) => void>();
  const stopped: string[] = [];
  const opened: string[] = [];
  const source: KubeSource = {
    watch: async (resource: WatchedResource, onEvent, onError) => {
      opened.push(resource.plural);
      events.set(resource.plural, onEvent);
      errors.set(resource.plural, onError);
      for (const object of objects.filter((candidate) => candidate.kind === resource.kind)) onEvent({ type: 'ADDED', object });
      return { stop: () => stopped.push(resource.plural) };
    },
  };
  return {
    source,
    emit: (event) => {
      events.get(pluralByKind.get(event.object.kind ?? '') ?? '')?.(event);
    },
    fail: (plural, error) => errors.get(plural)?.(error),
    stopped,
    opened,
  };
};

const started = async (fake: Fake): Promise<ReturnType<typeof createCollector>> => {
  const collector = createCollector({ source: fake.source, name: 'shop-eu', observedAt: () => '2026-09-09T09:00:00.000Z' });
  await collector.start();
  return collector;
};

describe('createCollector', () => {
  it('bounds how many objects one kind may contribute and says so in coverage', async () => {
    // The API server is on the far side of a trust boundary. Pruning bounds the
    // size of each object; without this ceiling nothing bounds their number,
    // and the server-side maxResources cap only applies long after the whole
    // snapshot has been assembled in this process's memory.
    const fake = fakeSource();
    const collector = createCollector({
      source: fake.source,
      name: 'shop-eu',
      observedAt: () => '2026-09-09T09:00:00.000Z',
      maxPerType: 1,
    });
    await collector.start();

    for (let index = 0; index < 5; index += 1) {
      fake.emit({
        type: 'ADDED',
        object: { ...webPod, metadata: { ...webPod.metadata, name: `flood-${String(index)}`, uid: `flood-uid-${String(index)}` } },
      });
    }

    const snapshot = await collector.snapshot();
    const pods = snapshot.resources.filter((resource) => resource.type === 'v1/Pod');
    expect(pods).toHaveLength(1);
    expect(collector.stats().dropped).toBeGreaterThan(0);

    const row = snapshot.coverage.find((entry) => entry.status === 'truncated' && (entry.error ?? '').startsWith('v1/Pod'));
    expect(row?.provider).toBe('kubernetes');
    expect(row?.error).toMatch(/refused [1-9]\d* more/);
  });


  it('opens one informer per watched resource and never one for a secret', async () => {
    const fake = fakeSource();
    await started(fake);
    expect(fake.opened).toEqual(WATCHED_RESOURCES.map((resource) => resource.plural));
    expect(fake.opened).not.toContain('secrets');
    expect(fake.opened).not.toContain('configmaps');
  });

  it('builds a full snapshot of everything the informers hold', async () => {
    const collector = await started(fakeSource());
    const snapshot = await collector.snapshot();
    expect(snapshot.scopes[0]?.externalId).toBe(CLUSTER_UID);
    expect(snapshot.resources.length).toBeGreaterThan(20);
    expect(collector.stats().objects).toBe(clusterObjects.length);
  });

  it('coalesces N events for one object into one change', async () => {
    const fake = fakeSource();
    const collector = await started(fake);
    await collector.snapshot();
    const before = collector.stats();
    expect(before.changed).toBe(0);
    for (let index = 0; index < 50; index += 1) {
      fake.emit({ type: 'MODIFIED', object: { ...webPod, status: { ...(webPod['status'] as object), podIP: `10.244.1.${index}` } } });
    }
    const after = collector.stats();
    expect(after.events - before.events).toBe(50);
    expect(after.changed).toBe(1);
    await collector.snapshot();
    expect(collector.stats().changed).toBe(0);
  });

  it('does not mark a change when a resync redelivers an identical object', async () => {
    const fake = fakeSource();
    const collector = await started(fake);
    await collector.snapshot();
    fake.emit({ type: 'MODIFIED', object: webPod });
    expect(collector.stats().changed).toBe(0);
    expect(collector.stats().events).toBeGreaterThan(0);
  });

  it('drops a deleted object from the next snapshot', async () => {
    const fake = fakeSource();
    const collector = await started(fake);
    fake.emit({ type: 'DELETED', object: webPod });
    const snapshot = await collector.snapshot();
    expect(snapshot.resources.find((resource) => resource.nativeId === UID.webPod)).toBeUndefined();
    expect(snapshot.resources.find((resource) => resource.nativeId === `${UID.webPod}/web`)).toBeUndefined();
  });

  it('turns a watch failure into a coverage row instead of an exception', async () => {
    const fake = fakeSource();
    const collector = await started(fake);
    fake.fail('ingresses', new Error('ingresses is forbidden: User cannot list resource'));
    fake.fail('storageclasses', new Error('context deadline exceeded'));
    const snapshot = await collector.snapshot();
    const denied = snapshot.coverage.find((row) => row.service === 'networking');
    expect(denied?.status).toBe('denied');
    expect(denied?.error).toContain('forbidden');
    expect(snapshot.coverage.find((row) => row.service === 'storage')?.status).toBe('timeout');
    expect(snapshot.coverage.filter((row) => row.service === 'networking')).toHaveLength(1);
    expect(snapshot.coverage.some((row) => row.status === 'ok')).toBe(true);
  });

  it('stops every informer it opened', async () => {
    const fake = fakeSource();
    const collector = await started(fake);
    await collector.stop();
    expect([...fake.stopped].sort()).toEqual(WATCHED_RESOURCES.map((resource) => resource.plural).sort());
  });

  it('describes the scope without building a snapshot', async () => {
    const collector = await started(fakeSource());
    const described = await collector.describeScope();
    expect(described.scope.externalId).toBe(CLUSTER_UID);
    expect(described.counts['v1/Pod']).toBe(4);
  });

  it('never keeps an unpruned object in memory', async () => {
    const collector = await started(fakeSource());
    expect(JSON.stringify(collector.objects())).not.toContain('managedFields');
  });
});
