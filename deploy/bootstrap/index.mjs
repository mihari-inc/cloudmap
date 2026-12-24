// SPDX-License-Identifier: MIT

/**
 * The deployable agent's first thirty lines of life, shared by the Lambda of
 * `deploy/aws-lambda` and the Fargate task of `deploy/aws-ecs`.
 *
 * THE PROBLEM IT SOLVES. A function that was created ninety seconds ago holds
 * no credential, and the two obvious ways to give it one are both wrong:
 *
 *  - a Terraform input variable is written, in plaintext, into the customer's
 *    tfstate and plan files - the very files this product invites customers to
 *    upload to it;
 *  - a CloudFormation parameter travels in the quick-create link's QUERY
 *    STRING, which lands in browser history, `Referer` headers, corporate
 *    proxies, the AWS console's own access logs, `DescribeStacks` output and
 *    CloudTrail.
 *
 * So the deployment carries a single-use enrolment code instead, worth nothing
 * after one exchange and nothing after an hour, and this module spends it.
 *
 * WHERE EACH THING LIVES. One Secrets Manager secret, two staging labels:
 *
 *  - `CLOUDMAP_ENROLMENT` - written once by the deployment, holds
 *    `{ code, stackNonce }`. It is a CUSTOM stage and never `AWSCURRENT`, so
 *    the version below never displaces it and AWS never garbage-collects it.
 *  - `AWSCURRENT` - written by THIS module and by nothing else, holds
 *    `{ token, seed }`. Until the first run there is no `AWSCURRENT` version at
 *    all, and `GetSecretValue` says so with `ResourceNotFoundException`: that
 *    absence is exactly the "not enrolled yet" signal, and it is why the
 *    deployment creates the secret EMPTY.
 *
 * WHY THE SEED IS STORED BESIDE THE TOKEN. The agent's Ed25519 key is its
 * identity; the server pins it on first `hello` and refuses a different one.
 * Lambda's writable `/tmp` does not survive a cold start, so a key kept there
 * would make every cold start a new, unapproved agent. The secret is the only
 * durable private store this deployment has, and `PutSecretValue` writes both
 * halves in one version so they can never disagree.
 *
 * WHY THE ROLE NEEDS **TWO** SECRETSMANAGER ACTIONS. `GetSecretValue` alone
 * reads the enrolment envelope but cannot store what the exchange returns, so
 * every single run would try to spend an already-spent code and fail with the
 * same 410 for ever. `PutSecretValue` is what makes the enrolment stick. Both
 * are scoped to this one secret ARN and to nothing else.
 *
 * NOTHING HERE RETURNS A SECRET. The value this handler resolves with is copied
 * into Terraform state by `aws_lambda_invocation.result` and into the
 * CloudFormation custom-resource `Data`; both are readable by anyone who can
 * read the stack. It carries counts and statuses only.
 */
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';

import { GetSecretValueCommand, PutSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { ENROLMENT_CODE_ENV, STACK_NONCE_ENV, exchangeEnrolmentCode, run } from '@mihari/cloudmap-cli';

/** Staging label of the version the deployment writes; never `AWSCURRENT`. */
export const ENROLMENT_STAGE = 'CLOUDMAP_ENROLMENT';

/** Bytes of an Ed25519 seed, base64 of which is what `CLOUDMAP_AGENT_KEY` holds. */
const SEED_BYTES = 32;

const io = {
  write: (text) => process.stdout.write(text),
  writeErr: (text) => process.stderr.write(text),
};

const client = new SecretsManagerClient({});

/**
 * @param {string} name
 * @param {string} [fallback]
 * @returns {string}
 */
const env = (name, fallback = '') => {
  const value = process.env[name];
  return value === undefined || value === '' ? fallback : value;
};

/**
 * @param {string} name
 * @returns {string}
 * @throws {Error} when the deployment did not set it
 */
const required = (name) => {
  const value = env(name);
  if (value === '') throw new Error(`${name} is not set; the deployment must pass it`);
  return value;
};

/**
 * @param {string} text
 * @returns {Record<string, unknown> | undefined}
 */
const parseJson = (text) => {
  try {
    const value = JSON.parse(text);
    return typeof value === 'object' && value !== null ? value : undefined;
  } catch {
    return undefined;
  }
};

/**
 * Reads one staging label of the secret.
 *
 * @param {string} secretId
 * @param {string} stage
 * @returns {Promise<Record<string, unknown> | undefined>} the parsed payload, or
 *   `undefined` when that stage does not exist, which is not an error here.
 */
const readStage = async (secretId, stage) => {
  try {
    const answer = await client.send(new GetSecretValueCommand({ SecretId: secretId, VersionStage: stage }));
    return parseJson(answer.SecretString ?? '');
  } catch (error) {
    if (error instanceof Error && error.name === 'ResourceNotFoundException') return undefined;
    throw error;
  }
};

/**
 * The enrolment pair, from wherever this deployment shape can put it.
 *
 * TWO SOURCES, BECAUSE THE TWO DEPLOYMENT SHAPES HAVE DIFFERENT CEILINGS.
 * Terraform can write a value the state file never sees - a write-only argument
 * on a Secrets Manager version, under a custom staging label - so the Terraform
 * modules put the envelope there and pass nothing through the function's
 * environment. CloudFormation has neither write-only arguments nor a way to
 * create a custom staging label, so the quick-create template passes the pair as
 * two `NoEcho` parameters that become two environment variables. The secret is
 * looked at first: when both exist, the one Terraform owns wins.
 *
 * Neither source ever carries the ingest TOKEN, which is the whole point of the
 * exchange: what is exposed here is single-use and dead in sixty minutes.
 *
 * @param {string} secretId
 * @returns {Promise<{ code: string, stackNonce: string } | undefined>}
 */
const enrolmentEnvelope = async (secretId) => {
  const sealed = await readStage(secretId, ENROLMENT_STAGE);
  if (typeof sealed?.code === 'string' && typeof sealed.stackNonce === 'string') {
    return { code: sealed.code, stackNonce: sealed.stackNonce };
  }
  const code = env(ENROLMENT_CODE_ENV);
  const stackNonce = env(STACK_NONCE_ENV);
  return code === '' || stackNonce === '' ? undefined : { code, stackNonce };
};

/**
 * What one run signs and authenticates with.
 *
 * @typedef {object} AgentCredentials
 * @property {string} token the ingest token
 * @property {string} seed base64 Ed25519 seed
 * @property {boolean} enrolled true when this run spent the enrolment code
 */

/**
 * Resolves the credentials, enrolling once if this is the first run.
 *
 * @param {string} secretId ARN of the one secret this deployment owns.
 * @param {string} ingestUrl base URL, `.../v1/ingest/cloudmap`.
 * @returns {Promise<AgentCredentials>}
 * @throws {Error} when there is neither a stored token nor a usable envelope.
 */
export const resolveCredentials = async (secretId, ingestUrl) => {
  const current = await readStage(secretId, 'AWSCURRENT');
  if (typeof current?.token === 'string' && current.token !== '' && typeof current.seed === 'string' && current.seed !== '') {
    return { token: current.token, seed: current.seed, enrolled: false };
  }

  const envelope = await enrolmentEnvelope(secretId);
  if (envelope === undefined) {
    throw new Error(
      `${secretId} holds no ingest token and no enrolment envelope: redeploy with a fresh enrolment code from the Install page`,
    );
  }

  // Spent exactly once, by exactly this process. `exchangeEnrolmentCode`
  // registers both the code and the token in the CLI's secret register before
  // either can reach a stream.
  const token = await exchangeEnrolmentCode(ingestUrl, envelope);
  const seed = randomBytes(SEED_BYTES).toString('base64');
  // Written BEFORE the first discovery: a code is single-use, so losing the
  // token to a discovery crash would leave the deployment permanently dead.
  await client.send(new PutSecretValueCommand({ SecretId: secretId, SecretString: JSON.stringify({ token, seed }) }));
  return { token, seed, enrolled: true };
};

/**
 * The argv of one discovery pass, built from the deployment's environment.
 *
 * @param {string} ingestUrl
 * @returns {string[]}
 */
export const discoverArgv = (ingestUrl) => {
  const argv = ['discover', 'aws', '--scope', env('CLOUDMAP_SCOPE', 'account'), '--push', '--url', ingestUrl];
  const regions = env('CLOUDMAP_REGIONS');
  if (regions !== '') argv.push('--regions', regions);
  const roleArn = env('CLOUDMAP_ROLE_ARN');
  if (roleArn !== '') argv.push('--role-arn', roleArn);
  const name = env('CLOUDMAP_SCOPE_NAME');
  if (name !== '') argv.push('--name', name);
  if (env('CLOUDMAP_ACCEPT_EXCESS_PERMISSIONS') === 'true') argv.push('--i-accept-excess-permissions');
  return argv;
};

/**
 * One complete pass: enrol if needed, then discover and push.
 *
 * @returns {Promise<{ status: string, enrolled: boolean, exitCode: number }>} a
 *   result safe to copy into Terraform state and CloudFormation outputs.
 */
export const runOnce = async () => {
  const ingestUrl = required('CLOUDMAP_INGEST_URL');
  const credentials = await resolveCredentials(required('CLOUDMAP_SECRET_ARN'), ingestUrl);

  // The CLI reads both from the environment and never from argv, so neither
  // appears in `ps`, in a crash dump or in an execution log.
  process.env.CLOUDMAP_TOKEN = credentials.token;
  process.env.CLOUDMAP_AGENT_KEY = credentials.seed;

  const exitCode = await run(discoverArgv(ingestUrl), io);
  const status = exitCode === 0 ? 'ok' : exitCode === 2 ? 'partial' : 'failed';
  return { status, enrolled: credentials.enrolled, exitCode };
};

/**
 * Answers a CloudFormation custom resource on its pre-signed URL.
 *
 * @param {Record<string, any>} event
 * @param {'SUCCESS' | 'FAILED'} status
 * @param {string} reason
 * @param {Record<string, unknown>} data
 * @returns {Promise<void>}
 */
const respondToCloudFormation = async (event, status, reason, data) => {
  const body = JSON.stringify({
    Status: status,
    // CloudFormation truncates this in the console; the detail is in the logs.
    Reason: `${reason} (see the CloudWatch log group of this function)`,
    PhysicalResourceId: event.PhysicalResourceId ?? `${event.LogicalResourceId}-cloudmap`,
    StackId: event.StackId,
    RequestId: event.RequestId,
    LogicalResourceId: event.LogicalResourceId,
    Data: data,
  });
  await fetch(event.ResponseURL, { method: 'PUT', headers: { 'content-length': String(Buffer.byteLength(body)) }, body });
};

/**
 * Lambda entry point.
 *
 * It serves three callers and tells them apart by the event: the CloudFormation
 * custom resource of the quick-create template (`RequestType` + `ResponseURL`),
 * the `aws_lambda_invocation` the Terraform module fires at apply time
 * (`RequestType` alone), and the EventBridge schedule (neither).
 *
 * A `Delete` is answered SUCCESS without running anything: the stack is going
 * away and a discovery pass would only slow the teardown down.
 *
 * FAILING THE STACK IS RESERVED FOR A FAILED ENROLMENT. That one means the
 * deployment can never work, because the code was spent, expired or presented
 * with the wrong nonce, and a rollback is the honest answer since the fix is a
 * fresh link. A discovery that merely came back partial is a normal outcome and
 * must not destroy a working install.
 *
 * @param {Record<string, any>} event
 * @returns {Promise<{ status: string, enrolled: boolean, exitCode: number }>}
 */
export const handler = async (event = {}) => {
  const isCustomResource = typeof event.ResponseURL === 'string' && event.ResponseURL !== '';
  if (event.RequestType === 'Delete') {
    const result = { status: 'skipped', enrolled: false, exitCode: 0 };
    if (isCustomResource) await respondToCloudFormation(event, 'SUCCESS', 'nothing to remove', result);
    return result;
  }

  try {
    const result = await runOnce();
    if (isCustomResource) await respondToCloudFormation(event, 'SUCCESS', `first discovery ${result.status}`, result);
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (isCustomResource) await respondToCloudFormation(event, 'FAILED', message, {});
    throw error;
  }
};

/**
 * Container entry point: the Fargate task runs this file directly, where there
 * is no Lambda runtime to call `handler`.
 */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runOnce().then(
    (result) => {
      process.exitCode = result.exitCode;
    },
    (error) => {
      process.stderr.write(`cloudmap bootstrap: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
