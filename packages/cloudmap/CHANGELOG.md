# @mihari/cloudmap

## 0.1.1

### Patch Changes

- A snapshot, an envelope or a blueprint full of invalid values no longer exhausts the memory of the process that validates it (GHSA-mrhx-c7xc-m3w5). Validation stops at the first 1,000 issues (`MAX_LISTED_ISSUES`). `zod` moves to 4.6.7.
- A CDK app synthesized with cloud assembly schema 55 or 56 can be imported. `@aws-cdk/cloud-assembly-schema` moves to 56.0.0, which no longer bundles a `semver` affected by GHSA-rfgr-cjwv-66j6.

## 0.1.0

First public release.

The engine: the `cloudmap.snapshot/v1` model and its JSON Schema, importers for
Terraform, OpenTofu, CloudFormation, CDK and Pulumi, layout, the SVG, PNG, JSON,
draw.io, D2 and Mermaid writers, a framework-agnostic viewer, authored blueprints,
telemetry linking, the signed push protocol, the least-privilege policies and the
Tier-1 icons.
