# Mihari Cloudmap

> Mihari Cloudmap — not affiliated with AWS Cloud Map.

A vendor-neutral, MIT-licensed engine that turns cloud inventory — Terraform
state and plans, CloudFormation, CDK, Pulumi, or a live Kubernetes cluster, AWS,
Azure or Google Cloud account — into a typed topology graph and renders it as a
stable, deterministic diagram (SVG, PNG, JSON, draw.io, D2 and Mermaid). It runs
with zero credentials on day one and defines the signed wire contract
(`cloudmap.snapshot/v1`) that any server can accept.

```sh
npx @mihari/cloudmap-cli --help
```

> **Warning — do not run `npx cloudmap`.** The bare `cloudmap` name on npm is an
> unrelated package. Only `npx @mihari/cloudmap-cli …` is documented and
> supported by this project.

## Packages

| Package | Purpose | Format |
|---|---|---|
| `@mihari/cloudmap` | model, IaC importers (`./iac`), layout (`./layout`), rendering (`./render`), viewer (`./view`), wire protocol (`./protocol`), icons (`./icons`) | dual CJS/ESM; `./view` ESM-only |
| `@mihari/cloudmap-k8s` | Kubernetes discovery provider | ESM-only |
| `@mihari/cloudmap-aws` | AWS discovery provider | ESM-only |
| `@mihari/cloudmap-azure` | Azure discovery provider (Azure Resource Graph) | ESM-only |
| `@mihari/cloudmap-gcp` | Google Cloud discovery provider (Cloud Asset Inventory) | ESM-only |
| `@mihari/cloudmap-cli` | `cloudmap` command line and agent runtime | ESM, bin `cloudmap` |

All packages require Node `>=22.13` (WebCrypto Ed25519 is stable from that
release). They are a **fixed release group**: every package carries the same
version number and a bump does not imply a change in every package. Pre-1.0,
a `minor` may contain breaking changes or features and a `patch` contains fixes
only; breaking changes are always listed under a `### Breaking` heading in the
changelog.

## What is supported

- The engine: the resource / relationship / snapshot model, deterministic ids,
  containment, diffs between snapshots, entity linking, scrubbing of sensitive
  attributes, the filter grammar.
- Importers: Terraform and OpenTofu state and plan JSON, CloudFormation and SAM
  templates, CDK assemblies, Pulumi exports.
- Layout and rendering: layered layout with stable positions across scans; SVG,
  JSON, draw.io, D2 and Mermaid output, PNG through an optional dependency; a
  framework-agnostic pan/zoom viewer.
- Drawn data: `cloudmap.blueprint/v1` designs and annotations beside an observed
  map, kept apart from what was observed.
- The CLI and its agent: every command is listed by `--help` and documented in
  [`packages/cli`](./packages/cli).
- Providers: read-only Kubernetes, AWS, Azure and Google Cloud discovery, with
  least-privilege policies published from the core package.

## What is not

- No service-level agreement: this is a single-maintainer open-source project.
- No graphical editor: designs and annotations are documents the API and the CLI
  write, and an observed map is always regenerated from inventory.
- No Terraform (HCL) export, and no HCL parser of our own — the engine reads
  machine-readable JSON only. Raw `.tf` files can be read through an optional,
  out-of-process `hcl2json` (never downloaded by us), and they produce a
  **blueprint**, never a snapshot: source code resolves nothing, so it cannot
  say what exists.
- No vendor artwork in the tarballs: provider icon packs are fetched separately
  and only after accepting their terms.

## Maintainer

Single maintainer, funded by [Mihari](https://mihari.io). Mihari is one consumer
of these packages, not their owner: nothing in the engine depends on Mihari.
Reviews are best effort; see [CONTRIBUTING.md](./CONTRIBUTING.md) for how to
send changes and [SECURITY.md](./SECURITY.md) for reporting vulnerabilities.

## Development

```sh
pnpm install --frozen-lockfile
pnpm build && pnpm typecheck && pnpm lint && pnpm test
pnpm run licenses        # production-tree licence gate + exception check (Node 24)
pnpm pack-smoke      # pack every package and load it from a scratch project
```

### The playground

[`playground/`](./playground) is the static "drop a file, get a diagram" page, and the
only place the engine is executed in a real browser. Its Playwright suite is what proves
the Web Worker wiring, the bundler-less `createInlineWebRunner` and the claim that a
dropped file never leaves the tab — nothing else in CI opens a browser.

```sh
pnpm -r build
pnpm run playground:build      # playground/dist, what CI publishes to Pages
pnpm exec playwright install chromium
pnpm run playground:test
```

## Licence

MIT — see [LICENSE](./LICENSE). The few files adapted from Apache-2.0 works stay under
that licence and say so on their first line; [NOTICE](./NOTICE) attributes them.
Permissive and copyleft third-party notices (including
the two unmodified copyleft dependencies `elkjs` and `@resvg/resvg-js`) are in
[THIRD_PARTY_LICENSES.md](./THIRD_PARTY_LICENSES.md).
