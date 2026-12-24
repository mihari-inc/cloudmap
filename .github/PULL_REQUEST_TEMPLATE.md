## Summary

<!-- What changes and why. Link the issue when there is one. -->

## Checklist

- [ ] Commits are signed off (`git commit -s`, DCO) — no CLA.
- [ ] A changeset is included (`pnpm changeset`) or the change touches no published package.
- [ ] Breaking changes are listed under a `### Breaking` heading in the changeset.
- [ ] New source files start with `// SPDX-License-Identifier: MIT`.
- [ ] Fixtures contain no real account ids, secrets, hostnames or customer names.
- [ ] Goldens were updated through `pnpm golden:update` and the diff was reviewed.
- [ ] No new dependency outside the licence allowlist; `NOTICE` / `THIRD_PARTY_LICENSES.md` updated when a ported or bundled work changes.
- [ ] `pnpm build && pnpm typecheck && pnpm lint && pnpm test` pass locally.
