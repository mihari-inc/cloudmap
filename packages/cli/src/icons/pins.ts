// SPDX-License-Identifier: MIT

/**
 * `icons.manifest.json` — the checksum manifest of the vendor archives.
 *
 * It is the same arrangement as `tools.manifest.json`, which `cloudmap doctor`
 * reads: one tracked copy at the repository root, copied into the tarball at
 * `prepack`, found by walking up from this module so both the development tree
 * and the published package resolve it.
 *
 * The manifest holds pins, nothing else: for each set, the archive basename, the
 * URL it is downloaded from and the sha256 it must hash to. An empty `sha256` is
 * an honest "not pinned yet" — the fetch then refuses to guess rather than
 * accepting whatever bytes arrive, because silently taking different bytes than
 * the manifest records is how a supply chain goes wrong.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { CliError, describeError } from '../errors.js';
import { EXIT_VALIDATION } from '../usage.js';

/** Basename of the manifest, both the shipped pins and the record left in the cache. */
export const ICONS_MANIFEST = 'icons.manifest.json';

/** Schema string every icons manifest carries. */
export const ICONS_MANIFEST_SCHEMA = 'cloudmap.icons/v1';

/** Shape of a sha256 digest, lower-case hex. */
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** The manifest is not a `cloudmap.icons/v1` document. */
export const E_ICONS_MANIFEST_INVALID = 'E_ICONS_MANIFEST_INVALID';

/** What the manifest pins for one set. */
export interface IconArchivePin {
  readonly id: string;
  /** Basename the archive is cached under. */
  readonly archive?: string;
  /** Where it is downloaded from; empty when this build pins no URL. */
  readonly url?: string;
  /** sha256 the bytes must hash to; empty when the archive is not pinned yet. */
  readonly sha256?: string;
}

/** Shape of `icons.manifest.json`. */
export interface IconsPinManifest {
  readonly schema: string;
  readonly sets: readonly IconArchivePin[];
}

/** Directories searched above this module, nearest first — the doctor convention. */
const MANIFEST_CANDIDATES = ['../', '../../', '../../../', '../../../../'];

/** First existing `icons.manifest.json` above this module, or `undefined`. */
export const findIconsManifest = (from: string | URL = import.meta.url): string | undefined => {
  for (const up of MANIFEST_CANDIDATES) {
    const candidate = fileURLToPath(new URL(`${up}${ICONS_MANIFEST}`, from));
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
};

const invalid = (path: string, why: string): CliError =>
  new CliError(E_ICONS_MANIFEST_INVALID, `${path} is not a ${ICONS_MANIFEST_SCHEMA} manifest: ${why}`, EXIT_VALIDATION);

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

/** Validates one entry; a malformed pin is refused rather than half-read. */
const pinOf = (path: string, value: unknown, index: number): IconArchivePin => {
  if (!isRecord(value)) throw invalid(path, `sets[${String(index)}] is not an object`);
  const { id, archive, url, sha256 } = value;
  if (typeof id !== 'string' || id === '') throw invalid(path, `sets[${String(index)}] has no id`);
  const digest = typeof sha256 === 'string' ? sha256.toLowerCase() : '';
  if (digest !== '' && !SHA256_PATTERN.test(digest)) throw invalid(path, `sets[${String(index)}].sha256 is not 64 hex characters`);
  return Object.freeze({
    id,
    ...(typeof archive === 'string' && archive !== '' ? { archive } : {}),
    ...(typeof url === 'string' && url !== '' ? { url } : {}),
    ...(digest === '' ? {} : { sha256: digest }),
  });
};

/**
 * Reads and validates a manifest.
 *
 * @throws {@link CliError} `E_ICONS_MANIFEST_INVALID` (exit 3) when the document
 * is not JSON, carries another schema, or holds a malformed pin.
 */
export const readIconsManifest = async (path: string): Promise<IconsPinManifest> => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(await readFile(path, 'utf8')) as unknown;
  } catch (cause) {
    throw invalid(path, describeError(cause));
  }
  if (!isRecord(parsed)) throw invalid(path, 'the document is not an object');
  if (parsed.schema !== ICONS_MANIFEST_SCHEMA) throw invalid(path, `schema is ${JSON.stringify(parsed.schema)}`);
  if (!Array.isArray(parsed.sets)) throw invalid(path, 'sets is not an array');
  return Object.freeze({ schema: ICONS_MANIFEST_SCHEMA, sets: Object.freeze(parsed.sets.map((value, index) => pinOf(path, value, index))) });
};

/** The pin for one set, `undefined` when the manifest carries none. */
export const pinFor = (manifest: IconsPinManifest, id: string): IconArchivePin | undefined =>
  manifest.sets.find((pin) => pin.id === id);
