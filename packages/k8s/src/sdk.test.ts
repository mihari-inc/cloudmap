// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { IN_CLUSTER_TOKEN_PATH, asKubeObjects, closeReason, createSdkClient, inPod, loadKubeConfig, reviewNamespace, toListPage, toWatchPhase } from './sdk.js';

/**
 * A kubeconfig pointing at a server that does not exist. Nothing in this file
 * opens a connection: loading a config, building a client and reading its
 * current context are all local operations.
 */
const KUBECONFIG = `apiVersion: v1
kind: Config
current-context: shop-eu
clusters:
  - name: shop
    cluster:
      server: https://127.0.0.1:59999
      insecure-skip-tls-verify: true
  - name: ops
    cluster:
      server: https://127.0.0.1:59998
      insecure-skip-tls-verify: true
contexts:
  - name: shop-eu
    context:
      cluster: shop
      user: cloudmap
  - name: ops-eu
    context:
      cluster: ops
      user: cloudmap
users:
  - name: cloudmap
    user:
      token: not-a-real-token
`;

const directory = mkdtempSync(join(tmpdir(), 'cloudmap-k8s-'));
const path = join(directory, 'kubeconfig');
writeFileSync(path, KUBECONFIG, 'utf8');

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('inPod', () => {
  it('is true only when the service account of a pod is actually mounted', () => {
    expect(inPod({ KUBERNETES_SERVICE_HOST: '10.96.0.1' }, () => true)).toBe(true);
    expect(inPod({ KUBERNETES_SERVICE_HOST: '10.96.0.1' }, () => false)).toBe(false);
    expect(inPod({}, () => true)).toBe(false);
  });

  it('looks for the service account token at the path the kubelet mounts it', () => {
    const probed: string[] = [];
    inPod({ KUBERNETES_SERVICE_HOST: '10.96.0.1' }, (file) => {
      probed.push(file);
      return true;
    });
    expect(probed).toEqual([IN_CLUSTER_TOKEN_PATH]);
  });
});

describe('loadKubeConfig', () => {
  it('builds the config from an explicit kubeconfig', () => {
    expect(loadKubeConfig({ kubeconfig: path }).getCurrentContext()).toBe('shop-eu');
  });

  it('honours an explicit context', () => {
    const config = loadKubeConfig({ kubeconfig: path, context: 'ops-eu' });
    expect(config.getCurrentContext()).toBe('ops-eu');
    expect(config.getCurrentCluster()?.server).toBe('https://127.0.0.1:59998');
  });

  it('refuses a context the kubeconfig does not define', () => {
    expect(() => loadKubeConfig({ kubeconfig: path, context: 'nowhere' })).toThrow(/nowhere/);
  });
});

describe('reviewNamespace', () => {
  it('reviews the namespace the deployment names', () => {
    expect(reviewNamespace({ CLOUDMAP_NAMESPACE: 'mihari' })).toBe('mihari');
    expect(reviewNamespace({ POD_NAMESPACE: 'observability' })).toBe('observability');
  });

  it('falls back to the default namespace', () => {
    expect(reviewNamespace({})).toBe('default');
  });
});

describe('createSdkClient', () => {
  it('binds the port to the client library without contacting anything', () => {
    const client = createSdkClient({ kubeconfig: path });
    expect(typeof client.list).toBe('function');
    expect(typeof client.watch).toBe('function');
    expect(typeof client.review).toBe('function');
  });
});

describe('closeReason', () => {
  it('treats the thirty-second abort of the client library as a close, not a failure', () => {
    // Watch sets AbortSignal.timeout(30_000) on every request, so this is the
    // common case: reporting it would put a timeout row on every kind of every
    // snapshot. The watcher resumes from the last resourceVersion instead.
    const timeout = new Error('The operation was aborted due to timeout');
    timeout.name = 'TimeoutError';
    expect(closeReason(timeout)).toBeUndefined();
    expect(closeReason(null)).toBeUndefined();
    expect(closeReason(undefined)).toBeUndefined();
    expect(closeReason({ error: 'Connection closed on server' })).toBeUndefined();
  });

  it('keeps a real failure', () => {
    const refused = new Error('Forbidden');
    expect(closeReason(refused)).toBe(refused);
  });
});

describe('asKubeObjects', () => {
  it('carries the API server JSON across unmodified, and drops what is not an object', () => {
    const items = [{ apiVersion: 'v1', kind: 'Pod', metadata: { uid: 'uid-1' } }, 'not an object', null];
    expect(asKubeObjects(items)).toEqual([{ apiVersion: 'v1', kind: 'Pod', metadata: { uid: 'uid-1' } }]);
    expect(asKubeObjects(undefined)).toEqual([]);
  });
});

describe('toListPage', () => {
  it('reads the items, the resourceVersion and the continue token of a list', () => {
    // The API server spells the token `continue`, a reserved word, which the
    // client library's generated model renames to `_continue`.
    const answer = {
      apiVersion: 'v1',
      kind: 'PodList',
      metadata: { resourceVersion: '2100', _continue: 'eyJ2IjoibWV0YS5rOHMuaW8vdjEi' },
      items: [{ apiVersion: 'v1', kind: 'Pod', metadata: { uid: 'uid-1' } }],
    };
    expect(toListPage(answer)).toEqual({
      items: [{ apiVersion: 'v1', kind: 'Pod', metadata: { uid: 'uid-1' } }],
      resourceVersion: '2100',
      continue: 'eyJ2IjoibWV0YS5rOHMuaW8vdjEi',
    });
  });

  it('reports no continue token on the last page', () => {
    expect(toListPage({ metadata: { resourceVersion: '2100', _continue: '' }, items: [] })).toEqual({ items: [], resourceVersion: '2100' });
    expect(toListPage({ metadata: { resourceVersion: '2100' }, items: [] })).toEqual({ items: [], resourceVersion: '2100' });
  });

  it('survives a response that is not a list at all', () => {
    expect(toListPage(undefined)).toEqual({ items: [] });
    expect(toListPage('nonsense')).toEqual({ items: [] });
  });
});

describe('toWatchPhase', () => {
  it('knows the five frames of a watch stream', () => {
    expect(['ADDED', 'MODIFIED', 'DELETED', 'BOOKMARK', 'ERROR'].map(toWatchPhase)).toEqual(['ADDED', 'MODIFIED', 'DELETED', 'BOOKMARK', 'ERROR']);
  });

  it('ignores a frame it does not know rather than inventing an event', () => {
    expect(toWatchPhase('PATCHED')).toBeUndefined();
    expect(toWatchPhase('constructor')).toBeUndefined();
  });
});
