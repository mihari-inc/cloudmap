// SPDX-License-Identifier: MIT

/**
 * The enrolment exchange: a single-use `(code, stackNonce)` pair traded for an
 * ingest token at `POST …/enrol`.
 *
 * WHY IT EXISTS. A machine that has just been created holds nothing. The
 * obvious way to give it a token — a Terraform input variable, a CloudFormation
 * parameter — writes that token into files the customer keeps: Terraform
 * persists every input in plaintext in tfstate and plan files, and a
 * quick-create link carries its parameters in a query string that lands in
 * browser history, `Referer` headers, corporate proxies, the AWS console's own
 * access logs and CloudTrail. So the deployment carries a code that is worth
 * nothing after one use and nothing after an hour, and the machine trades it
 * for the real credential on its first run, in a request body, over TLS.
 *
 * WHY BOTH HALVES JOIN THE SECRET REGISTER IMMEDIATELY. This is the only route
 * of the ingest API that takes no bearer token, which makes it the easiest one
 * in the product to impersonate: an attacker needs no credential to stand up a
 * server that answers it. `src/secrets.ts` documents the failure it guards —
 * a fatal error is re-thrown out of `execute()` and printed by the dispatcher —
 * so a hostile endpoint that echoes the code it was presented with would make
 * the CLI print a live credential on its way out. The code is registered the
 * instant it is resolved, before a socket is opened, and the token the instant
 * it is parsed, before it is returned to anything.
 *
 * WHY THE SERVER'S OWN TEXT IS NEVER QUOTED. Everywhere else the CLI prints
 * `error.message` verbatim, because everywhere else the server has already
 * proved it holds the token. Here it has proved nothing, and its body is
 * attacker-controlled text that the register cannot help with: a value this
 * process has never seen cannot be masked. Only the HTTP status, and an
 * `error.code` that matches the wire vocabulary's own SHOUTING_SNAKE shape, are
 * repeated — neither can carry a `mih_ingest_` token.
 */
import { CliError, authError } from '../errors.js';
import { registerSecret } from '../secrets.js';
import { normalizeBaseUrl } from './client.js';

/** Environment variable holding the single-use enrolment code. */
export const ENROLMENT_CODE_ENV = 'CLOUDMAP_ENROLMENT_CODE';
/** Environment variable holding the stack nonce minted with that code. */
export const STACK_NONCE_ENV = 'CLOUDMAP_STACK_NONCE';

/** One half of the pair was given without the other. */
export const E_ENROL_PAIR = 'E_ENROL_PAIR';
/** The endpoint refused the exchange: spent, expired, unknown or wrong stack. */
export const E_ENROL_REFUSED = 'E_ENROL_REFUSED';
/** The endpoint answered 200 with something that is not a token. */
export const E_ENROL_RESPONSE = 'E_ENROL_RESPONSE';

/** The two flags, on whichever command accepts them. */
export interface EnrolmentFlags {
  readonly enrolCode?: string | undefined;
  readonly stackNonce?: string | undefined;
}

/** A complete enrolment credential. Neither half is useful alone. */
export interface EnrolmentPair {
  readonly code: string;
  readonly stackNonce: string;
}

/** `error.code` values worth repeating: the wire vocabulary's own shape, nothing else. */
const WIRE_CODE = /^[A-Z][A-Z0-9_]{2,39}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** The `error.code` of a body, when it looks like one and cannot be a credential. */
const safeErrorCode = (body: unknown): string | undefined => {
  if (!isRecord(body) || !isRecord(body.error)) return undefined;
  const { code } = body.error;
  return typeof code === 'string' && WIRE_CODE.test(code) ? code : undefined;
};

/** `token` of an exchange response. */
const tokenOf = (body: unknown): string | undefined =>
  isRecord(body) && typeof body.token === 'string' && body.token !== '' ? body.token : undefined;

/**
 * Reads the pair from the flags, falling back to the environment — which is how
 * a Lambda, a Fargate task or a systemd unit passes it without putting it in a
 * command line.
 *
 * @param flags - the parsed `--enrol-code` / `--stack-nonce`.
 * @returns the pair, or `undefined` when neither half was given.
 * @throws CliError when exactly one half was given: they are one credential.
 */
export const enrolmentPair = (flags: EnrolmentFlags): EnrolmentPair | undefined => {
  const code = (flags.enrolCode ?? process.env[ENROLMENT_CODE_ENV] ?? '').trim();
  const stackNonce = (flags.stackNonce ?? process.env[STACK_NONCE_ENV] ?? '').trim();
  // Registered before anything can be thrown, printed or sent: a code presented
  // with the wrong nonce is still a live code until someone spends it.
  registerSecret(code);
  if (code === '' && stackNonce === '') return undefined;
  if (code === '' || stackNonce === '') {
    throw new CliError(
      E_ENROL_PAIR,
      `--enrol-code and --stack-nonce are one credential and must be given together (or set ${ENROLMENT_CODE_ENV} and ${STACK_NONCE_ENV}); the stack link Mihari generated carries both`,
    );
  }
  return { code, stackNonce };
};

/**
 * Trades the pair for an ingest token.
 *
 * @param baseUrl - the ingest base URL, `…/v1/ingest/cloudmap`.
 * @param pair - the code and the nonce minted with it.
 * @returns the ingest token, already registered as a secret.
 * @throws CliError (exit 4) when the endpoint refuses or answers no token.
 */
export const exchangeEnrolmentCode = async (baseUrl: string, pair: EnrolmentPair): Promise<string> => {
  registerSecret(pair.code);
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/enrol`, {
    method: 'POST',
    // No `authorization` header: the caller has nothing to authenticate with,
    // which is the entire reason this route exists.
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ code: pair.code, stackNonce: pair.stackNonce }),
  });
  const text = await response.text();
  let body: unknown;
  try {
    body = JSON.parse(text) as unknown;
  } catch {
    body = undefined;
  }

  if (response.status !== 200) {
    const code = safeErrorCode(body);
    throw authError(
      E_ENROL_REFUSED,
      `the enrol endpoint refused the exchange (HTTP ${String(response.status)}${code === undefined ? '' : `, ${code}`}). An enrolment code is single-use and expires an hour after it is minted: generate a new stack link from the Install page. The endpoint's own message is not repeated — this route is unauthenticated, so its text is not trustworthy.`,
    );
  }

  const token = tokenOf(body);
  if (token === undefined) {
    throw authError(E_ENROL_RESPONSE, 'the enrol endpoint answered 200 with no token; nothing was enrolled');
  }
  // Registered before it is returned, so no later failure can print it.
  registerSecret(token);
  return token;
};
