// SPDX-License-Identifier: MIT

/**
 * Typed view over `aws.json`, the least-privilege AWS inventory policy.
 *
 * `aws.json` is the single source of that text: it is transcribed from the
 * published policy and is never rebuilt from code, so the printer, the provider
 * package and the documentation all quote the same bytes.
 */
import document from './aws.json' with { type: 'json' };
import type { AwsPolicyDocument, AwsPolicyStatement } from './types.js';

const policy = document as AwsPolicyDocument;

/** `Sid` of every statement, in the order the policy publishes them. */
export const AWS_POLICY_SIDS: readonly string[] = Object.freeze(
  policy.Statement.map((statement) => statement.Sid),
);

/** `Sid` of the statement that carries the enumerated inventory read actions. */
export const AWS_INVENTORY_SID = 'CloudmapInventoryRead';

/** `Sid` of the resource-scoped API Gateway statement. */
export const AWS_API_GATEWAY_SID = 'CloudmapApiGatewayRead';

/** `Sid` of the optional opt-in-regions statement. */
export const AWS_OPT_IN_REGIONS_SID = 'CloudmapOptInRegionsOptional';

/** `Sid` of the start-up self-check statement, scoped to the calling principal. */
export const AWS_SELF_CHECK_SID = 'CloudmapSelfCheck';

/**
 * The two actions that return plaintext environment variables.
 *
 * An operator may omit them; the only loss is the inferred `depends_on` edges
 * derived from environment values, which are compared in memory and never stored.
 */
export const AWS_ENV_REVEALING_ACTIONS: readonly string[] = Object.freeze([
  'lambda:GetFunctionConfiguration',
  'ecs:DescribeTaskDefinition',
]);

/** Normalises a statement's `Action`/`Resource` field to a list. */
const asList = (value: string | readonly string[]): readonly string[] =>
  typeof value === 'string' ? [value] : value;

/**
 * The AWS policy document.
 *
 * @returns the parsed `aws.json`, shared and never mutated by the engine.
 */
export const awsPolicyDocument = (): AwsPolicyDocument => policy;

/**
 * Looks a statement up by its `Sid`.
 *
 * @param sid - the statement identifier, e.g. `CloudmapSelfCheck`.
 * @returns the statement, or `undefined` when the policy has no such `Sid`.
 */
export const awsPolicyStatement = (sid: string): AwsPolicyStatement | undefined =>
  policy.Statement.find((statement) => statement.Sid === sid);

/**
 * The enumerated inventory read actions.
 *
 * @returns the `CloudmapInventoryRead` action list, in published order.
 */
export const awsInventoryActions = (): readonly string[] =>
  asList(awsPolicyStatement(AWS_INVENTORY_SID)?.Action ?? []);

/**
 * Every action the policy grants, across all four statements.
 *
 * @returns the actions in statement order, without deduplication.
 */
export const awsPolicyActions = (): readonly string[] =>
  policy.Statement.flatMap((statement) => asList(statement.Action));

/**
 * Every resource the policy scopes an action to, across all four statements.
 *
 * @returns the resources in statement order, without deduplication.
 */
export const awsPolicyResources = (): readonly string[] =>
  policy.Statement.flatMap((statement) => asList(statement.Resource));

/** Number of enumerated inventory read actions in the published policy. */
export const AWS_INVENTORY_ACTION_COUNT = awsInventoryActions().length;
