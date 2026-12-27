# @mihari/cloudmap-cli

## 0.1.1

### Patch Changes

- The agent image ships `undici`, `ws`, `ip-address` and `source-map-js` at versions without a known advisory.
- `cloudmap --version` prints the version of the package.
- `cloudmap validate` and `cloudmap blueprint validate` say "at least 1000" when validation stopped at its first 1,000 issues.
- Updated dependencies
  - @mihari/cloudmap@0.1.1
  - @mihari/cloudmap-aws@0.1.1
  - @mihari/cloudmap-azure@0.1.1
  - @mihari/cloudmap-gcp@0.1.1
  - @mihari/cloudmap-k8s@0.1.1

## 0.1.0

First public release.

The `cloudmap` command line and the agent runtime: import, validate, diff, layout,
render and serve on local files, discovery through the optional provider packages,
and the signed push of snapshots.
