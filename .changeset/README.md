# Changesets

Every change to a published package comes with a changeset:

```sh
pnpm changeset
```

The six packages are a **fixed** group: they always release together with the
same version number. A bump therefore does not imply a change in every package.

Pre-1.0 rule (npm caret semantics): `minor` may contain breaking changes or
features, `patch` contains fixes only. Breaking changes are always listed under a
`### Breaking` heading in the changeset text.

## Releasing

This repository is written by a mirror: a commit made on GitHub alone is replaced
at the next synchronisation. A version is therefore set where the sources are kept:

1. `pnpm version-packages` turns the pending changesets into a version number and
   changelog entries; the versions `deploy/aws-lambda` and `deploy/aws-ecs` pin
   are then set to it by hand, and `scripts/checks.test.ts` fails until they are;
2. that change is merged, then mirrored here;
3. `.github/workflows/release.yml` runs the whole CI, then publishes the packages
   and the agent image of every version their registries do not hold yet. While a
   changeset is pending it publishes neither and says so.
