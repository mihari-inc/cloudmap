// SPDX-License-Identifier: MIT

/**
 * Build-time cherry-pick lists: the input of `scripts/gen-icons.mts`. Only the
 * glyphs named here are copied into `tier1.generated.ts`; the icon packages
 * themselves stay devDependencies and are never shipped.
 */

/** Lucide glyphs (ISC) taken from `@iconify-json/lucide`, ref prefix `lu:`. */
export const LUCIDE_SLUGS = Object.freeze([
  'activity', 'archive', 'arrow-right-left', 'bell', 'bot', 'box', 'boxes', 'brain', 'building', 'building-2',
  'cable', 'calendar', 'camera', 'chart-line', 'circle-dot', 'clock', 'cloud', 'cloud-cog', 'code', 'component',
  'container', 'cpu', 'database', 'disc', 'earth', 'eye', 'file-key', 'file-text', 'fingerprint', 'folder',
  'gauge', 'git-branch', 'globe', 'hard-drive', 'hexagon', 'image', 'inbox', 'key', 'key-round', 'landmark',
  'layers', 'link', 'lock', 'mail', 'map-pin', 'memory-stick', 'network', 'package', 'plug', 'repeat',
  'rocket', 'route', 'router', 'scroll-text', 'search', 'send', 'server', 'settings', 'shield', 'shield-check',
  'sparkles', 'split', 'table', 'tag', 'target', 'terminal', 'timer', 'user', 'users', 'waypoints',
  'wifi', 'workflow', 'wrench', 'zap',
] as const);

/** Carbon glyphs (Apache-2.0) taken from `@iconify-json/carbon`, ref prefix `cb:`. */
export const CARBON_IDS = Object.freeze([
  'api-1', 'autoscaling', 'bare-metal-server', 'bastion-host', 'block-storage', 'build-tool', 'certificate',
  'cloud-app', 'container-registry', 'container-services', 'content-delivery-network', 'data-base', 'data-table',
  'deploy', 'direct-link', 'dns-services', 'edge-node', 'encryption', 'event-schedule', 'events', 'file-storage',
  'firewall', 'flow-data', 'function', 'gateway', 'ip', 'kubernetes', 'load-balancer-application',
  'load-balancer-global', 'load-balancer-network', 'load-balancer-vpc', 'machine-learning-model', 'notification',
  'object-storage', 'password', 'queued', 'router', 'server-dns', 'subnet-acl-rules', 'user-role',
  'virtual-machine', 'virtual-private-cloud', 'vpn', 'vpn-connection',
] as const);

/** Upstream repository of the Kubernetes Icons Set. */
export const K8S_COMMUNITY_REPO = 'kubernetes/community';

/** Commit of `kubernetes/community` the icons under `src/icons/k8s/` were copied from. */
export const K8S_COMMUNITY_COMMIT = 'e7a51e1eac426c250fdd7a2cd7992733c04d1ecb';

/** One vendored Kubernetes icon: its ref name (`k8s:<name>`) and upstream path. */
export interface K8sIconPick {
  readonly name: string;
  readonly path: string;
}

const resource = (name: string): K8sIconPick => Object.freeze({ name, path: `icons/svg/resources/unlabeled/${name}.svg` });
const infrastructure = (name: string): K8sIconPick =>
  Object.freeze({ name, path: `icons/svg/infrastructure_components/unlabeled/${name}.svg` });

/** Kubernetes community icons (Apache-2.0 option of the dual licence), ref prefix `k8s:`. */
export const K8S_ICONS: readonly K8sIconPick[] = Object.freeze([
  ...['c-role', 'cm', 'crb', 'crd', 'cronjob', 'deploy', 'ds', 'ep', 'group', 'hpa', 'ing', 'job', 'limits', 'netpol', 'ns',
    'pod', 'psp', 'pv', 'pvc', 'quota', 'rb', 'role', 'rs', 'sa', 'sc', 'secret', 'sts', 'svc', 'user', 'vol'].map(resource),
  ...['control-plane', 'etcd', 'node'].map(infrastructure),
]);
