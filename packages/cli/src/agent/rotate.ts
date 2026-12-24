// SPDX-License-Identifier: MIT

/**
 * Key rotation, the routine kind that needs no human.
 *
 * A rotation is one message signed twice: once with the key the server has
 * pinned and once with the key that replaces it, both over the same preimage —
 * which contains both keys. That is proof of possession of both, so the server
 * can swap the pinned key atomically without an operator confirming a
 * fingerprint again. The old key stops being accepted from the next request on,
 * and the agent's id becomes the fingerprint of the new key.
 *
 * The new seed is returned to the caller, never printed here: `keygen --rotate`
 * prints it once for a masked CI variable, `agent --rotate-key` writes it into
 * the key store and prints nothing.
 */
import { exportPrivateKeySeed, generateKeyPair } from '@mihari/cloudmap/protocol';
import type { RotateKey } from '@mihari/cloudmap/protocol';

import { failureFor } from '../push/client.js';
import type { IngestResponse } from '../push/client.js';
import { resolveSigningKey } from '../push/credentials.js';
import type { SigningIdentity } from '../push/credentials.js';
import { sendRotation } from '../push/session.js';
import type { SessionConfig } from '../push/session.js';

/** What one rotation needs. */
export interface RotationRequest {
  /** The conversation, with the identity the server has pinned. */
  readonly session: SessionConfig;
  /** Sequence number of the control message. */
  readonly seq: number;
  /** A seed to rotate to; a fresh key pair is generated when absent. */
  readonly seed?: string | undefined;
}

/** What a rotation produced. */
export interface RotationResult {
  readonly response: IngestResponse;
  /** Base64 seed of the new key — the only copy; store it or it is lost. */
  readonly seed: string;
  /** The identity to sign with from now on; its `agentId` is the new fingerprint. */
  readonly identity: SigningIdentity;
  /** Fingerprint the server had pinned until this message. */
  readonly previousAgentId: string;
}

/**
 * Rotates the agent key against a running endpoint.
 *
 * @param request - the current session, the sequence number and an optional seed.
 * @returns the new identity and the server's answer.
 * @throws CliError when the server refuses the rotation.
 */
export const rotateAgentKey = async (request: RotationRequest): Promise<RotationResult> => {
  const seed = request.seed ?? (await exportPrivateKeySeed((await generateKeyPair()).privateKey));
  // `printable`: this seed is the caller's to keep — `keygen --rotate` shows it
  // once so it can be pasted into a masked variable, and the agent writes it to
  // its 0600 key file. Registering it would blank out the very line that hands
  // over the only copy.
  const identity = await resolveSigningKey({ keyEnv: 'CLOUDMAP_AGENT_KEY', seed, printable: true });

  const body: RotateKey = {
    agent: { id: request.session.agent.id },
    scope: { externalId: request.session.scope },
  };
  const response = await sendRotation(request.session, body, request.seq, {
    publicKey: identity.publicKey,
    privateKey: identity.privateKey,
  });
  if (response.status >= 400) throw failureFor('rotate-key', response);
  return { response, seed, identity, previousAgentId: request.session.agent.id };
};
