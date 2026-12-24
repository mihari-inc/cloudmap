// SPDX-License-Identifier: MIT

/**
 * The icon cache: where fetched vendor archives live, and the record left beside
 * each one.
 *
 * It follows the configuration convention of the CLI — `~/.config/cloudmap`,
 * overridable with an environment variable — with one subdirectory per set, so
 * vendor artwork sits in the user's own cache and never anywhere near the
 * published packages.
 *
 * Beside the archive the fetch writes an `icons.manifest.json` of its own: the
 * digest of the bytes on disk, where they came from and when. A later run (or a
 * human) can therefore verify what is cached without going back to the vendor.
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { configDirectory } from '../config.js';
import { ICONS_MANIFEST, ICONS_MANIFEST_SCHEMA } from './pins.js';

/** Directory holding the fetched icon sets. */
export const ICONS_DIR_ENV = 'CLOUDMAP_ICONS_DIR';

/** Root of the icon cache: `$CLOUDMAP_ICONS_DIR`, else `<config dir>/icons`. */
export const iconsCacheDirectory = (): string => {
  const override = process.env[ICONS_DIR_ENV];
  return override === undefined || override === '' ? join(configDirectory(), 'icons') : override;
};

/** Directory holding one set inside `root`. */
export const iconSetDirectory = (id: string, root: string = iconsCacheDirectory()): string => join(root, id);

/** Lower-case hex sha256 of some bytes. */
export const sha256Hex = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** What the fetch records beside a cached archive. */
export interface CachedIconArchive {
  readonly schema: string;
  readonly set: string;
  readonly name: string;
  readonly spdx: string;
  readonly license: string;
  readonly termsUrl: string;
  /** Where the bytes came from: a URL, or the path they were read from. */
  readonly source: string;
  readonly archive: string;
  readonly sha256: string;
  readonly bytes: number;
  /** Always true: nothing is ever written without `--accept-terms`. */
  readonly acceptedTerms: boolean;
  readonly fetchedAt: string;
}

/** Fields of a record the caller supplies; the schema and timestamp are ours. */
export type CachedIconArchiveInput = Omit<CachedIconArchive, 'schema' | 'fetchedAt' | 'acceptedTerms'>;

/** Paths written by {@link writeCachedArchive}. */
export interface CachedPaths {
  readonly archive: string;
  readonly manifest: string;
}

/**
 * Writes the verified bytes and the record beside them, creating the directory.
 * Called only after the digest matched: the cache never holds unverified bytes.
 */
export const writeCachedArchive = async (directory: string, record: CachedIconArchiveInput, bytes: Uint8Array): Promise<CachedPaths> => {
  await mkdir(directory, { recursive: true });
  const archive = join(directory, record.archive);
  const manifest = join(directory, ICONS_MANIFEST);
  const document: CachedIconArchive = { schema: ICONS_MANIFEST_SCHEMA, ...record, acceptedTerms: true, fetchedAt: new Date().toISOString() };
  await writeFile(archive, bytes);
  await writeFile(manifest, `${JSON.stringify(document, null, 2)}\n`, 'utf8');
  return { archive, manifest };
};

/** The record of what is cached for a set, `undefined` when nothing is. */
export const readCachedArchive = async (directory: string): Promise<CachedIconArchive | undefined> => {
  try {
    const parsed = JSON.parse(await readFile(join(directory, ICONS_MANIFEST), 'utf8')) as CachedIconArchive;
    return typeof parsed.sha256 === 'string' ? parsed : undefined;
  } catch {
    // An absent or unreadable record means "nothing cached"; listing must not fail for it.
    return undefined;
  }
};
