// SPDX-License-Identifier: MIT

/**
 * Secret-shaped markers planted in the hand-written API objects.
 *
 * Every string below sits in a field the Kubernetes API really does return and
 * that customers really do fill with credentials (05-TECH-DOC.md §6.4). No
 * emitted `Resource` may contain any of them: `prune.test.ts` greps the whole
 * JSON of the pruned objects, and `snapshot.test.ts` greps the whole snapshot.
 */

/** The planted strings, in the order of the pruning table they exercise. */
export const PLANTED = Object.freeze({
  args: 'cm-planted-args',
  command: 'cm-planted-command',
  envValue: 'cm-planted-envvalue',
  secretKeyRef: 'cm-planted-secretkeyref',
  envFrom: 'cm-planted-envfrom',
  volumeSecret: 'cm-planted-volumesecret',
  volumeConfigMap: 'cm-planted-volumeconfigmap',
  imagePullSecret: 'cm-planted-imagepullsecret',
  lastApplied: 'cm-planted-lastapplied',
  managedFields: 'cm-planted-managedfields',
  tlsSecret: 'cm-planted-tlssecret',
  storageClassParameter: 'cm-planted-storageclassparameter',
  annotation: 'cm-planted-annotation',
});

/** Every planted marker as a flat list, for the grep assertions. */
export const PLANTED_MARKERS: readonly string[] = Object.freeze(Object.values(PLANTED));

/** `metadata.managedFields` as the API server returns it — always dropped. */
export const managedFields: readonly unknown[] = Object.freeze([
  {
    manager: 'kubectl-client-side-apply',
    operation: 'Update',
    apiVersion: 'v1',
    fieldsType: 'FieldsV1',
    fieldsV1: { 'f:spec': { 'f:containers': { note: PLANTED.managedFields } } },
  },
]);

/** Annotations of every fixture object: one allowlisted prefix, two that must be dropped. */
export const annotations: Readonly<Record<string, string>> = Object.freeze({
  'kubectl.kubernetes.io/last-applied-configuration': `{"env":[{"name":"DB_PASSWORD","value":"${PLANTED.lastApplied}"}]}`,
  'internal.example.com/owner': PLANTED.annotation,
  'service.beta.kubernetes.io/aws-load-balancer-type': 'nlb',
});

/** A container as customers write it: image and ports next to args, command and env. */
export const container = (name: string, image: string, port: number): Record<string, unknown> => ({
  name,
  image,
  ports: [{ name: 'http', containerPort: port, protocol: 'TCP' }],
  resources: { requests: { cpu: '500m', memory: '512Mi' }, limits: { cpu: '1', memory: '1Gi' } },
  args: [`--password=${PLANTED.args}`],
  command: ['/bin/sh', '-c', `echo ${PLANTED.command}`],
  env: [
    { name: 'DB_PASSWORD', value: PLANTED.envValue },
    { name: 'API_KEY', valueFrom: { secretKeyRef: { name: PLANTED.secretKeyRef, key: 'token' } } },
  ],
  envFrom: [{ secretRef: { name: PLANTED.envFrom } }],
  securityContext: { runAsUser: 1000 },
});

/** A pod spec with the volumes, pull secrets and containers the pruning table names. */
export const podSpec = (
  nodeName: string,
  containers: readonly Record<string, unknown>[],
  claimName?: string,
): Record<string, unknown> => ({
  nodeName,
  serviceAccountName: 'web',
  containers,
  initContainers: [{ name: 'init', image: 'busybox:1.36', command: ['sh', '-c', `echo ${PLANTED.command}`] }],
  imagePullSecrets: [{ name: PLANTED.imagePullSecret }],
  hostAliases: [{ ip: '10.0.0.9', hostnames: ['legacy.internal'] }],
  volumes: [
    ...(claimName === undefined ? [] : [{ name: 'data', persistentVolumeClaim: { claimName } }]),
    { name: 'creds', secret: { secretName: PLANTED.volumeSecret } },
    { name: 'config', configMap: { name: PLANTED.volumeConfigMap } },
  ],
});
