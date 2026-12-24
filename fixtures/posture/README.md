# Posture fixtures

Recorded-shaped inputs of `cloudmap posture`. **Nothing here was produced by running a
scanner on this machine, and the suite never runs one**: Prowler and Kubescape run in the
customer's estate under the customer's identity, never in this repository and never in the
Mihari worker.

| File | Reader | Shape |
| --- | --- | --- |
| `prowler-aws.ocsf.json` | `mapOcsfToFindings` | OCSF 1.3 Detection Finding (`class_uid` 2004), the `json-ocsf` output format of Prowler 5. Six events over the resources of `fixtures/snapshots/aws-small.json`, plus one bucket that estate does not hold: four `FAIL`, one `PASS`, one `MANUAL`. |
| `kubescape-k8s.report.json` | `kubescapeToOcsf` then `mapOcsfToFindings` | Kubescape's own v2 report. It is NOT OCSF — Kubescape emits its control/resource report and the adapter shapes it into the same detection findings, so one mapper serves both sources. Resources match `fixtures/snapshots/k8s-cluster.json`. |

The goldens beside the mapper tests are refreshed with `UPDATE_GOLDEN=1`.
