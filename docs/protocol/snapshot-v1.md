# `cloudmap.snapshot/v1` — wire contract

**Status: normative, frozen.** This page is the single normative definition of the
`cloudmap.snapshot/v1` push protocol: how an *agent* that discovered a cloud or
Kubernetes estate ships a signed snapshot to a *server*, and what the server answers.
It is written for a third-party server (or agent) implementer. The reference
implementation is the `@mihari/cloudmap/protocol` subpath of this repository; its
tests load [`fixtures/protocol/vectors.json`](../../fixtures/protocol/vectors.json)
and the JSON Schemas
[`schema/cloudmap.snapshot.v1.json`](../../packages/cloudmap/schema/cloudmap.snapshot.v1.json)
and [`schema/cloudmap.protocol.v1.json`](../../packages/cloudmap/schema/cloudmap.protocol.v1.json),
which any other implementation can reuse unchanged.

The key words MUST, MUST NOT, SHOULD and MAY are to be read as in RFC 2119.
Field shapes are given as TypeScript; the JSON Schemas are generated from the same
source and win in case of doubt.

Contents: [1 Design](#1-design) · [2 Terminology](#2-terminology) ·
[3 Transport and routes](#3-transport-and-routes) · [4 Headers](#4-headers) ·
[5 Message kinds](#5-message-kinds) · [6 Envelope](#6-envelope-body-of-snapshot--delta--declared) ·
[7 Control messages](#7-control-messages) · [8 Chunking](#8-chunking) ·
[9 Signature](#9-signature) · [10 Agent identity](#10-agent-identity-and-key-fingerprint) ·
[11 Sequence numbers](#11-sequence-numbers) · [12 Lifecycle](#12-enrolment-and-key-lifecycle) ·
[13 Config response](#13-config-response) · [14 Errors](#14-error-codes) ·
[15 Test vectors](#15-test-vectors-and-json-schemas) · [16 Versioning](#16-versioning-and-compatibility) ·
[17 Security](#17-security-considerations) · [Appendix](#appendix-a--worked-example)

---

## 1. Design

- **Discovery runs where the credentials are.** The server never holds cloud
  credentials and never calls a cloud API. The agent reads its own estate and *pushes*.
- **Headers are authoritative and authenticated first.** Everything a server needs
  to route, rate-limit, deduplicate and authorise a request travels in six
  `X-Cloudmap-*` headers that are covered by an Ed25519 signature together with the
  body bytes *exactly as received*. A server verifies before it inflates or parses
  anything; a compressed body stays an opaque blob until the signature holds.
- **Two-factor writes.** Every write requires a bearer token *and* a valid signature.
  A leaked token alone cannot forge topology, declared state or liveness.
- **Trust on first use, confirmed by a human.** The agent's public key travels in a
  signed header; the server pins it on the agent's first `hello`, creates the scope
  as `pending`, and accepts no snapshot until an operator has compared the key
  fingerprint with what the agent printed.
- **Back-pressure is a response, not a channel.** Every accepted message returns a
  `config` block; it is the only way a server steers an agent.

## 2. Terminology

| Term | Meaning |
|---|---|
| **agent** | The pushing side (a sidecar, a CLI, a CI job). Holds an Ed25519 key pair. |
| **server** | The receiving side. Implements the routes of §3. |
| **`sourceId`** | Opaque, server-chosen identifier of the *channel* between one bearer token and the server. Returned by `GET config` and `hello`, cached by the agent, bound into every signature (§9). Some clients call it `channelId`; it is the same value. |
| **scope** | One discovered estate: an account, subscription, project, cluster or IaC state lineage. Identified by `externalId` (account id, cluster uid, `tf:<lineage>` …). |
| **`agentId`** | The agent's identity, **equal to the fingerprint of its public key** (§10). |
| **pair** | `(sourceId, agentId)`. A pair is *unknown* until its first `hello`, then *pending* until approved, then *known*. |
| **pinned key** | The public key the server stored for a pair on `hello` (or after `rotate-key`). |
| **seq** | Sequence number, positive, strictly increasing per pair (§11). |
| **chunk** | One HTTP request of a possibly multi-request message (§8). |
| **snapshot** | A complete picture of a scope at one instant — the `cloudmap.snapshot/v1` document defined in [`docs/model.md`](../model.md). |

## 3. Transport and routes

All routes are relative to a base URL the agent is configured with. Requests carry
`Authorization: Bearer <token>`; the token format is opaque to this protocol.

| Route | Body | Signed | Response |
|---|---|---|---|
| `POST hello` | `Hello` (§7), plain JSON ≤ 4 KB | yes | unknown pair → `202 ConfigResponse` with `accepted: false`, `config.scopeStatus: "pending"`; known pair → `200 ConfigResponse` |
| `POST snapshots` | `Envelope` chunk (§6, §8), gzip | yes | `202 ConfigResponse`; unknown pair → `403 HELLO_REQUIRED` with the body never read |
| `POST imports` | `Envelope` chunk with `kind: "declared"` and `ref` | yes | as `snapshots` |
| `POST heartbeat` | `Heartbeat` (§7), plain JSON ≤ 4 KB | yes | `202 ConfigResponse`; known pairs only |
| `POST rotate-key` | `RotateKey` (§7), plain JSON ≤ 4 KB, **two signatures** | yes | `200 ConfigResponse`; the old key is refused from the next request on |
| `GET config?scope=<externalId>` | — | no (token only) | `200 ConfigResponse` |

Content types:

- **Snapshot routes** (`snapshots`, `imports`): `Content-Type: application/octet-stream`,
  `Content-Encoding: gzip`. The compressed body MUST be ≤ 10 MB (transport cap);
  the inflated canonical JSON MUST be ≤ 8 MB and carry ≤ 20 000 resources (§8).
- **Control routes** (`hello`, `heartbeat`, `rotate-key`): `Content-Type: application/json`,
  no `Content-Encoding` (or `identity`), body ≤ 4096 bytes. A compressed control
  message is `415 CONTROL_MESSAGE_MUST_BE_PLAIN`; a larger one is `413`.

Every write route requires **both** the token and the signature. There is no
token-only write path. `GET config` is the one token-only read.

Servers MAY add routes (enrolment codes, approval, administrative re-pinning); they
are outside this contract.

## 4. Headers

Six headers are **signed** (their values are part of the preimage, §9):

| Header | Value | Notes |
|---|---|---|
| `X-Cloudmap-Agent` | `agentId` | MUST equal `fingerprint(X-Cloudmap-Public-Key)` (§10) |
| `X-Cloudmap-Scope` | `externalId` of the scope | |
| `X-Cloudmap-Seq` | decimal integer ≥ 1, no sign, no leading zero | §11 |
| `X-Cloudmap-Chunk` | `<index>/<total>`, 0-based, `0 ≤ index < total` | `0/1` on control messages |
| `X-Cloudmap-Kind` | one of the six message kinds (§5) | |
| `X-Cloudmap-Public-Key` | base64 (RFC 4648 §4, padded) of the 32 raw Ed25519 public-key bytes | required on **every** signed request |

Plus:

| Header | When | Value |
|---|---|---|
| `X-Cloudmap-Signature` | every signed request | `ed25519:<base64 of the 64 signature bytes>` |
| `X-Cloudmap-Public-Key-New` | `rotate-key` only | base64 raw new public key; **part of the preimage** when present |
| `X-Cloudmap-Signature-New` | `rotate-key` only | signature of the same preimage with the new key |

Header names are case-insensitive as in HTTP. A missing or malformed signed header,
or a missing `X-Cloudmap-Signature`, is `400 BAD_HEADERS`. The body carries **no**
duplicate `chunk` object; the headers are the only source of the chunk position.

## 5. Message kinds

```ts
type MessageKind  = 'hello' | 'snapshot' | 'delta' | 'declared' | 'heartbeat' | 'rotate-key'; // X-Cloudmap-Kind
type EnvelopeKind = 'snapshot' | 'delta' | 'declared';   // carried by a gzip Envelope body (EnvelopeKind ⊂ MessageKind)
type ControlKind  = 'hello' | 'heartbeat' | 'rotate-key'; // carried by a plain ≤ 4 KB body
```

| Kind | Body | Meaning |
|---|---|---|
| `snapshot` | Envelope | Full picture of a *live* scope. Replaces the previous one. |
| `delta` | Envelope | Changes since the last accepted `snapshot`/`delta`: upserted `resources`/`relationships`, removed ids in `deleted`. |
| `declared` | Envelope with `ref` | Full picture of a *declared* scope (IaC state or plan). `ref` is the state serial + lineage, plan id or commit. |
| `hello` | Hello | Registers the pair; first message ever and after every agent restart. |
| `heartbeat` | Heartbeat | Liveness. Only a valid signature moves liveness. |
| `rotate-key` | RotateKey | Replaces the pinned key (§12). |

## 6. Envelope (body of `snapshot` / `delta` / `declared`)

```ts
interface Envelope {
  schema: 'cloudmap.snapshot/v1';
  agent: { id: string; version: string; publicKey: string; engineVersion: string };
  scope: ScopeRef;                 // { provider, externalId, name?, platform?, region? } — see docs/model.md
  seq: number;                     // === X-Cloudmap-Seq
  kind: EnvelopeKind;              // === X-Cloudmap-Kind
  observedAt: string;              // ISO-8601 with Z or offset
  ref?: string;                    // declared only
  coverage: Coverage[];            // per (provider, region, service) outcome; field `error`, never `message`
  stats: { resources: number; relationships: number; byKind: Record<string, number> };
  resources: Resource[];           // docs/model.md
  relationships: Relationship[];
  deleted: Array<{ id: string }>;  // removed since the previous message (delta); [] otherwise
}
```

Rules:

- `agent.id`, `agent.publicKey`, `scope.externalId`, `seq` and `kind` MUST equal the
  signed headers. A server checks this after inflating (in its worker, never in the
  request path) and fails the run with `ENVELOPE_HEADER_MISMATCH` (§13) otherwise.
- `agent.id` MUST be `fingerprint(agent.publicKey)`.
- The envelope is serialised as **canonical JSON** — object keys sorted recursively,
  `undefined` members dropped — encoded as UTF-8, then gzip-compressed. Canonical
  serialisation makes a re-sent chunk byte-identical (§8, idempotency).
- `snapshot` and `declared` bodies carry the whole scope (the server replaces its
  previous view); `delta` bodies carry only what changed.
- `stats` and `coverage` describe the **whole message**, not the chunk, and are
  repeated verbatim in every chunk (§8).

## 7. Control messages

Control bodies are plain JSON (canonical serialisation RECOMMENDED), at most
**4096 bytes**, never compressed. They are small on purpose: a server reads them
before it knows the pair, so it must never have to inflate anything to do so.

```ts
interface Hello {                        // X-Cloudmap-Kind: hello
  agent: { id: string; version: string; engineVersion: string };
  scope: ScopeRef;                       // what the server shows the approving operator
  statsByKind: Record<string, number>;   // resource counts by kind, for the approval screen
}
interface Heartbeat {                    // X-Cloudmap-Kind: heartbeat
  agent: { id: string; version: string };
  scope: { externalId: string };
  stats?: Record<string, number>;
}
interface RotateKey {                    // X-Cloudmap-Kind: rotate-key; new key in X-Cloudmap-Public-Key-New
  agent: { id: string };
  scope: { externalId: string };
}
```

`X-Cloudmap-Chunk` is always `0/1` on control messages. `hello` is idempotent on a
known pair (it refreshes the agent version and returns `200`). A server that names a
scope after `scope.name` SHOULD take the name of every accepted `hello`, and keep the one
it has when the field is absent or empty: the agent is where an operator renames a scope.

## 8. Chunking

A `snapshot`, `delta` or `declared` message MAY be split into `total` chunks sent as
`total` requests sharing the same `seq`, each with `X-Cloudmap-Chunk: <index>/<total>`.

- **Caps per chunk (normative):** canonical JSON ≤ **8 MB** (8 × 1024 × 1024 bytes)
  and ≤ **20 000** entries in `resources`; compressed size ≤ **10 MB**. An agent MUST
  respect them; a server MUST re-check them after inflating and fail the run
  otherwise. Control messages are never chunked nor compressed.
- **Shape of a chunk:** every chunk is a complete, schema-valid `Envelope` whose
  *head* — every field except `resources`, `relationships` and `deleted` — is
  byte-identical across the chunks of one `seq`, and whose three arrays hold a slice
  of the message. Slices are taken in order: all `resources`, then `relationships`,
  then `deleted`. Reassembly is the concatenation of the three arrays in chunk order.
  An empty message is one chunk with three empty arrays.
- **Order:** chunks MAY arrive in any order. A server stores each chunk keyed by
  `(sourceId, agentId, seq, index)` and considers the message complete when all
  `total` chunks have landed; only then does it advance `lastSeq` (§11) and start
  processing.
- **Idempotency:** a re-sent chunk with byte-identical body is a `202` no-op; the same
  position with different bytes is `409 CHUNK_MISMATCH`. `index ≥ total`, or a
  `total` different from the one already seen for that `seq`, is `400 BAD_CHUNK`.
- A single resource that does not fit under the cap alone cannot be sent; the
  reference chunker throws `E_CHUNK_ITEM_TOO_LARGE`.

## 9. Signature

**Preimage (byte-exact, normative).** With `LF` = `0x0A` and `+` = byte concatenation:

```
canonical(headers) = Agent + LF + Scope + LF + Seq + LF + Chunk + LF + Kind + LF + Public-Key + LF + (Public-Key-New or "")
preimage           = "cloudmap.snapshot/v1" + LF + sourceId + LF + canonical(headers) + LF + bodyBytes
signature          = Ed25519.sign(privateKey, SHA-256(preimage))
X-Cloudmap-Signature: ed25519:<base64(signature)>
```

- The six header *values* appear exactly as sent (`Seq` as its decimal string, `Chunk`
  as `<index>/<total>`), joined by LF in the fixed order Agent, Scope, Seq, Chunk,
  Kind, Public-Key, followed by LF and the value of `X-Cloudmap-Public-Key-New`, or
  the empty string when that header is absent. The preimage therefore **always ends
  the header part with one LF** before the body, whether or not a new key is present.
- `bodyBytes` is the body **exactly as sent / received**: the gzip bytes on snapshot
  routes, the plain JSON bytes on control routes. A server signs off on what it read,
  never on what it inflated.
- The message signed by Ed25519 is the 32-byte SHA-256 digest of the preimage (not the
  preimage itself). Ed25519 is deterministic: the same preimage and key give the same
  signature.
- The domain separator `cloudmap.snapshot/v1` and `sourceId` defeat cross-protocol and
  cross-channel replay; signing the headers authenticates `seq`, `agentId`,
  `externalId`, `kind`, the public key and the chunk position **before** anything is
  parsed.

**Verification (server, in this order):**

1. Headers present and well-formed (§4) — else `400 BAD_HEADERS`.
2. Resolve the pair from `X-Cloudmap-Agent` **using headers only**; no body is read yet.
3. Unknown pair: the route MUST be `hello` — else `403 HELLO_REQUIRED` with the body
   unread. Known pair: `X-Cloudmap-Public-Key` MUST equal the pinned key — else
   `401 BAD_SIGNATURE` **without running any cryptography**.
4. `X-Cloudmap-Agent` MUST equal `fingerprint(X-Cloudmap-Public-Key)` — else
   `401 AGENT_ID_MISMATCH`.
5. Read the body within the route's cap (≤ 4 KB plain on control routes, ≤ 10 MB
   compressed on snapshot routes).
6. Verify `X-Cloudmap-Signature` over the preimage with the header key (on `hello`
   from an unknown pair, that key is the one about to be pinned) — else
   `401 BAD_SIGNATURE`.
7. Apply the sequence rule (§11), then store the chunk.

**`rotate-key`** is signed **twice over the same preimage** (which contains both
keys because `Public-Key-New` is inside `canonical(headers)`): `X-Cloudmap-Signature`
with the pinned key and `X-Cloudmap-Signature-New` with the new key. A server accepts
the rotation only when both verify; this proves possession of both keys and binds the
new key to the old identity.

The reference implementation exposes `sign()`, `verify()`, `signRotation()` and
`verifyRotation()`; `verify()` returns `false` (never throws) on malformed input.

## 10. Agent identity and key fingerprint

```
fingerprint(publicKey) = base32(SHA-256(raw 32-byte public key))[0:32] rendered as 8 groups of 4, joined by "-"
```

- base32 is RFC 4648 §6 with the lower-case alphabet `a-z2-7`, unpadded; the wire form
  is lower-case (`eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl`); user interfaces display
  it upper-case (`EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL`). The 32 characters are
  the first 160 bits of the digest.
- **`agentId` is the fingerprint.** It is derived from the key, stable across restarts,
  and unforgeable without the private key, so no agent-id override exists — an
  arbitrary id would let a token holder squat on a known agent's identity. A new key
  means a new `agentId`; routine rotation goes through `rotate-key` (§12), after which
  the server re-keys the pair atomically (`agentId` and pinned key replaced together,
  `seq` continues).
- Agents print the fingerprint at key generation and at start-up; the approving
  operator compares it with what the server shows (§12).

## 11. Sequence numbers

- `seq` starts at **1** and is strictly increasing per pair; the agent persists it
  next to its key. Gaps are allowed (a message may have been abandoned mid-chunking).
- A server keeps `lastSeq` per pair — the highest **completed** `seq` (all chunks
  landed). `lastSeq` advances only when the last chunk of a message lands.
- `seq ≤ lastSeq` is a **replay**: answered `202 { accepted: false, lastSeq, config }`
  and never processed. It is not an error — an agent that restarted with a stale
  counter reads `lastSeq` from the response and resumes at `lastSeq + 1`.
- Control messages consume sequence numbers like any other message.
- Idempotency of a message is `(sourceId, agentId, seq)`; of a chunk, that plus `index`
  and the body bytes (§8).

## 12. Enrolment and key lifecycle

1. **Key generation.** The agent generates an Ed25519 key pair and persists the 32-byte
   seed customer-side (Secret, `0600` file, masked CI variable). It prints the
   fingerprint.
2. **`GET config`** (token only) gives the agent its `sourceId` and, for a known
   scope, the current config.
3. **`hello`** — sent before the first snapshot and after every restart. On an unknown
   pair the server pins `X-Cloudmap-Public-Key`, creates the scope **`pending`** from
   the `hello` body (nothing else stored, nothing processed) and answers
   `202 { accepted: false, config: { scopeStatus: "pending" } }`. Any other route from
   an unknown pair is `403 HELLO_REQUIRED` with the body never read: no snapshot is
   ever accepted before approval.
4. **Approval** is a server-side human action outside this contract: an operator
   compares the fingerprint shown by the server with the one printed by the agent and
   approves (scope becomes `active`) or rejects (scope becomes `disabled`, or is
   forgotten). While pending, the agent sends `hello` again, at the interval the config
   suggests or with a back-off. Polling `config` alone is not enough: it answers
   `pending` for a scope the server does not know as well, so an agent whose scope was
   forgotten would never be introduced again. Servers SHOULD cap the number of pending
   scopes per source (`429 PENDING_SCOPE_LIMIT`).
5. **Key mismatch.** A `hello` from an unknown pair whose `externalId` already belongs
   to a scope pinned to another key — approved, still `pending` or `disabled` — is
   `409 AGENT_KEY_MISMATCH`; the body SHOULD carry `expectedFingerprint`. Re-pinning is
   an explicit operator action naming the new fingerprint, never "accept the next key
   seen"; a pending scope is rejected instead, and the next `hello` opens it again. The
   agent MAY repeat its `hello` while it waits; servers SHOULD NOT count it against a
   budget meant for new scopes.
6. **Rotation.** `rotate-key` (§9) replaces the pinned key and the `agentId` in one
   step; the old key is refused from the next request on.
7. **Revocation.** Disabling a scope makes every push `403 SCOPE_DISABLED` until an
   operator re-enables it with an explicit fingerprint.

## 13. Config response

Body of `GET config`, of every `202`, and of `hello` / `rotate-key` on a known pair.

```ts
interface ConfigResponse {
  sourceId: string;                    // bind into every signature
  accepted?: boolean;                  // POST only: false on replay / pending
  lastSeq?: number;                    // POST only: highest completed seq
  runId?: string;                      // POST only: when processing was started
  config: {
    fullIntervalMin: number;           // minutes between full snapshots
    deltaIntervalSec: number;          // seconds between deltas
    excludedKinds: string[];           // kinds the agent must not send
    maxResources: number;              // cap; beyond it the server truncates deterministically — a push is never refused for size of estate
    scopeStatus: 'pending' | 'active' | 'quota' | 'disabled';
    reason?: string;                   // human-readable explanation of scopeStatus
    retryAfterSec?: number;
    lastRunStatus?: { seq: number; status: 'ok' | 'partial' | 'failed'; error?: string };
  };
}
```

`scopeStatus` is the **only** vocabulary an agent keys its behaviour on:

| Value | Agent behaviour |
|---|---|
| `pending` | Awaiting approval, or not known to the server. Do not push snapshots; re-send `hello` with back-off (§12). Once the answer is another status that takes pushes, push without waiting an interval. |
| `active` | Push at the configured intervals. |
| `quota` | Pushes are accepted but truncated to `maxResources`. Keep pushing; surface `reason`. |
| `disabled` | Every push is refused. Stop; surface `reason`; poll `config` slowly. |

`lastRunStatus` is how a server reports a failure its request path could not see
because the body is processed asynchronously — schema violation
(`SCHEMA_INVALID:<path>`), envelope/header disagreement (`ENVELOPE_HEADER_MISMATCH`),
inflation beyond the server's bound (`INFLATED_TOO_LARGE`). The agent reads it on the
next response and SHOULD log it.

## 14. Error codes

Any 4xx/5xx carries `{ "error": { "code": string, "message": string, "url"?: string } }`.

| HTTP | `code` | When |
|---|---|---|
| 400 | `BAD_HEADERS` | A signed header or `X-Cloudmap-Signature` is missing or malformed |
| 400 | `BAD_CHUNK` | `X-Cloudmap-Chunk` out of range or inconsistent with the `seq` in progress |
| 401 | `BAD_SIGNATURE` | Signature missing, malformed or not verifying; or header key ≠ pinned key (no cryptography run) |
| 401 | `AGENT_ID_MISMATCH` | `X-Cloudmap-Agent` ≠ `fingerprint(X-Cloudmap-Public-Key)` |
| 401 / 403 | — | Bearer token missing, invalid or paused (server-defined body) |
| 403 | `HELLO_REQUIRED` | Unknown pair on any route but `hello`; body never read |
| 403 | `SCOPE_DISABLED` | Scope disabled by an operator |
| 409 | `AGENT_KEY_MISMATCH` | `externalId` already pinned to another key (`expectedFingerprint` in the body) |
| 409 | `CHUNK_MISMATCH` | Re-sent chunk position with different bytes |
| 413 | `CHUNK_TOO_LARGE` | Compressed chunk > 10 MB |
| 413 | `CONTROL_MESSAGE_TOO_LARGE` | Control message > 4 KB |
| 415 | `CONTROL_MESSAGE_MUST_BE_PLAIN` | Control message with a `Content-Encoding` other than identity |
| 429 | `RATE_LIMITED` | Per-agent or per-source request limit (server-defined values) |
| 429 | `BYTE_BUDGET` | Per-source daily byte budget exhausted |
| 429 | `PENDING_SCOPE_LIMIT` | Too many pending scopes on this source |

A push or a heartbeat answered `408`, `425`, `429` or `5xx` was not taken. An agent SHOULD
send it again with a back-off, without waiting for its next interval and without
discovering for each attempt. `BYTE_BUDGET` is the exception: the budget comes back over
hours, so the agent SHOULD wait an interval. A `hello` answered this way is sent again with
a back-off that MAY grow past the interval: servers count those that may open a scope.

Not errors: a replay (`202 { accepted: false, lastSeq }`), a byte-identical re-sent
chunk (`202`), a `quota` scope (`202` with `config.scopeStatus: "quota"`). A server
MUST NOT answer an ingest route with a payment-required status for the size of the
estate; the resource cap is expressed through `quota` + `maxResources`.

Worker-side run failures are reported through `config.lastRunStatus.error`:
`SCHEMA_INVALID:<path>`, `ENVELOPE_HEADER_MISMATCH`, `INFLATED_TOO_LARGE`,
`MANUAL_SOURCE_NOT_INGESTABLE`. The list is open: a server MAY report others,
and an agent MUST treat an unknown code as a failure it cannot act on. The
reference server also reports `PAYLOAD_UNREADABLE` (a chunk that does not
inflate or is not JSON), `CHUNKS_MISSING` (the staged chunks are not the whole
sequence) and `SCOPE_MISSING`; it reports a chunk over the caps of §8 as
`INFLATED_TOO_LARGE`; and on a run that succeeded it may carry a note in the
same field, `REMOVALS_NOT_APPLIED` when it did not apply the `deleted` list of
a `delta`.

**`MANUAL_SOURCE_NOT_INGESTABLE` — drawn data is never ingestable.** A signed message asserts an **observation**: an agent looked at an estate and reported
what was there. `manual` is a member of the frozen `Source` enum because a
hand-authored node must still validate as a `Resource` to be contained, filtered,
grouped, laid out and rendered — but such a row is *authored*, not observed.

A server MUST refuse a `snapshot` / `delta` / `declared` body in which **any** element
of `resources[]` carries `provenance.source: "manual"`, reporting
`MANUAL_SOURCE_NOT_INGESTABLE` through `config.lastRunStatus.error`. The whole message
is refused, not the offending rows: a partial accept would leave the receiver holding an
inventory it cannot describe as observed. The reference implementation runs this check
on the parsed body **before** the full schema traversal, so the code names the boundary
rather than an incidental schema violation, and names the offending path
(`resources.<i>.provenance.source`) in the message.

Authored rows, hand positions and annotations travel in their own unsigned documents,
authenticated by a user session on the non-ingest routes, and are never merged back into
an observed inventory. Nothing in this contract carries a drawing.

## 15. Test vectors and JSON Schemas

- [`fixtures/protocol/vectors.json`](../../fixtures/protocol/vectors.json) — keys
  (RFC 8032 §7.1 TEST 1 and TEST 2 seeds, so the public keys are checkable against
  the RFC), headers, exact body bytes (UTF-8 for control messages, base64 for gzip
  chunks), the SHA-256 of the preimage, the expected signature(s), and negatives that
  tamper with each signed header, `Public-Key-New`, the body and `sourceId`. A
  conforming implementation reproduces every signature and rejects every negative.
- [`schema/cloudmap.snapshot.v1.json`](../../packages/cloudmap/schema/cloudmap.snapshot.v1.json) —
  the snapshot document (`Resource`, `Relationship`, `Coverage`, …).
- [`schema/cloudmap.protocol.v1.json`](../../packages/cloudmap/schema/cloudmap.protocol.v1.json) —
  every wire body: `Envelope`, `Hello`, `Heartbeat`, `RotateKey`, `ConfigResponse`,
  `ErrorBody`, plus the `MessageKind` and `ScopeStatus` enums. The envelope's rows are
  `IngestableResource`: the `Resource` of the snapshot schema with `provenance.source`
  narrowed to the observed sources, so a server that validates a body against this file
  alone already refuses the drawn rows of §14.

Both schemas are generated from the reference zod schemas; CI fails when they drift.

## 16. Versioning and compatibility

- `cloudmap.snapshot/v1` is **frozen and additive-only**: new **optional** fields may
  appear in a minor release of the reference implementation; a receiver MUST ignore
  unknown fields; a sender MUST NOT rely on a receiver understanding a field added
  after this page was published unless the field is optional.
- Renaming or removing a field, changing a type, tightening an enum, changing the
  preimage, the header set, the fingerprint recipe or the resource id recipe is a
  breaking change and means `cloudmap.snapshot/v2` with new schema files next to the
  v1 ones. Servers accept v1 and v2 side by side for at least **12 months** after v2
  ships. The `schema` field of the envelope is mandatory and is how a server tells
  them apart.
- Enums are **closed** on the wire where this page lists their values (`MessageKind`,
  `EnvelopeKind`, `scopeStatus`, `lastRunStatus.status`) and **open** where
  `docs/model.md` says so (resource `kind`, `category`, relationship `type`).
- The reference implementation is `@mihari/cloudmap/protocol` (MIT); its
  version is independent of the wire version.

## 17. Security considerations

- The bearer token is pasted into Helm values and CI variables in plaintext; on its
  own it MUST NOT be able to forge topology, declared state or liveness. That is why
  every write is signed and why only a valid signature moves liveness.
- Servers MUST NOT inflate a body before the signature verifies and MUST bound
  inflation (the reference default is 64 MB; a 10 MB gzip stream can inflate to
  ~10 GB). Inflation belongs in a worker, never in the request path.
- Servers MUST bound what refusing a body costs: an 8 MB chunk can hold millions of
  invalid entries, and a validator that keeps a report of each one exhausts the memory
  of its process. The reference implementation stops at the first 1 000 problems of a
  body.
- Servers MUST NOT read a body before the pair is resolved from headers, so a token
  holder rotating `X-Cloudmap-Agent` cannot stream unlimited bodies; the same reason
  keeps control messages at 4 KB.
- Account ids and cluster uids are not secret: an attacker with the token can
  pre-register a genuine `externalId` under their own key. The fingerprint
  confirmation makes that visible (it does not match what the real agent printed) and
  costs one rejection; a rejected pending scope frees the slot and the genuine agent's
  next `hello` creates a fresh pending entry.
- Servers SHOULD rate-limit per `(sourceId, agentId)` and per source, cap pending
  scopes per source, budget bytes per source per day, and coalesce approval
  notifications — approval fatigue is the attack.
- Ed25519 via WebCrypto is used everywhere in the reference implementation (no
  third-party cryptography); the seed is the only secret and never leaves the
  customer side.

---

## Appendix A — worked example

Values from `fixtures/protocol/vectors.json` (`agent` key = RFC 8032 TEST 1):

```
seed (base64)        nWGxne/9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A=
public key (base64)  11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=
fingerprint          eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl
sourceId             00000000-0000-4000-8000-000000000001
```

`hello` request:

```http
POST /hello HTTP/1.1
Authorization: Bearer <token>
Content-Type: application/json
X-Cloudmap-Agent: eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl
X-Cloudmap-Scope: 123456789012
X-Cloudmap-Seq: 1
X-Cloudmap-Chunk: 0/1
X-Cloudmap-Kind: hello
X-Cloudmap-Public-Key: 11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=
X-Cloudmap-Signature: ed25519:<see vectors.json, vector "hello">

{"agent":{"engineVersion":"0.1.0","id":"eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl","version":"0.1.0"},"scope":{...},"statsByKind":{...}}
```

Its preimage, shown with visible line feeds:

```
cloudmap.snapshot/v1⏎
00000000-0000-4000-8000-000000000001⏎
eh7d-dx5b-ksrg-cytl-7bka-i36s-e4nx-x3kl⏎
123456789012⏎
1⏎
0/1⏎
hello⏎
11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=⏎
⏎
{"agent":{"engineVersion":"0.1.0", … the exact body bytes …}
```

(the empty line is the absent `Public-Key-New` followed by the LF that always
precedes the body). The server answers, for a new pair:

```json
{ "sourceId": "00000000-0000-4000-8000-000000000001", "accepted": false,
  "config": { "fullIntervalMin": 15, "deltaIntervalSec": 30, "excludedKinds": [], "maxResources": 100000,
              "scopeStatus": "pending", "reason": "awaiting approval of fingerprint EH7D-DX5B-KSRG-CYTL-7BKA-I36S-E4NX-X3KL" } }
```

A snapshot chunk differs only in `Content-Type: application/octet-stream`,
`Content-Encoding: gzip`, `X-Cloudmap-Kind: snapshot`, `X-Cloudmap-Chunk: 0/2`, and a
body that is the gzip of the canonical-JSON envelope — the signature covers those
gzip bytes.
