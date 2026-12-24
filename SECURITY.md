# Security policy

## Reporting a vulnerability

Please report vulnerabilities **privately** to **security@mihari.io**. Do not
open a public issue.

You will receive an acknowledgement within 5 business days. We follow a
**90-day coordinated disclosure** window: a fix or mitigation is published, and
the report may be disclosed, at the latest 90 days after acknowledgement (earlier
when a fix ships sooner, later only by mutual agreement).

A useful report contains:

- the affected package and version (`@mihari/cloudmap`, `-k8s`, `-aws`, `-azure`, `-gcp`, `-cli`),
- the Node.js version and platform,
- a minimal reproduction (redacted — no real account ids, secrets or hostnames),
- the impact you believe it has (for example: signature bypass, sensitive data
  surviving the scrubber, arbitrary file read through an importer).

## Supported versions

Only the **latest minor** release line receives security fixes. All packages
share one version number and release together.

## Agent hardening summary

The agent (`cloudmap push` / the discovery runtime) is designed so that a
compromised server cannot reach the customer's cloud:

- read-only cloud permissions, published as least-privilege policies;
- outbound-only: the agent never listens and never accepts commands that change
  what it reads;
- every snapshot is signed with an Ed25519 key that never leaves the agent;
  the server verifies before inflating a body;
- sensitive attributes are scrubbed inside the importer before anything is
  persisted or sent;
- no shell-out to network tools; optional binaries are pinned by hash.

Details are in `docs/egress.md` and `docs/protocol/snapshot-v1.md` as they land.
