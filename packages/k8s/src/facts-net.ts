// SPDX-License-Identifier: MIT

/**
 * Facts of the networking kinds: Service and Ingress.
 *
 * A `LoadBalancer` Service and an Ingress are where a cluster meets the
 * outside: `status.loadBalancer.ingress[]` carries the hostname or the address
 * of the cloud load balancer in front of it, which is both a network fact and
 * the alias the cloud side of the estate is matched on (§7.4, `represents`).
 */
import { addAkas } from '@mihari/cloudmap';
import type { Exposure } from '@mihari/cloudmap';

import type { KubeObject } from './api-types.js';
import type { KindFacts, NetworkFacts } from './facts-types.js';
import { asString, compact, numberAt, recordsAt, stringAt } from './json.js';

const CLUSTER_DOMAIN = 'svc.cluster.local';
const NONE = 'None';

/** Annotation cloud providers use to keep a LoadBalancer Service off the public internet. */
const INTERNAL_ANNOTATIONS: readonly string[] = Object.freeze([
  'service.beta.kubernetes.io/aws-load-balancer-internal',
  'service.beta.kubernetes.io/aws-load-balancer-scheme',
  'networking.gke.io/load-balancer-type',
  'service.beta.kubernetes.io/azure-load-balancer-internal',
]);

const INTERNAL_VALUES: ReadonlySet<string> = new Set(['true', 'internal', 'Internal']);

const loadBalancer = (object: KubeObject): { readonly hostnames: string[]; readonly ips: string[] } => {
  const rows = recordsAt(object, 'status.loadBalancer.ingress');
  return {
    hostnames: rows.flatMap((row) => (typeof row['hostname'] === 'string' ? [row['hostname']] : [])),
    ips: rows.flatMap((row) => (typeof row['ip'] === 'string' ? [row['ip']] : [])),
  };
};

const isInternal = (service: KubeObject): boolean =>
  INTERNAL_ANNOTATIONS.some((annotation) => {
    const value = asString((service.metadata?.annotations ?? {})[annotation]);
    return value !== undefined && INTERNAL_VALUES.has(value);
  });

const exposureOf = (service: KubeObject): Exposure => {
  const type = stringAt(service, 'spec.type') ?? 'ClusterIP';
  if (type !== 'LoadBalancer' && type !== 'NodePort') return 'internal';
  return isInternal(service) ? 'internal' : 'public';
};

const fqdn = (object: KubeObject): string | undefined => {
  const name = object.metadata?.name;
  const namespace = object.metadata?.namespace;
  return name === undefined || namespace === undefined ? undefined : `${name}.${namespace}.${CLUSTER_DOMAIN}`;
};

/** Facts of a `v1/Service`. */
export const serviceFacts = (service: KubeObject): KindFacts => {
  const lb = loadBalancer(service);
  const clusterIp = stringAt(service, 'spec.clusterIP');
  const privateIps = clusterIp === undefined || clusterIp === NONE ? [] : [clusterIp];
  const dnsNames = [fqdn(service), stringAt(service, 'spec.externalName'), ...lb.hostnames].flatMap((name) =>
    name === undefined ? [] : [name],
  );
  const ports = recordsAt(service, 'spec.ports').flatMap((port) => (typeof port['port'] === 'number' ? [port['port']] : []));
  return compact<KindFacts>({
    state: 'available',
    exposure: exposureOf(service),
    network: compact<NetworkFacts>({ privateIps, publicIps: lb.ips, dnsNames, ports: ports.length === 0 ? undefined : ports }),
    akas: addAkas([], ...privateIps, ...dnsNames, ...lb.ips),
  });
};

/** Hosts an Ingress serves, in rule order. */
export const ingressHosts = (ingress: KubeObject): string[] =>
  recordsAt(ingress, 'spec.rules').flatMap((rule) => (typeof rule['host'] === 'string' ? [rule['host']] : []));

/** Facts of a `networking.k8s.io/v1/Ingress`. */
export const ingressFacts = (ingress: KubeObject): KindFacts => {
  const lb = loadBalancer(ingress);
  const hosts = ingressHosts(ingress);
  const dnsNames = addAkas(hosts, ...lb.hostnames);
  return compact<KindFacts>({
    state: lb.hostnames.length + lb.ips.length === 0 ? 'pending' : 'available',
    exposure: 'public',
    network: { privateIps: [], publicIps: lb.ips, dnsNames },
    akas: addAkas(dnsNames, ...lb.ips),
  });
};

/** Port of the first backend of the first rule, used as the edge attribute of Ingress → Service. */
export const ingressBackendPort = (path: unknown): number | undefined => numberAt(path, 'backend.service.port.number');
