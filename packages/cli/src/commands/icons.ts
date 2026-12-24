// SPDX-License-Identifier: MIT

/**
 * `cloudmap icons fetch <aws|azure|gcp> --accept-terms` — vendor artwork, on the
 * user's machine, by the user's decision.
 *
 * Why a command and not a dependency: the official AWS, Azure and Google Cloud
 * architecture icon sets are not open source. The npm packaging of one of them
 * may be MIT, but the artwork inside it is under the vendor's own terms
 * (`NOASSERTION`), and the Azure and Google Cloud archives are outright
 * proprietary. The open-source distribution therefore ships none of it — a test
 * asserts there is zero vendor artwork inside `@mihari/cloudmap` — so whoever
 * wants vendor icons fetches them here, having acknowledged whose terms they are
 * accepting and where to read them.
 *
 * Three properties make that safe rather than merely convenient:
 *
 * - it refuses without `--accept-terms`, and the refusal names the terms and the
 *   page they are published on, so nobody accepts a licence they never saw;
 * - every byte is checked against a sha256 pin (`icons.manifest.json`, or
 *   `--sha256`) before anything is written, and a mismatch aborts naming the
 *   file and both digests — accepting different bytes than the manifest records
 *   is exactly how a supply chain goes wrong;
 * - nothing lands in the package: the archive goes to the icon cache under
 *   `~/.config/cloudmap`, and `registerVendorIcons()` in the engine is what turns
 *   it into icons at runtime.
 *
 * `cloudmap icons list` and `cloudmap icons attribution` touch no network at all.
 */
import { readFile } from 'node:fs/promises';

import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import type { CliCommand } from '../command.js';
import { CliError } from '../errors.js';
import type { CliIo } from '../io.js';
import { line, note } from '../io.js';
import { ICON_SET_IDS, VENDOR_ICON_SETS, iconSet, termsNotice, vendorIconAttributions } from '../icons/sets.js';
import type { VendorIconSetSpec } from '../icons/sets.js';
import { ICONS_MANIFEST, SHA256_PATTERN, findIconsManifest, pinFor, readIconsManifest } from '../icons/pins.js';
import type { IconArchivePin } from '../icons/pins.js';
import { iconSetDirectory, iconsCacheDirectory, readCachedArchive, sha256Hex, writeCachedArchive } from '../icons/store.js';
import { EXIT_OK, EXIT_VALIDATION } from '../usage.js';

/** No subcommand, or one this build does not have. */
export const E_ICONS_SUBCOMMAND = 'E_ICONS_SUBCOMMAND';
/** The positional names no icon set this build can fetch. */
export const E_ICONS_SET_UNKNOWN = 'E_ICONS_SET_UNKNOWN';
/** `--accept-terms` was not passed: the vendor's terms have not been acknowledged. */
export const E_ICONS_TERMS_NOT_ACCEPTED = 'E_ICONS_TERMS_NOT_ACCEPTED';
/** Neither the manifest nor `--sha256` pins the bytes, so there is nothing to verify against. */
export const E_ICONS_UNPINNED = 'E_ICONS_UNPINNED';
/** Neither `--from` nor a URL says where the archive comes from. */
export const E_ICONS_NO_SOURCE = 'E_ICONS_NO_SOURCE';
/** A plaintext URL that is not the loopback interface. */
export const E_ICONS_URL_INSECURE = 'E_ICONS_URL_INSECURE';
/** The download failed, or the server answered with a status that is not 2xx. */
export const E_ICONS_DOWNLOAD = 'E_ICONS_DOWNLOAD';
/** The bytes do not hash to the pinned digest: nothing is written. */
export const E_ICONS_CHECKSUM = 'E_ICONS_CHECKSUM';
/** `--format` is not one of the documented values. */
export const E_ICONS_FORMAT = 'E_ICONS_FORMAT';

/** The verbs of this command, in the order the help lists them. */
export const ICONS_SUBCOMMANDS: readonly string[] = Object.freeze(['fetch', 'list', 'attribution']);

/** Serialisations of `icons attribution`. */
export const ATTRIBUTION_FORMATS: readonly string[] = Object.freeze(['text', 'json']);

/** Hosts a plaintext `http://` URL may name: a local mirror, never the open network. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['127.0.0.1', '::1', '[::1]', 'localhost']);

const meta = { name: 'icons', description: 'Fetch a vendor icon set onto this machine, under the vendor’s own terms' };

const args = {
  // Optional to the parser, required by `execute`: citty's own "missing positional"
  // message would name the argument without ever naming the verbs it accepts.
  subcommand: { type: 'positional', required: false, description: `What to do (${ICONS_SUBCOMMANDS.join('|')})`, valueHint: ICONS_SUBCOMMANDS.join('|') },
  set: { type: 'positional', required: false, description: `Icon set (${ICON_SET_IDS.join('|')})`, valueHint: ICON_SET_IDS.join('|') },
  'accept-terms': { type: 'boolean', default: false, description: 'Acknowledge the vendor terms named in the refusal; required by fetch' },
  from: { type: 'string', description: 'Read the archive from this local file instead of downloading it' },
  url: { type: 'string', description: `Download from this URL instead of the one ${ICONS_MANIFEST} pins` },
  sha256: { type: 'string', description: 'Digest the bytes must hash to, when the manifest pins none' },
  manifest: { type: 'string', description: `Read the pins from this ${ICONS_MANIFEST} instead of the shipped one` },
  'cache-dir': { type: 'string', description: 'Cache root (default: $CLOUDMAP_ICONS_DIR, else ~/.config/cloudmap/icons)' },
  format: { type: 'string', description: `attribution: ${ATTRIBUTION_FORMATS.join('|')}` },
} satisfies ArgsDef;

type Parsed = ReturnType<typeof parseArgs<typeof args>>;

/** The set named by the positional; refuses anything else by name. */
const requireSet = (id: string): VendorIconSetSpec => {
  const set = iconSet(id);
  if (set === undefined) {
    throw new CliError(E_ICONS_SET_UNKNOWN, `no icon set "${id}" in this build; available: ${ICON_SET_IDS.join(', ')}`);
  }
  return set;
};

/** Where the bytes came from, and the label every message names them by. */
interface ArchiveOrigin {
  readonly label: string;
  readonly bytes: Uint8Array;
}

/** A URL is fetchable when it is HTTPS, or HTTP on the loopback interface (a local mirror). */
const assertFetchable = (href: string): URL => {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    throw new CliError(E_ICONS_DOWNLOAD, `"${href}" is not a URL; pass --from <file> to read an archive you already downloaded`);
  }
  if (url.protocol === 'https:') return url;
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return url;
  throw new CliError(E_ICONS_URL_INSECURE, `refusing to download vendor artwork over ${url.protocol}//${url.host}; use https, or a loopback mirror`);
};

/** Downloads the archive, or reads it from `--from`; never both, never neither. */
const readArchive = async (parsed: Parsed, set: VendorIconSetSpec, pin: IconArchivePin | undefined): Promise<ArchiveOrigin> => {
  const from = parsed.from ?? '';
  if (from !== '') return { label: from, bytes: new Uint8Array(await readFile(from)) };

  const href = parsed.url ?? pin?.url ?? '';
  if (href === '') {
    throw new CliError(
      E_ICONS_NO_SOURCE,
      `${ICONS_MANIFEST} pins no download URL for ${set.id}; download ${set.name} from ${set.source} and pass --from <file>, or pass --url <href>`,
    );
  }
  const url = assertFetchable(href);
  const response = await fetch(url, { headers: { accept: 'application/octet-stream' } });
  if (!response.ok) throw new CliError(E_ICONS_DOWNLOAD, `${url.href} answered ${String(response.status)} ${response.statusText}`);
  return { label: url.href, bytes: new Uint8Array(await response.arrayBuffer()) };
};

/** What the run verifies against, and who pinned it. */
interface Expectation {
  readonly digest: string;
  readonly pinnedBy: string;
}

/**
 * The digest the bytes must hash to: `--sha256` wins over the manifest, and
 * having neither is a refusal rather than a shrug — there is no "trust whatever
 * arrives" path in this command.
 */
const expectation = (parsed: Parsed, set: VendorIconSetSpec, pin: IconArchivePin | undefined, manifestPath: string | undefined): Expectation => {
  const flag = (parsed.sha256 ?? '').toLowerCase();
  if (flag !== '') {
    if (!SHA256_PATTERN.test(flag)) throw new CliError(E_ICONS_UNPINNED, `--sha256 "${parsed.sha256 ?? ''}" is not 64 hex characters`);
    return { digest: flag, pinnedBy: '--sha256' };
  }
  const pinned = pin?.sha256 ?? '';
  if (pinned !== '') return { digest: pinned, pinnedBy: manifestPath ?? ICONS_MANIFEST };
  throw new CliError(
    E_ICONS_UNPINNED,
    `${manifestPath ?? ICONS_MANIFEST} pins no sha256 for ${set.id}; verify the archive published at ${set.source} yourself and pass --sha256 <64 hex>`,
  );
};

/** What a user does with the archive once it is cached; the engine does the rest. */
const nextSteps = (set: VendorIconSetSpec, io: CliIo): void => {
  note(io, 'This artwork is not part of the open-source distribution of cloudmap, is not redistributed by it, and stays outside the published packages.');
  note(io, `${set.name} © ${set.vendor} — ${set.license} (${set.spdx}), ${set.termsUrl}`);
  if (set.notes !== undefined) note(io, set.notes);
  note(io, 'Unpack it where you like, then register the symbols at runtime with registerVendorIcons() from @mihari/cloudmap/icons.');
  if (set.package !== undefined) {
    note(io, `${set.package}@${set.packageVersion ?? ''} packages the same artwork as an optional peer: its packaging is MIT, the artwork is not.`);
  }
};

const runFetch = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const set = requireSet(parsed.set ?? '');

  // Refused before anything is read, downloaded or created: a user who has not
  // accepted the terms must not even leave a directory behind.
  if (parsed['accept-terms'] !== true) {
    throw new CliError(E_ICONS_TERMS_NOT_ACCEPTED, termsNotice(set).join('\n'));
  }

  const manifestPath = parsed.manifest ?? findIconsManifest();
  const manifest = manifestPath === undefined ? undefined : await readIconsManifest(manifestPath);
  const pin = manifest === undefined ? undefined : pinFor(manifest, set.id);
  const expected = expectation(parsed, set, pin, manifestPath);

  const origin = await readArchive(parsed, set, pin);
  const actual = sha256Hex(origin.bytes);
  if (actual !== expected.digest) {
    throw new CliError(
      E_ICONS_CHECKSUM,
      `checksum mismatch for ${origin.label}: ${expected.pinnedBy} pins ${expected.digest}, those bytes hash to ${actual}. Nothing was written.`,
      EXIT_VALIDATION,
    );
  }

  const directory = iconSetDirectory(set.id, parsed['cache-dir'] ?? iconsCacheDirectory());
  const written = await writeCachedArchive(
    directory,
    {
      set: set.id,
      name: set.name,
      spdx: set.spdx,
      license: set.license,
      termsUrl: set.termsUrl,
      source: origin.label,
      archive: pin?.archive ?? set.archive,
      sha256: actual,
      bytes: origin.bytes.byteLength,
    },
    origin.bytes,
  );

  line(io, written.archive);
  note(io, `Verified sha256 ${actual} (${String(origin.bytes.byteLength)} bytes) and recorded it in ${written.manifest}.`);
  nextSteps(set, io);
  return EXIT_OK;
};

const row = (label: string, value: string, comment: string): string => `  ${label.padEnd(8)} ${value.padEnd(34)} ${comment}`;

const runList = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const root = parsed['cache-dir'] ?? iconsCacheDirectory();
  line(io, `cache directory: ${root}`);
  line(io, '');
  for (const set of VENDOR_ICON_SETS) {
    const cached = await readCachedArchive(iconSetDirectory(set.id, root));
    const state = cached === undefined ? 'not fetched' : `cached ${cached.sha256.slice(0, 12)}…`;
    line(io, row(set.id, set.name, state));
    line(io, row('', `${set.license} (${set.spdx})`, set.termsUrl));
  }
  line(io, '');
  line(io, 'No artwork ships with cloudmap. "cloudmap icons fetch <set> --accept-terms" fetches one, under that vendor’s terms.');
  return EXIT_OK;
};

const runAttribution = async (parsed: Parsed, io: CliIo): Promise<number> => {
  const format = parsed.format ?? 'text';
  if (!ATTRIBUTION_FORMATS.includes(format)) {
    throw new CliError(E_ICONS_FORMAT, `unknown --format "${format}"; use ${ATTRIBUTION_FORMATS.join(', ')}`);
  }
  const attributions = vendorIconAttributions();
  if (format === 'json') {
    line(io, JSON.stringify(attributions, null, 2));
    return await Promise.resolve(EXIT_OK);
  }
  for (const entry of attributions) {
    line(io, `${entry.name} © ${entry.vendor}`);
    line(io, `  ${entry.license} (${entry.spdx})`);
    line(io, `  ${entry.source}`);
    line(io, `  terms: ${entry.termsUrl}`);
    if (entry.notes !== undefined) line(io, `  ${entry.notes}`);
  }
  return await Promise.resolve(EXIT_OK);
};

const RUNNERS: Readonly<Record<string, (parsed: Parsed, io: CliIo) => Promise<number>>> = Object.freeze({
  fetch: runFetch,
  list: runList,
  attribution: runAttribution,
});

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const runner = RUNNERS[parsed.subcommand ?? ''];
  if (runner === undefined) {
    throw new CliError(E_ICONS_SUBCOMMAND, `unknown icons subcommand "${parsed.subcommand ?? ''}"; use ${ICONS_SUBCOMMANDS.join(', ')}`);
  }
  return await runner(parsed, io);
};

/** The `icons` command. */
export const command: CliCommand = { meta, args, execute };
