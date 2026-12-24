# Documentation index

User-facing documentation of the `mihari-inc/cloudmap` workspace. Pages are
added as the corresponding engine parts land; a missing page means the feature
is not released yet.

| Page | Contents | Status |
|---|---|---|
| [protocol/snapshot-v1.md](./protocol/snapshot-v1.md) | The normative `cloudmap.snapshot/v1` wire contract: envelope, the signed `X-Cloudmap-*` headers, control messages, chunking, Ed25519 signature, sequence numbers, config response, error codes | available |
| [model.md](./model.md) | Resource, Relationship, Snapshot and View fields; ids, urn, akas; kinds and categories; type registry; scene graph | available |
| [filter-grammar.md](./filter-grammar.md) | The filter expression grammar (`type=ec2 AND (env=prod OR env=staging)`, `NOT`, `tag:k=v`) and its evaluation semantics | available |
| [egress.md](./egress.md) | What the agent sends, where, and what it never reads; network and permission model | available |
| [perf.md](./perf.md) | Measured budgets: layout time per fixture size, the engine defaults it decided, and the gzip bundle sizes the `size-limit` gate enforces | available |

Package documentation lives with each package:

| Package | Page | Contents |
|---|---|---|
| `@mihari/cloudmap` | [packages/cloudmap/README.md](../packages/cloudmap/README.md) | Philosophy, the API of every subpath, module formats and worker wiring, runtime-dependency licences |
| `@mihari/cloudmap-cli` | [packages/cli/README.md](../packages/cli/README.md) | The ten commands, their flags, exit codes, named contexts and the no-secrets-in-argv rule |

Not written yet: a page for the IaC importers (accepted inputs, the `nativeId`
mapping table, the scrub contract, the plan overlay) and one for extending the
type registry — both tracked with their phases.

Repository-level documents: [README](../README.md), [CONTRIBUTING](../CONTRIBUTING.md),
[SECURITY](../SECURITY.md), [CODE_OF_CONDUCT](../CODE_OF_CONDUCT.md),
[NOTICE](../NOTICE), [THIRD_PARTY_LICENSES](../THIRD_PARTY_LICENSES.md).
