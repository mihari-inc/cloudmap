// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import type { CloseHandler, KubeClient, ListPage, PhaseHandler } from './client.js';
import { createCollector } from './collector.js';
import { CLUSTER_UID, clusterObjects } from './__fixtures__/cluster.js';
import { PLANTED_MARKERS } from './__fixtures__/planted.js';
import { GRANTED_NOT_WATCHED, REVIEW_RESOURCE, grantKey, grantedResources } from './policy.js';
import type { WatchedResource } from './resources.js';
import { E_NOT_GRANTED, E_REVIEW_UNAVAILABLE, createKubeSource, selfSubjectRulesReview } from './source.js';

const SECRETS: WatchedResource = Object.freeze({ group: '', version: 'v1', plural: 'secrets', kind: 'Secret', namespaced: true });
const CONFIGMAPS: WatchedResource = Object.freeze({ group: '', version: 'v1', plural: 'configmaps', kind: 'ConfigMap', namespaced: true });

interface Fake {
  readonly client: KubeClient;
  /** `group/resource` of every list the adapter issued. */
  readonly listed: readonly string[];
  /** `group/resource` of every watch the adapter opened. */
  readonly watched: readonly string[];
  readonly reviews: number;
}

const review = Object.freeze({
  apiVersion: 'authorization.k8s.io/v1',
  kind: 'SelfSubjectRulesReview',
  status: { incomplete: false, resourceRules: [{ verbs: ['get', 'list', 'watch'], apiGroups: [''], resources: ['pods'] }] },
});

/**
 * An object as an API server lists it. The kind is named once, on the list
 * (`PodList`); the items carry neither `apiVersion` nor `kind`.
 */
const asListed = ({ apiVersion: _apiVersion, kind: _kind, ...item }: KubeObject): KubeObject => item;

const createFake = (objects: readonly KubeObject[] = clusterObjects): Fake => {
  const listed: string[] = [];
  const watched: string[] = [];
  const counters = { reviews: 0 };
  const client: KubeClient = {
    list: async (resource: WatchedResource): Promise<ListPage> => {
      listed.push(grantKey(resource.group, resource.plural));
      return { items: objects.filter((object) => object.kind === resource.kind).map(asListed), resourceVersion: '100' };
    },
    watch: async (resource: WatchedResource, _from: string, _phase: PhaseHandler, _close: CloseHandler) => {
      watched.push(grantKey(resource.group, resource.plural));
      return { abort: (): void => {} };
    },
    review: async (): Promise<unknown> => {
      counters.reviews += 1;
      return review;
    },
  };
  return {
    client,
    listed,
    watched,
    get reviews(): number {
      return counters.reviews;
    },
  };
};

/** Every `group/resource` the shipped ClusterRole grants and an informer is expected to open. */
const expectedWatchSet = (): readonly string[] =>
  [...grantedResources()]
    .filter((key) => !GRANTED_NOT_WATCHED.includes(key) && !key.endsWith(`/${REVIEW_RESOURCE}`))
    .sort();

describe('createKubeSource', () => {
  it('opens a watch for every resource the ClusterRole grants and for no resource it does not', async () => {
    const fake = createFake();
    const collector = createCollector({
      source: createKubeSource({ client: fake.client, delay: async (): Promise<void> => {} }),
      name: 'shop-eu',
      observedAt: () => '2026-09-09T09:00:00.000Z',
    });

    await collector.start();

    expect([...fake.watched].sort()).toEqual(expectedWatchSet());
    expect([...fake.listed].sort()).toEqual(expectedWatchSet());
    await collector.stop();
  });

  it('never lists or watches a Secret or a ConfigMap', async () => {
    const fake = createFake();
    const source = createKubeSource({ client: fake.client, delay: async (): Promise<void> => {} });
    const errors: unknown[] = [];

    for (const resource of [SECRETS, CONFIGMAPS]) {
      const handle = await source.watch(resource, () => {}, (error) => errors.push(error));
      handle.stop();
    }

    expect(fake.listed).toEqual([]);
    expect(fake.watched).toEqual([]);
    expect(errors).toHaveLength(2);
    expect(errors.every((error) => isCloudmapError(error) && error.code === E_NOT_GRANTED)).toBe(true);
  });

  it('resolves the cluster identity from the kube-system namespace UID', async () => {
    const fake = createFake();
    const collector = createCollector({
      source: createKubeSource({ client: fake.client, delay: async (): Promise<void> => {} }),
      name: 'shop-eu',
      observedAt: () => '2026-09-09T09:00:00.000Z',
    });

    await collector.start();
    const described = await collector.describeScope();

    expect(described.scope.externalId).toBe(CLUSTER_UID);
    expect(described.scope.provider).toBe('kubernetes');
    expect(described.counts['v1/Pod']).toBeGreaterThan(0);
    await collector.stop();
  });

  it('holds nothing but pruned objects, planted credentials included', async () => {
    const fake = createFake();
    const collector = createCollector({
      source: createKubeSource({ client: fake.client, delay: async (): Promise<void> => {} }),
      name: 'shop-eu',
      observedAt: () => '2026-09-09T09:00:00.000Z',
    });

    await collector.start();
    const held = JSON.stringify(collector.objects());

    for (const marker of PLANTED_MARKERS) expect(held).not.toContain(marker);
    expect(held).not.toContain('managedFields');
    await collector.stop();
  });

  it('stops every watch it opened', async () => {
    const stopped: string[] = [];
    const client: KubeClient = {
      list: async (): Promise<ListPage> => ({ items: [], resourceVersion: '1' }),
      watch: async (resource: WatchedResource) => ({ abort: (): void => { stopped.push(resource.plural); } }),
    };
    const source = createKubeSource({ client, delay: async (): Promise<void> => {} });

    const handle = await source.watch({ group: '', version: 'v1', plural: 'pods', kind: 'Pod', namespaced: true }, () => {}, () => {});
    handle.stop();
    handle.stop();

    expect(stopped).toEqual(['pods']);
  });

  it('reports a client it cannot build as one denied kind, never as a crashed run', async () => {
    // No client is injected here, so the adapter loads its SDK binding and asks
    // it for a kubeconfig that does not exist. Nothing is contacted: the
    // failure happens while reading the file.
    const source = createKubeSource({ kubeconfig: '/nonexistent/cloudmap/kubeconfig', delay: async (): Promise<void> => {} });
    const errors: unknown[] = [];

    const handle = await source.watch({ group: '', version: 'v1', plural: 'pods', kind: 'Pod', namespaced: true }, () => {}, (error) => errors.push(error));
    handle.stop();

    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toMatch(/nonexistent/);
  });
});

describe('selfSubjectRulesReview', () => {
  it('asks the client for the review the agent self-check reads', async () => {
    const fake = createFake();
    const source = createKubeSource({ client: fake.client, delay: async (): Promise<void> => {} });

    expect(await selfSubjectRulesReview(source)).toEqual(review);
    expect(fake.reviews).toBe(1);
  });

  it('refuses when the client cannot create one', async () => {
    const client: KubeClient = {
      list: async (): Promise<ListPage> => ({ items: [], resourceVersion: '1' }),
      watch: async () => ({ abort: (): void => {} }),
    };
    await expect(createKubeSource({ client }).review()).rejects.toMatchObject({ code: E_REVIEW_UNAVAILABLE });
  });

  it('refuses a source it did not build rather than pretending the check ran', async () => {
    await expect(selfSubjectRulesReview({ watch: async () => ({ stop: (): void => {} }) })).rejects.toMatchObject({ code: E_REVIEW_UNAVAILABLE });
  });
});
