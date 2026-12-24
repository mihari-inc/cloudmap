// SPDX-License-Identifier: MIT

/**
 * The start-up self-check probe: `iam:SimulatePrincipalPolicy` over the
 * deny-list of 05-TECH-DOC.md §12.2.
 *
 * The decision is not made here — `@mihari/cloudmap-cli`'s `awsSimulationReport`
 * reads the `EvaluationResults` this returns and decides what refuses a run.
 * This file only obtains the answer, and its whole job is to ask about the right
 * principal: `PolicySourceArn` is the caller's own role and nothing else, so the
 * simulation cannot be pointed at another identity.
 *
 * `sts:GetCallerIdentity` gives an `assumed-role/<Role>/<session>` ARN, which the
 * simulator does not accept; §12.1 spells out the conversion, including the
 * `iam:GetRole` lookup that recovers a role living under a path. That lookup is
 * best-effort: without it the derived path-less ARN is still correct for the
 * common case, and a denied `iam:GetRole` must not cost the whole check.
 *
 * Scope, stated the way §12.2 requires: with the default `ResourceArns`
 * (`["*"]`) the simulator sees **broad grants only** — a role holding
 * `s3:PutObject` on one bucket evaluates to `implicitDeny` against `*` and is
 * invisible here. Passing `resourceArns` runs the second pass of §12.2 against
 * ARNs discovery has already seen. The check is a guard-rail, never an audit.
 */
import { CloudmapError } from '@mihari/cloudmap';

import { GLOBAL_REGION } from '../api/operations.js';
import type { AwsApi, AwsResponse } from '../api/operations.js';
import { buildArn, parseArn } from '../arn.js';
import { readString } from '../read.js';
import { withRetry } from '../runtime/backoff.js';
import type { RetryOptions } from '../runtime/backoff.js';
import { adapterInternals } from './api.js';
import type { AdapterInternals } from './api.js';
import { issueCommand } from './clients.js';
import { IAM_CLIENT } from './sdk.js';

/** The probe was handed something this package did not build. */
export const E_AWS_ADAPTER_UNKNOWN = 'E_AWS_ADAPTER_UNKNOWN';
/** The simulation could not be run; the message names the statement to grant. */
export const E_AWS_SELF_CHECK_UNAVAILABLE = 'E_AWS_SELF_CHECK_UNAVAILABLE';

/** `ResourceArns` of the broad pass; it detects broad grants and no other kind. */
export const SIMULATION_BROAD_RESOURCE = '*';

/** Actions per `SimulatePrincipalPolicy` call (05-TECH-DOC.md §12.1). */
export const MAX_SIMULATED_ACTIONS = 30;

/** Ceiling on the pages of one simulation; the deny-list is far smaller than one page. */
export const MAX_SIMULATION_PAGES = 10;

/** One IAM call the self-check may make. Deliberately not an `OperationSpec`: it is not inventory. */
export interface SelfCheckOperation {
  /** SDK command class. */
  readonly command: string;
  /** SDK package it lives in. */
  readonly client: string;
  /** IAM action, which must appear in the `CloudmapSelfCheck` statement. */
  readonly action: string;
}

/** Every request this file can issue, in call order. */
export const SELF_CHECK_OPERATIONS: readonly SelfCheckOperation[] = Object.freeze([
  Object.freeze({ command: 'SimulatePrincipalPolicyCommand', client: IAM_CLIENT, action: 'iam:SimulatePrincipalPolicy' }),
  Object.freeze({ command: 'GetRoleCommand', client: IAM_CLIENT, action: 'iam:GetRole' }),
]);

const internalsOf = (api: unknown): AdapterInternals => {
  const internals = adapterInternals(api);
  if (internals === undefined) {
    throw new CloudmapError(
      E_AWS_ADAPTER_UNKNOWN,
      'simulatePrincipalPolicy needs the object createAwsApi() returned: the probe reaches IAM through that adapter\'s own clients',
    );
  }
  return internals;
};

/** The role behind an `assumed-role` session ARN, without its path. */
const derivedRoleArn = (arn: string): string | undefined => {
  const parts = parseArn(arn);
  if (parts === undefined || parts.service !== 'sts' || parts.resourceType !== 'assumed-role') return undefined;
  const roleName = parts.resourceId.split('/')[0];
  if (roleName === undefined || roleName === '') return undefined;
  return buildArn({ partition: parts.partition, service: 'iam', account: parts.account, resource: `role/${roleName}` });
};

const roleNameOf = (roleArn: string): string | undefined => {
  const resourceId = parseArn(roleArn)?.resourceId;
  return resourceId === undefined || resourceId === '' ? undefined : resourceId;
};

/**
 * `PolicySourceArn` for the caller.
 *
 * An `arn:aws:iam::…` caller (a user, or a role named directly) is already what
 * the simulator wants. An `assumed-role` session is converted, and `iam:GetRole`
 * is then asked for the canonical ARN so a role under a path is not simulated
 * under the wrong name. A failure of that lookup is swallowed on purpose.
 */
const principalArn = async (internals: AdapterInternals, callerArn: string): Promise<string> => {
  const derived = derivedRoleArn(callerArn);
  if (derived === undefined) return callerArn;
  const roleName = roleNameOf(derived);
  if (roleName === undefined) return derived;
  const response = await issueCommand(internals.pool, IAM_CLIENT, 'GetRoleCommand', internals.globalRegion, {
    RoleName: roleName,
  }).catch(() => undefined);
  return readString(response, 'Role.Arn') ?? derived;
};

const chunk = (values: readonly string[], size: number): readonly (readonly string[])[] =>
  values.length <= size
    ? [values]
    : [values.slice(0, size), ...chunk(values.slice(size), size)];

const readResults = (response: AwsResponse): readonly unknown[] => {
  const results = response.EvaluationResults;
  return Array.isArray(results) ? results : [];
};

/** Runs one `ActionNames` chunk to the end of its pages. */
const simulateChunk = async (
  internals: AdapterInternals,
  policySourceArn: string,
  actions: readonly string[],
  resourceArns: readonly string[],
  retry: RetryOptions,
): Promise<readonly unknown[]> => {
  const step = async (marker: string | undefined, collected: readonly unknown[], page: number): Promise<readonly unknown[]> => {
    const input = {
      PolicySourceArn: policySourceArn,
      ActionNames: [...actions],
      ResourceArns: [...resourceArns],
      ...(marker === undefined ? {} : { Marker: marker }),
    };
    const response = await withRetry(
      async () => await issueCommand(internals.pool, IAM_CLIENT, 'SimulatePrincipalPolicyCommand', internals.globalRegion, input),
      retry,
    );
    const results = [...collected, ...readResults(response)];
    const next = response.IsTruncated === true ? readString(response, 'Marker') : undefined;
    if (next === undefined || page >= MAX_SIMULATION_PAGES) return results;
    return await step(next, results, page + 1);
  };
  return await step(undefined, [], 1);
};

const unavailable = (error: unknown): CloudmapError =>
  new CloudmapError(
    E_AWS_SELF_CHECK_UNAVAILABLE,
    'iam:SimulatePrincipalPolicy could not be run, so this agent cannot say what its own credentials may do; add the CloudmapSelfCheck statement from "cloudmap policy aws"',
    { cause: error },
  );

/**
 * Simulates the deny-list against the caller's own principal.
 *
 * @param api - the object {@link createAwsApi} returned.
 * @param actions - `ActionNames`; longer lists are split into calls of
 *   {@link MAX_SIMULATED_ACTIONS}.
 * @param resourceArns - `ResourceArns`; the default `["*"]` is the broad pass of
 *   §12.2 and sees broad grants only. Pass discovered ARNs for the second pass.
 * @returns `{ EvaluationResults }`, every page and every chunk concatenated —
 *   the shape `awsSimulationReport` reads.
 * @throws {@link CloudmapError} `E_AWS_ADAPTER_UNKNOWN` for a foreign object, or
 *   `E_AWS_SELF_CHECK_UNAVAILABLE` when IAM refused the simulation. The caller
 *   decides whether that is fatal: mandatory under `--scope account` and for a
 *   long-running agent, a coverage row otherwise (05-TECH-DOC.md §12).
 */
export const simulatePrincipalPolicy = async (
  api: unknown,
  actions: readonly string[],
  resourceArns: readonly string[] = [SIMULATION_BROAD_RESOURCE],
  retry: RetryOptions = {},
): Promise<AwsResponse> => {
  const internals = internalsOf(api);
  // An empty deny-list is a caller bug, not a clean bill of health: IAM rejects
  // an empty `ActionNames`, and answering `{}` would read as "nothing allowed".
  if (actions.length === 0) throw unavailable(new Error('simulatePrincipalPolicy was given no action to simulate'));
  const identity = await (api as AwsApi).send({ operation: 'sts:GetCallerIdentity', region: GLOBAL_REGION, input: {} });
  const callerArn = readString(identity, 'Arn');
  if (callerArn === undefined) {
    throw unavailable(new Error('sts:GetCallerIdentity returned no Arn, so there is no principal to simulate'));
  }
  const policySourceArn = await principalArn(internals, callerArn);
  try {
    const results = await Promise.all(
      chunk([...actions], MAX_SIMULATED_ACTIONS).map(
        async (part) => await simulateChunk(internals, policySourceArn, part, resourceArns, retry),
      ),
    );
    return Object.freeze({ EvaluationResults: results.flat() });
  } catch (error) {
    throw unavailable(error);
  }
};
