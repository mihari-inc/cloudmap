<!-- SPDX-License-Identifier: MIT -->

# `@mihari/cloudmap-azure`

The Azure discovery provider for [`@mihari/cloudmap`](../cloudmap). It reads an
Azure estate through **Azure Resource Graph** and returns a
`cloudmap.snapshot/v1` snapshot: resources, the containment tree, and the edges
between them.

```ts
import { DefaultAzureCredential } from '@azure/identity';
import { createArgTransport, discover } from '@mihari/cloudmap-azure';

const transport = createArgTransport(new DefaultAzureCredential());
const snapshot = await discover(transport, ['0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d']);
```

It reads the **control plane only**. No blob contents, no database rows, no
queue messages, no Key Vault secret values — the role it asks for cannot reach
any of them (see *The grant*, below).

---

## The one thing to know: ARG throttles by quota, not by status code

Azure Resource Graph budgets queries per user per window and reports the state
of that budget on **every** response:

```
x-ms-user-quota-remaining: 12
x-ms-user-quota-resets-after: 00:00:05
```

When the budget runs out, ARG does not reliably answer `429`. It answers `200`
with a short — sometimes empty — page and **no `$skipToken`**. A client that
only reacts to `429` therefore reads that page as "the estate ends here", stops
paging, and pushes a topology silently missing whatever came next. Nothing
errors. The map is just wrong, and it looks complete.

So this package never decides on the status code alone:

- every response's quota headers are read (`quota.ts`);
- the paging loop compares the rows it has against the `totalRecords` ARG
  itself reported, and treats a short page with a spent budget as a **retry**,
  not an end;
- pacing starts *before* the budget is gone, so a long run glides into the
  window rather than hitting it head-on;
- if the rows still do not add up once the retries are spent, the pass fails
  with `E_ARG_TRUNCATED`. A discovery that fails loudly is recoverable. A
  topology quietly missing half a tenant is not.

That is also why there is **no Azure SDK underneath this package**: it speaks
the ARG REST contract directly, because every layer between the client and the
socket is a layer that can drop those headers. Authentication is a port —
`@azure/identity`'s `TokenCredential` satisfies `AzureCredential` structurally,
so managed identity, workload identity and service principals all work
unchanged.

## Limits, and what they are

| Limit | Value | Why |
| --- | --- | --- |
| Page size | `top: 1000` | The ARG maximum; paging continues on `$skipToken`. |
| Subscriptions per query | 300 | A larger tenant is split into whole batches, each paged in turn. |
| Throttle retries | 6 per page | Then `E_ARG_TRUNCATED`, never a short answer. |

The subscription list is always an **input**. This package never omits it to
mean "the whole tenant": the blast radius of a discovery pass is decided by
whoever deployed the job, not by whatever the credential can see this week.

## Containment comes from the ARM id

An ARM id is not an opaque string — it is the path of the resource down the
management hierarchy:

```
/subscriptions/<sub>/resourceGroups/<rg>/providers/<ns>/<type>/<name>
                                                         └ child ┘
```

Every `<type>/<name>` pair after `providers/` is one level, so dropping the last
pair yields the parent's id verbatim. A subnet's parent is its virtual network;
a virtual machine's is its resource group. No second API call, no heuristic —
and because the tree is exact, **Group By resource group** works on the result
even for resources nested several levels deep.

Edges are a different matter: they are read from resource properties, through
the rule table in `relations.ts`. A reference to a resource outside the scope
that was read is dropped rather than emitted as a dangling edge.

## The grant

```sh
cloudmap policy azure
```

prints the Azure **built-in Reader role**. There is no custom role: Reader is
the narrowest built-in grant that covers an ARG read of the control plane, it is
maintained and audited by Microsoft, and a custom role would be one more
document for a customer to review for no reduction in privilege that matters.

Reader grants a single wildcard read action and an **empty `dataActions`**, and
that emptiness is the load-bearing part. The engine owns the role text
(`@mihari/cloudmap/policy`), so `cloudmap policy azure` works with this package
not installed; `policy()` here re-exports that entry rather than restating it,
and `uncoveredActions()` asserts the role still covers every query this package
runs.

What limits the blast radius is the **scope of the assignment**, not the role:
assign it at a management group to map a tenant, at a subscription to map one,
at a resource group to map only that.

## Deploying it

[`deploy/azure-container-apps-job`](../../deploy/azure-container-apps-job)
is the customer-side scheduled job. The ingest token is never a deployment
input — see that module's README for why, and for what it takes instead.

## Tests

Every test runs against recorded ARG fixtures. There is no code path in this
package's test suite that can reach Azure.

```sh
pnpm --filter @mihari/cloudmap-azure test
```

## Licence

MIT.
