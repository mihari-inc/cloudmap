// SPDX-License-Identifier: MIT

/**
 * The pieces `agent` and `discover` both need, in one place: turning flags into
 * a discovery request, running the start-up permission check, and describing the
 * signing identity on the wire. Two commands, one behaviour.
 */
import type { Coverage } from '@mihari/cloudmap';

import type { CliIo } from '../io.js';
import { note } from '../io.js';
import type { Endpoint } from '../push/endpoint.js';
import type { SigningIdentity } from '../push/credentials.js';
import type { SessionConfig } from '../push/session.js';
import { cliVersion, engineVersion } from '../version.js';
import type { Discovery } from './discovery.js';
import { ACCEPT_FLAG, assertSelfCheck, describeSelfCheck, selfCheckCoverage } from './self-check.js';

/** Splits `--regions a,b` into a list; `undefined` when the flag was not given. */
export const parseRegions = (value: string | undefined): readonly string[] | undefined =>
  value === undefined ? undefined : value.split(',').map((region) => region.trim()).filter((region) => region !== '');

/**
 * Runs the start-up permission check, prints what it saw, and returns what the
 * map must carry about it.
 *
 * Printing is not enough: a check that could not run, and an excess an operator
 * waved through, both belong in `coverage[]` so the partial-coverage banner and
 * `Sources/Show` say what this agent's credentials were — the caller merges the
 * returned rows into the snapshot it pushes.
 *
 * @param discovery - the open source, which knows how to ask its cloud.
 * @param accepted - `true` when the operator passed the override flag.
 * @param io - where the findings are written.
 * @returns one coverage row per finding; empty for a clean check.
 * @throws CliError with exit code 4 when the credentials can write and the
 *   override was not given.
 */
export const runSelfCheck = async (discovery: Discovery, accepted: boolean, io: CliIo): Promise<readonly Coverage[]> => {
  const report = await discovery.selfCheck();
  for (const text of describeSelfCheck(report)) note(io, text);
  assertSelfCheck(report, { accepted });
  if (report.refused && accepted) note(io, `continuing anyway: ${ACCEPT_FLAG} was given, and the excess is recorded in coverage`);
  return selfCheckCoverage(report, { accepted });
};

/** The half of a session that does not depend on the scope being pushed. */
export const sessionBase = (endpoint: Endpoint, identity: SigningIdentity): Omit<SessionConfig, 'sourceId' | 'scope'> => ({
  baseUrl: endpoint.baseUrl,
  token: endpoint.token,
  key: identity,
  agent: { id: identity.agentId, version: cliVersion(), engineVersion: engineVersion(), publicKey: identity.publicKey },
});
