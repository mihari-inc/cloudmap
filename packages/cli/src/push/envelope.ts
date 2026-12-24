// SPDX-License-Identifier: MIT

/**
 * Building the wire documents of a push from a snapshot: the `hello` control
 * message and the `snapshot | declared` envelope the chunker splits.
 */
import type { ScopeRef, Snapshot } from '@mihari/cloudmap';
import { SNAPSHOT_SCHEMA } from '@mihari/cloudmap';
import type { Envelope, EnvelopeKind, Hello } from '@mihari/cloudmap/protocol';

import { CliError } from '../errors.js';

/** The snapshot names no scope, so there is nothing to push it into. */
export const E_SCOPE_MISSING = 'E_SCOPE_MISSING';

/** Identity of the pushing agent. */
export interface AgentIdentity {
  readonly id: string;
  readonly version: string;
  readonly engineVersion: string;
  readonly publicKey: string;
}

/** The scope a snapshot belongs to: its first `ScopeRef`. */
export const scopeOf = (snapshot: Snapshot): ScopeRef => {
  const [scope] = snapshot.scopes;
  if (scope === undefined) throw new CliError(E_SCOPE_MISSING, 'the snapshot carries no scope; nothing to push it into');
  return scope;
};

/** `hello`: enrolment metadata only — never resources. */
export const buildHello = (snapshot: Snapshot, agent: AgentIdentity): Hello => ({
  agent: { id: agent.id, version: agent.version, engineVersion: agent.engineVersion },
  scope: scopeOf(snapshot),
  statsByKind: snapshot.stats.byKind,
});

/** Options of {@link buildEnvelope}. */
export interface EnvelopeInput {
  readonly snapshot: Snapshot;
  readonly agent: AgentIdentity;
  readonly kind: EnvelopeKind;
  readonly seq: number;
  readonly ref?: string | undefined;
}

/** The full envelope; `chunkEnvelope` splits it and repeats this head in each chunk. */
export const buildEnvelope = ({ snapshot, agent, kind, seq, ref }: EnvelopeInput): Envelope => {
  const reference = ref ?? snapshot.ref;
  return {
    schema: SNAPSHOT_SCHEMA,
    agent: { id: agent.id, version: agent.version, publicKey: agent.publicKey, engineVersion: agent.engineVersion },
    scope: scopeOf(snapshot),
    seq,
    kind,
    observedAt: snapshot.takenAt,
    ...(reference === undefined ? {} : { ref: reference }),
    coverage: snapshot.coverage,
    stats: snapshot.stats,
    resources: snapshot.resources,
    relationships: snapshot.relationships,
    deleted: [],
  };
};
