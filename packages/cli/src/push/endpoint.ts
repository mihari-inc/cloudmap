// SPDX-License-Identifier: MIT

/**
 * Where a push goes and what it authenticates with.
 *
 * `push` and `agent` accept the same three ways of naming an endpoint — an
 * explicit `--url`, a named `--context` from `~/.config/cloudmap/config.json`,
 * or `$CLOUDMAP_INGEST_URL` — and the same ways of finding the token. The rule
 * that matters is the one this module makes structural: the token is read from
 * the environment, a file or stdin, never from a command-line value.
 */
import { CliError } from '../errors.js';
import { configDirectory, loadCloudmapConfig, selectContext } from '../config.js';
import type { CloudmapContext } from '../config.js';
import { TOKEN_ENV_DEFAULT, findToken, resolveToken } from './credentials.js';
import { enrolmentPair, exchangeEnrolmentCode } from './enrol.js';
import type { EnrolmentFlags } from './enrol.js';

/** No ingest URL was given. */
export const E_PUSH_URL = 'E_PUSH_URL';
/** `--context` names no configured context. */
export const E_PUSH_CONTEXT = 'E_PUSH_CONTEXT';

/** Environment variable holding the ingest URL. */
export const URL_ENV = 'CLOUDMAP_INGEST_URL';

/** The flags both commands share. */
export interface EndpointFlags extends EnrolmentFlags {
  readonly url?: string | undefined;
  readonly context?: string | undefined;
  readonly tokenEnv?: string | undefined;
  readonly tokenFile?: string | undefined;
  readonly tokenStdin?: boolean | undefined;
}

/** A resolved endpoint. */
export interface Endpoint {
  readonly baseUrl: string;
  readonly token: string;
  /** `true` when the token came from an enrolment exchange rather than a variable. */
  readonly enrolled: boolean;
  /** The context the values came from, when one was used. */
  readonly context?: CloudmapContext | undefined;
}

/**
 * Merges the configuration file with the flags and the environment.
 *
 * @param flags - the command-line flags.
 * @returns the base URL, the token and the context they came from.
 * @throws CliError when no URL can be found, or `--context` names nothing.
 */
export const resolveEndpoint = async (flags: EndpointFlags): Promise<Endpoint> => {
  const config = await loadCloudmapConfig();
  const context = selectContext(config, flags.context);
  if (flags.context !== undefined && context === undefined) {
    throw new CliError(E_PUSH_CONTEXT, `no context "${flags.context}" in ${configDirectory()}/config.json`);
  }

  const baseUrl = flags.url ?? context?.url ?? process.env[URL_ENV] ?? '';
  if (baseUrl === '') throw new CliError(E_PUSH_URL, `no ingest URL: pass --url, use --context, or set ${URL_ENV}`);

  // Validated before a socket is opened: half a pair is a configuration mistake
  // that must not cost the customer their one live enrolment code.
  const pair = enrolmentPair(flags);
  const sources = {
    tokenEnv: flags.tokenEnv ?? TOKEN_ENV_DEFAULT,
    tokenFile: flags.tokenFile ?? context?.tokenFile,
    tokenStdin: flags.tokenStdin,
  };

  const rest = context === undefined ? {} : { context };
  // No pair: the token is mandatory and its absence is fatal, exactly as before.
  if (pair === undefined) return { baseUrl, token: await resolveToken(sources), enrolled: false, ...rest };

  // A CONFIGURED TOKEN ALWAYS WINS. A code is single-use and expires in an hour;
  // a re-deploy that still holds its token must not spend the one credential a
  // real re-enrolment would need. Enrolling is the fallback, never the default.
  const configured = await findToken(sources);
  if (configured !== '') return { baseUrl, token: configured, enrolled: false, ...rest };

  return { baseUrl, token: await exchangeEnrolmentCode(baseUrl, pair), enrolled: true, ...rest };
};
