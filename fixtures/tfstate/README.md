# Terraform fixtures

Every file here is **synthetic**. Nothing was captured from a real account: the
account id is always `000000000000`, ARNs, subnet/instance/security-group ids,
DNS names and IP ranges are made up, and the estate is one small AWS
deployment invented for these tests (a VPC with two private subnets, two
security groups, an ALB with a listener and a target group, two EC2 instances,
an EKS cluster and, inside `module.data`, an RDS instance).

The documents are format-faithful: they carry the fields
`terraform show -json` and `terraform.tfstate` actually emit — `index_key`,
`sensitive_attributes`, `sensitive_values`, `child_modules`, `after_unknown`,
`prior_state`, `configuration.root_module.module_calls` — so the importers are
exercised against the real shapes rather than a simplified one.

| File | What it is |
|---|---|
| `aws-estate.tfstate.json` | raw state, `version: 4` |
| `aws-estate.show-state.json` | the same estate as `terraform show -json` (`format_version: 1.0`) |
| `aws-estate.show-plan.json` | a plan over the same estate (`format_version: 1.2`): one update, one replace, one create, one delete |
| `azure-estate.tfstate.json` | an `azurerm_*` estate, v4: resource group, vnet, subnet, NSG, public IP, NIC, VM, storage account, flexible server, AKS |
| `vpc-2az-6subnets.json` | one VPC, two availability zones, three subnets each and no edge at all — the layout fixture the zone bands are asserted on |
| `unsupported-v3.tfstate.json` | a `version: 3` state, for the rejection path |
| `unsupported-v5.tfstate.json` | a `version: 5` state, for the rejection path |
| `planted-secrets.tfstate.json` | v4 state with deliberately planted secrets |
| `planted-secrets.show-state.json` | the same secrets behind `sensitive_values` |
| `*.golden.json` | the expected import output, regenerated with `UPDATE_GOLDEN=1` |

## Planted secrets

`planted-secrets.*` and the `user_data_base64` of the estate instances carry
markers that the scrub must remove. They are fake credentials — the AWS key is
the one AWS itself uses in its public documentation — and every marker contains
the literal `cm-planted` or is a well-known example value, so a grep can prove
none of them reaches an imported snapshot:

- `AKIAIOSFODNN7EXAMPLE` (AWS documentation example key)
- a `-----BEGIN RSA PRIVATE KEY-----` block
- a base64 `user_data` blob
- `password`, `connection_string` and `master_user_secret[].secret_string`
  values, reachable both through `sensitive_attributes` and `sensitive_values`
- a secret-shaped tag value
- `address`, `endpoint` and `status` values on `aws_db_instance.leaky_endpoint`
  that carry **no** sensitive marker at all: they reach the typed `network` and
  `stateRaw` fields, not only `raw`, so they prove those fields go through the
  secret patterns too

`src/iac/scrub.test.ts` asserts that none of these strings appears anywhere in
the serialised import result.

## Regenerating the goldens

```sh
UPDATE_GOLDEN=1 pnpm --filter @mihari/cloudmap exec vitest run src/iac
```

The goldens are compared after being written, so an update run that produces
something invalid still fails. Never regenerate them to make a failing test
pass without reading the diff first.
