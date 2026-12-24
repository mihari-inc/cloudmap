// SPDX-License-Identifier: MIT

/**
 * User configuration, loaded with c12 from `~/.config/cloudmap/config.json`
 * (override the directory with `CLOUDMAP_CONFIG_DIR`).
 *
 * It holds named **contexts** — an ingest URL and the path of a token file —
 * so `push --context prod` needs no flag carrying a URL and no token in the
 * environment. A context never holds a token or a key **value**, only the path
 * of a file holding one.
 */
import { homedir } from 'node:os';
import { join } from 'node:path';

import { loadConfig } from 'c12';

/** Directory holding `config.json`. */
export const CONFIG_DIR_ENV = 'CLOUDMAP_CONFIG_DIR';
/** Basename c12 resolves (`config.json`, `config.yaml`, …). */
export const CONFIG_FILE = 'config';

/** One named endpoint. */
export interface CloudmapContext {
  readonly name: string;
  /** Ingest base URL, e.g. `https://example.invalid/v1/ingest/cloudmap`. */
  readonly url?: string;
  /** Path of a file holding the ingest token — never the token itself. */
  readonly tokenFile?: string;
  /** Environment variable holding the signing seed, when it is not the default. */
  readonly keyEnv?: string;
  /** Path of a file holding the base64 signing seed — never the seed itself. */
  readonly keyFile?: string;
}

/** Shape of `config.json`. */
export interface CloudmapConfig {
  readonly contexts?: readonly CloudmapContext[];
  readonly defaultContext?: string;
}

/** Directory the configuration is read from. */
export const configDirectory = (): string => process.env[CONFIG_DIR_ENV] ?? join(homedir(), '.config', 'cloudmap');

/** Loads the configuration; an absent file is an empty configuration, not an error. */
export const loadCloudmapConfig = async (): Promise<CloudmapConfig> => {
  const { config } = await loadConfig<CloudmapConfig>({
    name: 'cloudmap',
    cwd: configDirectory(),
    configFile: CONFIG_FILE,
    rcFile: false,
    globalRc: false,
    packageJson: false,
    dotenv: false,
  });
  return config ?? {};
};

/**
 * The named context, the default one when `name` is undefined, or `undefined`
 * when neither is configured.
 */
export const selectContext = (config: CloudmapConfig, name?: string): CloudmapContext | undefined => {
  const wanted = name ?? config.defaultContext;
  if (wanted === undefined) return undefined;
  return (config.contexts ?? []).find((context) => context.name === wanted);
};
