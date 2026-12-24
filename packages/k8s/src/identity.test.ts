// SPDX-License-Identifier: MIT
import { isCloudmapError } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { CLUSTER_UID, clusterObjects, namespaces, nodes } from './__fixtures__/cluster.js';
import { E_CLUSTER_IDENTITY, clusterIdentity, clusterScopeRef } from './identity.js';

describe('clusterIdentity', () => {
  it('takes the cluster uid from the kube-system namespace, not from a name', () => {
    const identity = clusterIdentity(clusterObjects, { name: 'shop-eu' });
    expect(identity.uid).toBe(CLUSTER_UID);
    expect(identity.name).toBe('shop-eu');
  });

  it('reads platform, cloud, region and version from the nodes', () => {
    const identity = clusterIdentity(clusterObjects);
    expect(identity).toMatchObject({ cloud: 'aws', platform: 'eks', region: 'eu-west-1', version: 'v1.31.2' });
  });

  it('falls back to a neutral platform when no node names a cloud', () => {
    const identity = clusterIdentity(namespaces);
    expect(identity.platform).toBe('kubernetes');
    expect(identity.cloud).toBeUndefined();
    expect(identity.region).toBeUndefined();
  });

  it('raises a typed error when kube-system is not in the set', () => {
    const withoutKubeSystem = clusterObjects.filter((object) => object.metadata?.name !== 'kube-system');
    const thrown = ((): unknown => {
      try {
        return clusterIdentity(withoutKubeSystem);
      } catch (error: unknown) {
        return error;
      }
    })();
    expect(isCloudmapError(thrown)).toBe(true);
    expect(isCloudmapError(thrown) ? thrown.code : '').toBe(E_CLUSTER_IDENTITY);
  });

  it('builds the ScopeRef the wire envelope carries', () => {
    expect(clusterScopeRef(clusterIdentity(clusterObjects, { name: 'shop-eu' }))).toEqual({
      provider: 'kubernetes',
      externalId: CLUSTER_UID,
      name: 'shop-eu',
      platform: 'eks',
      region: 'eu-west-1',
    });
  });

  it('prefers the well-known region label to the providerID', () => {
    const labelled = { apiVersion: 'v1', kind: 'Node', metadata: { name: 'n', uid: 'u', labels: { 'topology.kubernetes.io/region': 'us-east-2' } } };
    expect(clusterIdentity([...namespaces, labelled]).region).toBe('us-east-2');
  });

  it('reads the region from the providerID when no label carries it', () => {
    expect(clusterIdentity([...namespaces, nodes[0] as never]).region).toBe('eu-west-1');
  });
});
