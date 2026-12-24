# Layout fixtures

Snapshots (`cloudmap.snapshot/v1`) that exist to pin the **shape** of a layout,
not its content. Every file here is **synthetic**: the account id is
`000000000000` or `123456789012`, and no id, ARN, hostname or IP was captured
from a real account.

| File | What it is |
|---|---|
| `vpc-2az-cross-az-cycle.json` | one VPC, two availability zones and a cross-AZ cycle — the fixture the zone bands and the reciprocal-edge collapsing are asserted on (`pipeline.test.ts`) |
| `seeded-demo-estate.json` | **the seeded demo estate** — see below (`aspect-budget.test.ts`) |

## `seeded-demo-estate.json`

The estate the Mihari platform seeds into every demo workspace, and therefore
the estate whose live map showed the defect this fixture measures: 114
resources, 74 relationships, one account, two regions, two VPCs, three
availability zones, eight subnets, an ALB in front of six auto-scaling
services, an EKS cluster, a multi-AZ RDS pair, ElastiCache, SQS, Lambda, S3,
CloudFront and Route 53, plus a disaster-recovery module in `us-east-1`.

It was produced from the app's own committed declaration, through the engine's
own importer, so it is what the running app lays out and not a re-invention of
it:

```
applyDemoEstateDrift(apps/platform/src/modules/seed/fixtures/cloudmap-demo.tfstate.json)
  |> importTfShowState(_, { takenAt: '2026-09-01T08:00:00.000Z' })
  |> .snapshot
```

`applyDemoEstateDrift` (in `apps/platform/src/modules/cloudmap/fixtures/
cloudmap-demo-estate.fixture.ts`) is the last step of the seeded 30-day
history: it resizes one instance and opens one security-group port, so this is
the *current live* estate rather than the declaration.

The app draws it under its default `infrastructure` preset —
`groupBy: ['account', 'region', 'vpc', 'subnet']`, with the
`INFRASTRUCTURE_PRESET_EXCLUDED_KINDS` hidden — in a 976 x 567 viewport. That
is the view and the viewport `aspect-budget.test.ts` measures.
