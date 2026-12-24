// SPDX-License-Identifier: MIT

/**
 * Facts of the compute kinds: Node, Pod and the synthetic container.
 *
 * A node's `spec.providerID` is the join that later ties a cluster to a cloud
 * account: it is parsed into `akas` here rather than into a `represents` edge,
 * because the cloud instance is not part of a Kubernetes-only snapshot — the
 * server merges the two estates on those aliases (`linkEntity`, §7.6).
 */
import { addAkas } from '@mihari/cloudmap';
import type { State } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import type { KindFacts, NetworkFacts, SizeFacts, ZoneLookup } from './facts-types.js';
import { asString, boolAt, compact, recordsAt, stringAt } from './json.js';
import { ZONE_LABEL, labelOf } from './identity.js';
import { parseProviderId } from './provider-id.js';
import { parseCpu, parseMemoryMb } from './quantity.js';

const addressesOfType = (node: KubeObject, type: string): string[] =>
  recordsAt(node, 'status.addresses')
    .filter((address) => address['type'] === type)
    .flatMap((address) => (typeof address['address'] === 'string' ? [address['address']] : []));

const READY = 'Ready';

/** `Ready=True` is the only state a node reports positively; anything else is a node that cannot take work. */
const nodeState = (node: KubeObject): { readonly state: State; readonly stateRaw: string } => {
  const ready = recordsAt(node, 'status.conditions').find((condition) => condition['type'] === READY)?.['status'];
  if (ready === 'True') {
    return boolAt(node, 'spec.unschedulable') === true
      ? { state: 'stopped', stateRaw: 'SchedulingDisabled' }
      : { state: 'running', stateRaw: READY };
  }
  return ready === undefined ? { state: 'unknown', stateRaw: 'Unknown' } : { state: 'error', stateRaw: 'NotReady' };
};

/** Facts of a `v1/Node`. */
export const nodeFacts = (node: KubeObject): KindFacts => {
  const provider = parseProviderId(stringAt(node, 'spec.providerID') ?? '');
  const privateIps = addressesOfType(node, 'InternalIP');
  const dnsNames = [...addressesOfType(node, 'Hostname'), ...addressesOfType(node, 'ExternalDNS')];
  const systemUuid = stringAt(node, 'status.nodeInfo.systemUUID');
  return compact<KindFacts>({
    ...nodeState(node),
    exposure: addressesOfType(node, 'ExternalIP').length === 0 ? 'none' : 'public',
    network: { privateIps, publicIps: addressesOfType(node, 'ExternalIP'), dnsNames },
    size: compact<SizeFacts>({
      cpu: parseCpu(stringAt(node, 'status.capacity.cpu')),
      memoryMb: parseMemoryMb(stringAt(node, 'status.capacity.memory')),
    }),
    akas: addAkas(provider?.akas ?? [], ...privateIps, ...dnsNames, ...(systemUuid === undefined ? [] : [systemUuid])),
    zone: labelOf(node, ZONE_LABEL) ?? provider?.zone,
  });
};

const POD_STATES: Readonly<Record<string, State>> = Object.freeze({
  Pending: 'pending',
  Running: 'running',
  Succeeded: 'terminated',
  Failed: 'error',
  Unknown: 'unknown',
});

/** Container ports declared by a pod (or a pod template), in declaration order. */
export const containerPorts = (spec: unknown): number[] =>
  recordsAt(spec, 'containers').flatMap((container) =>
    recordsAt(container, 'ports').flatMap((port) => (typeof port['containerPort'] === 'number' ? [port['containerPort']] : [])),
  );

const sumRequests = (spec: unknown): SizeFacts => {
  const containers = recordsAt(spec, 'containers');
  const total = (path: string, parse: (value: unknown) => number | undefined): number | undefined => {
    const values = containers.flatMap((container) => {
      const parsed = parse(stringAt(container, path));
      return parsed === undefined ? [] : [parsed];
    });
    return values.length === 0 ? undefined : Number(values.reduce((sum, value) => sum + value, 0).toFixed(3));
  };
  return compact<SizeFacts>({
    cpu: total('resources.requests.cpu', parseCpu),
    memoryMb: total('resources.requests.memory', parseMemoryMb),
  });
};

/** Facts of a `v1/Pod`; the zone comes from the node it was scheduled on. */
export const podFacts = (pod: KubeObject, zones: ZoneLookup): KindFacts => {
  const phase = stringAt(pod, 'status.phase');
  const podIp = stringAt(pod, 'status.podIP');
  const ports = containerPorts(pod['spec']);
  const nodeName = stringAt(pod, 'spec.nodeName');
  return compact<KindFacts>({
    state: (phase === undefined ? undefined : POD_STATES[phase]) ?? 'unknown',
    stateRaw: phase,
    exposure: 'none',
    network: compact<NetworkFacts>({
      privateIps: podIp === undefined ? [] : [podIp],
      publicIps: [],
      dnsNames: [],
      ports: ports.length === 0 ? undefined : ports,
    }),
    size: sumRequests(pod['spec']),
    akas: podIp === undefined ? [] : [podIp],
    zone: nodeName === undefined ? undefined : zones.zoneByNode.get(nodeName),
  });
};

/** Facts of one `spec.containers[]` entry, using the matching `status.containerStatuses[]` row. */
export const containerFacts = (container: Record<string, unknown>, status: Record<string, unknown> | undefined): KindFacts => {
  const running = status === undefined ? undefined : Object.keys(status['state'] === undefined ? {} : (status['state'] as object))[0];
  const ports = recordsAt(container, 'ports').flatMap((port) => (typeof port['containerPort'] === 'number' ? [port['containerPort']] : []));
  return compact<KindFacts>({
    state: running === 'running' ? 'running' : running === 'terminated' ? 'terminated' : running === 'waiting' ? 'pending' : 'unknown',
    stateRaw: running,
    exposure: 'none',
    network: ports.length === 0 ? undefined : { privateIps: [], publicIps: [], dnsNames: [], ports },
    size: compact<SizeFacts>({
      cpu: parseCpu(stringAt(container, 'resources.requests.cpu')),
      memoryMb: parseMemoryMb(stringAt(container, 'resources.requests.memory')),
    }),
    akas: [asString(status?.['containerID']), asString(status?.['imageID'])].flatMap((aka) => (aka === undefined ? [] : [aka])),
  });
};
