// SPDX-License-Identifier: MIT

/**
 * Typed view over `k8s.yaml`, the least-privilege Kubernetes RBAC of the agent.
 *
 * The YAML text is embedded here as {@link K8S_RBAC_YAML} rather than read from
 * disk: the package targets browsers and bundlers as well as Node, and no
 * bundler inlines a `.yaml` import. `k8s.yaml` stays in the tree so an operator
 * can `kubectl apply -f` it, and `k8s.test.ts` asserts the two are byte for byte
 * identical, so the file and the constant cannot drift apart.
 */
import { CloudmapError } from '../errors.js';
import { POLICY_INVALID, parseRbacDocuments } from './rbac-yaml.js';
import type { RbacDocument } from './types.js';

/** Name of the single Secret the agent's keypair lives in. */
export const K8S_AGENT_KEY_SECRET_NAME = 'cloudmap-agent-key';

/** Name of the read-only inventory ClusterRole. */
export const K8S_CLUSTER_ROLE_NAME = 'cloudmap-agent';

/** Verbs the inventory rules grant, and the only verbs they may grant. */
export const K8S_READ_VERBS: readonly string[] = Object.freeze(['get', 'list', 'watch']);

/** Verbs the namespaced Role grants on the key Secret. `create` is never among them. */
export const K8S_KEY_SECRET_VERBS: readonly string[] = Object.freeze(['get', 'update', 'patch']);

/** Resources that are never listed, never watched and carry no RBAC verb at all. */
export const K8S_EXCLUDED_RESOURCES: readonly string[] = Object.freeze(['secrets', 'configmaps']);

/** The shipped RBAC YAML, byte for byte identical to `k8s.yaml`. */
export const K8S_RBAC_YAML: string = "# Least-privilege RBAC for the cloudmap Kubernetes agent.\n#\n# The ClusterRole is read-only: get/list/watch on the inventory kinds only.\n# `secrets` and `configmaps` are never listed and never watched, so no RBAC\n# verb on them appears below and the agent cannot read them even by mistake.\n#\n# The single non-read rule is `create` on `selfsubjectrulesreviews`, the\n# subject-access review the agent runs against itself at start-up to refuse to\n# run when it holds write verbs it should not have. It creates no object: the\n# API server answers the review in the response body.\n#\n# Apply with: kubectl apply -f cloudmap-k8s-rbac.yaml\napiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: cloudmap-agent\nrules:\n  - apiGroups: [\"\"]\n    resources: [\"namespaces\", \"nodes\", \"pods\", \"services\", \"persistentvolumeclaims\", \"persistentvolumes\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"apps\"]\n    resources: [\"deployments\", \"statefulsets\", \"daemonsets\", \"replicasets\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"batch\"]\n    resources: [\"jobs\", \"cronjobs\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"discovery.k8s.io\"]\n    resources: [\"endpointslices\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"networking.k8s.io\"]\n    resources: [\"ingresses\", \"ingressclasses\", \"networkpolicies\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"storage.k8s.io\"]\n    resources: [\"storageclasses\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n  - apiGroups: [\"autoscaling\"]\n    resources: [\"horizontalpodautoscalers\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n# Optional: drop this rule when the Gateway API CRDs are not installed.\n  - apiGroups: [\"gateway.networking.k8s.io\"]\n    resources: [\"gateways\", \"httproutes\"]\n    verbs: [\"get\", \"list\", \"watch\"]\n# Start-up self-check only. Creates no object.\n  - apiGroups: [\"authorization.k8s.io\"]\n    resources: [\"selfsubjectrulesreviews\"]\n    verbs: [\"create\"]\n---\n# The agent's Ed25519 keypair lives in one pre-created Secret that the chart\n# owns. The Role below is namespaced and pinned by `resourceNames` to that one\n# object, with get/update/patch and never `create`: Kubernetes cannot scope\n# `create` by `resourceNames` (the object name is unknown at authorization\n# time), so a `create` rule would let this ServiceAccount create arbitrary\n# Secrets in the namespace. The Secret is therefore created empty by the\n# installer and the agent writes its keypair into the existing object.\napiVersion: rbac.authorization.k8s.io/v1\nkind: Role\nmetadata:\n  name: cloudmap-agent-key\n  namespace: cloudmap\nrules:\n  - apiGroups: [\"\"]\n    resources: [\"secrets\"]\n    resourceNames: [\"cloudmap-agent-key\"]\n    verbs: [\"get\", \"update\", \"patch\"]\n";

const documents = parseRbacDocuments(K8S_RBAC_YAML);

/**
 * The shipped RBAC YAML text.
 *
 * @returns the contents of `k8s.yaml`, newline-terminated.
 */
export const k8sRbacYaml = (): string => K8S_RBAC_YAML;

/**
 * The shipped RBAC documents, parsed.
 *
 * @returns the `ClusterRole` then the namespaced `Role`, in file order.
 */
export const k8sRbacDocuments = (): readonly RbacDocument[] => documents;

/** Returns the single document of `kind`, or raises when the shipped YAML lost it. */
const documentOfKind = (kind: RbacDocument['kind']): RbacDocument => {
  const found = documents.find((document) => document.kind === kind);
  if (found === undefined) {
    throw new CloudmapError(POLICY_INVALID, `${POLICY_INVALID}: no ${kind} in the shipped RBAC`);
  }
  return found;
};

/**
 * The read-only inventory ClusterRole.
 *
 * @returns the `ClusterRole` document.
 * @throws CloudmapError `E_POLICY_INVALID` when the shipped YAML has no ClusterRole.
 */
export const k8sClusterRole = (): RbacDocument => documentOfKind('ClusterRole');

/**
 * The namespaced Role pinned to the agent's key Secret.
 *
 * @returns the `Role` document.
 * @throws CloudmapError `E_POLICY_INVALID` when the shipped YAML has no Role.
 */
export const k8sKeySecretRole = (): RbacDocument => documentOfKind('Role');
