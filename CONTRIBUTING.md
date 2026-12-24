# Contributing

Thanks for helping. This is a single-maintainer project; reviews are best effort
and may take a few days.

## Developer Certificate of Origin (DCO)

There is no CLA. Every commit must be signed off, certifying the
[Developer Certificate of Origin](https://developercertificate.org/): add the
`-s` flag when committing so that a `Signed-off-by: Your Name <you@example.com>`
trailer is appended. The trailer is checked by the DCO GitHub app on every pull
request. Use your real name and a reachable e-mail address.

## Setup

Requirements: Node.js `>=22.13` and pnpm (the version is pinned in the root
`package.json` `packageManager` field; `corepack use` or a pnpm installed by any
other means works as long as the version matches).

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm typecheck
pnpm lint          # SPDX headers + forbidden text
pnpm test          # every package, then the repository scripts
pnpm run licenses      # licence gate (needs Node 24, like the CI job)
```

The workspace is TypeScript strict, ESM (`"type": "module"`), NodeNext module
resolution — relative imports carry the `.js` extension. Every source and test
file starts with `// SPDX-License-Identifier: MIT`; a file adapted from an Apache-2.0
work keeps that identifier instead (`scripts/lib/license-policy.mjs`).

## Tests first

Tests are written before the implementation (vitest, RED → GREEN → refactor).
Coverage on `packages/cloudmap` must stay at or above 80 %. Property-based tests
use `fast-check`; CLI tests spawn the real binary.

## Fixtures

Fixtures under `fixtures/` are real-world shaped and fully redacted:

- **No real account ids, ARNs, subscription ids, project ids, hostnames, IP
  addresses, secrets, tokens or customer names.** Use obviously synthetic
  values (`123456789012`, `example.internal`).
- Record them from tooling output (`terraform show -json`, SDK mock recordings),
  then scrub by hand and re-check with `pnpm lint`.
- Keep them small: one fixture per behaviour, not one giant state.

## Goldens

Golden outputs (SVG, JSON, draw.io) are compared byte for byte, and every render
is executed twice in CI to prove determinism. When a change legitimately alters
the output:

1. run `pnpm golden:update` (available once the render pipeline lands),
2. review the diff of every golden in the pull request — a golden change is a
   reviewed decision, never a side effect.

## Changesets

Every pull request that touches a published package needs a changeset:

```sh
pnpm changeset
```

The six packages release together with the same version. Pre-1.0, `minor` may
contain breaking changes or features and `patch` contains fixes only; list
breaking changes under a `### Breaking` heading in the changeset text.
[`.changeset/README.md`](./.changeset/README.md) says how a version is cut.

## Release artefacts

Publishing to npm is `.github/workflows/release.yml`, with provenance. The same
workflow also packs the **Lambda agent zip** — the artefact the CloudFormation
quick-create path would deploy — checksums it, signs it keyless with cosign over
the GitHub OIDC token, attaches it to the release and prints its sha256 in the
notes. Rebuild one locally with:

```sh
node deploy/aws-lambda/pack-artefact.mjs --version <v> --out dist-artefacts
```

It is published to **no S3 bucket**: that needs a Mihari-owned AWS account, which
does not exist. The job that would do it is present, skipped, and explains
itself. The bucket requirements and the reason they are strict — CloudFormation
verifies neither signatures nor checksums when it fetches the code object — are
in `deploy/aws-cloudformation/PUBLISHING.md`.

## Licences and third-party code

- New dependencies must be on the allowlist enforced by `pnpm run licenses`; the
  only copyleft exceptions are `elkjs` (EPL-2.0) and `@resvg/resvg-js`
  (MPL-2.0), unmodified and pinned.
- A file adapted from an Apache-2.0 work is declared in `DERIVED_SOURCES`
  (`scripts/lib/license-policy.mjs`) and credited in `NOTICE`; `pnpm lint` then
  says which header it needs. MIT/ISC works are listed in
  `THIRD_PARTY_LICENSES.md` only.
- Never copy vendor artwork (AWS, Azure, GCP icons) into the repository.

## Pull requests

Use the pull request template. Keep changes focused; split unrelated work.
Public APIs get JSDoc; files stay under 400 lines and functions under 50.
