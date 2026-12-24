# @mihari/cloudmap-k8s

Kubernetes discovery provider for [`@mihari/cloudmap`](https://github.com/mihari-inc/cloudmap).

Turns a live cluster into a `cloudmap.snapshot/v1` snapshot: informers over
seventeen kinds, pruning inside the informer callback, the engine's model,
registry, scrubbing and containment pass — nothing reimplemented here.

- **Identity is the `kube-system` namespace UID**, never a cluster name: a
  rename does not create a second estate.
- **Containment**: cluster → namespace → workload → ReplicaSet / Job → pod →
  container. A pod resolves to its Deployment, not to a bare ReplicaSet.
- **The cloud join**: `node.spec.providerID` is parsed (AWS, GCP, Azure forms)
  into `akas`, which is what later ties a cluster to a cloud account.
- **Never reads a Secret or a ConfigMap.** No RBAC verb on them, no informer,
  no code path. `managedFields` is always dropped, and annotations survive only
  under the engine's prefix allowlist.
- ESM-only, Node `>=22.13`. The Kubernetes client is confined to the adapter
  that implements the `KubeSource` port, so the NestJS worker never imports it.

```ts
import { createCollector, createKubeSource } from '@mihari/cloudmap-k8s';

const source = createKubeSource();      // service account in a pod, kubeconfig outside
const collector = createCollector({ source, name: 'shop-eu' });
await collector.start();                // one informer per watched resource
const snapshot = await collector.snapshot();  // full snapshot at boot / reconnect
```

`createKubeSource` is the adapter over `@kubernetes/client-node`: one
list-then-watch loop per kind, pruning in the callback, a resync when a
`resourceVersion` expires and a jittered reconnect when a watch closes. A
refused kind is reported once, as a `Coverage` row, never as a crash. It is
loaded through a dynamic import, so a process that only normalises a snapshot
never loads the client library at all.

`source` is a `KubeSource`: `watch(resource, onEvent, onError)`, resolving once
the initial list is delivered. Pass your own — a recorded cluster, a fake — and
everything above the port runs unchanged. Everything above it is tested against
hand-written API objects: this package never contacts a cluster in its tests.

Print the least-privilege RBAC with `cloudmap policy k8s`, or read it here:

```ts
import { clusterRole, policy, uncoveredResources } from '@mihari/cloudmap-k8s';

policy()[0].text;        // the shipped cloudmap-k8s-rbac.yaml
uncoveredResources();    // [] — every watched resource has a get/list/watch rule
```

Licence: MIT. `relations.ts`, whose rules come from Headlamp and KubeDiagrams, stays
under Apache-2.0 — see `NOTICE` and `THIRD_PARTY_LICENSES.md`.
