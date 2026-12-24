// SPDX-License-Identifier: MIT

/**
 * A deterministic zip writer, used to build the published Lambda artefact.
 *
 * WHY NOT `zip`, OR `archive_file`, OR A LIBRARY. The digest of this archive is
 * printed in the release notes as something anyone may re-derive, so the bytes
 * have to be a function of the tree alone. `zip(1)` is not on every machine and
 * orders entries by directory traversal; Terraform's `archive_file` is fine for
 * a local apply but is not what CI runs; a dependency would have to earn its
 * place in a repository whose licence policy is deliberately narrow. Sixty
 * lines of well-understood format do the job with nothing but `node:zlib`.
 *
 * WHAT MAKES IT DETERMINISTIC.
 *  - entries sorted by their archive path, byte-wise;
 *  - every timestamp flattened to the DOS epoch, 1980-01-01 00:00:00, because
 *    the format cannot express a zero and a build time would change the digest
 *    on every run;
 *  - permissions normalised to 0644, or 0755 when the owner-execute bit is set;
 *  - no directory entries, no extra fields, no archive comment, no data
 *    descriptors: nothing that carries a build machine's state.
 *
 * Deflate output is a function of the zlib version, so two builds on different
 * runner images can differ. The digest we publish is of the bytes we uploaded,
 * which is what a downloader verifies; a rebuild matches when it runs the same
 * Node. That caveat is stated in `PUBLISHING.md` rather than papered over.
 *
 * SYMLINKS ARE DROPPED, NOT FOLLOWED. npm links every package binary into
 * `node_modules/.bin`, and a symlink inside a zip is either a portability trap
 * or, followed, a second copy of a file already in the archive. A Lambda
 * resolves `index.handler` and never runs a package binary.
 */
import { crc32, deflateRawSync } from 'node:zlib';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** 1980-01-01, the earliest instant the MS-DOS timestamp of the format can hold. */
const DOS_EPOCH_DATE = 0x0021;
const DOS_EPOCH_TIME = 0x0000;

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL_DIRECTORY = 0x06054b50;

/** 2.0: the version that introduced deflate. Nothing here needs more. */
const VERSION_NEEDED = 20;
/** High byte 3 marks a UNIX creator, which is what makes the mode bits meaningful. */
const VERSION_MADE_BY = (3 << 8) | VERSION_NEEDED;

const METHOD_STORE = 0;
const METHOD_DEFLATE = 8;

/**
 * @typedef {object} ZipEntry
 * @property {string} name archive path, posix separators, no leading slash
 * @property {Buffer} data
 * @property {number} mode UNIX mode; only the owner-execute bit is read
 */

/**
 * Every regular file under `dir`, sorted, with symlinks and npm's `.bin` shims
 * left out.
 *
 * @param {string} dir
 * @returns {ZipEntry[]}
 */
export const collectEntries = (dir) => {
  /** @type {ZipEntry[]} */
  const entries = [];
  const walk = (absolute, prefix) => {
    for (const child of readdirSync(absolute, { withFileTypes: true })) {
      const name = prefix === '' ? child.name : `${prefix}/${child.name}`;
      if (child.isSymbolicLink()) continue;
      if (child.isDirectory()) {
        if (child.name === '.bin') continue;
        walk(join(absolute, child.name), name);
        continue;
      }
      if (!child.isFile()) continue;
      entries.push({ name, data: readFileSync(join(absolute, child.name)), mode: lstatSync(join(absolute, child.name)).mode });
    }
  };
  walk(dir, '');
  return entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
};

/**
 * Compresses when it helps. A stored entry is both smaller and steadier than a
 * deflate stream that grew the payload, which happens on tiny and already
 * compressed files.
 *
 * @param {Buffer} data
 * @returns {{ method: number, body: Buffer }}
 */
const compress = (data) => {
  if (data.length === 0) return { method: METHOD_STORE, body: data };
  const deflated = deflateRawSync(data, { level: 9 });
  return deflated.length < data.length ? { method: METHOD_DEFLATE, body: deflated } : { method: METHOD_STORE, body: data };
};

/**
 * External attributes of a central-directory record: the UNIX mode in the high
 * half, normalised so a build machine's umask cannot reach the digest.
 *
 * @param {number} mode
 * @returns {number}
 */
const externalAttributes = (mode) => {
  const permissions = (mode & 0o100) === 0 ? 0o644 : 0o755;
  return ((0o100000 | permissions) << 16) >>> 0;
};

/**
 * Serialises `entries` as a zip archive.
 *
 * @param {readonly ZipEntry[]} entries
 * @returns {Buffer}
 */
export const zipBytes = (entries) => {
  /** @type {Buffer[]} */
  const parts = [];
  /** @type {Buffer[]} */
  const directory = [];
  let offset = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const { method, body } = compress(entry.data);
    const checksum = crc32(entry.data) >>> 0;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL_HEADER, 0);
    local.writeUInt16LE(VERSION_NEEDED, 4);
    local.writeUInt16LE(0, 6); // flags: no encryption, no data descriptor, no UTF-8 bit needed for ASCII paths
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(DOS_EPOCH_TIME, 10);
    local.writeUInt16LE(DOS_EPOCH_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL_HEADER, 0);
    central.writeUInt16LE(VERSION_MADE_BY, 4);
    central.writeUInt16LE(VERSION_NEEDED, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(DOS_EPOCH_TIME, 12);
    central.writeUInt16LE(DOS_EPOCH_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(entry.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk number
    central.writeUInt16LE(0, 36); // internal attributes
    central.writeUInt32LE(externalAttributes(entry.mode), 38);
    central.writeUInt32LE(offset, 42);

    parts.push(local, name, body);
    directory.push(central, name);
    offset += local.length + name.length + body.length;
  }

  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END_OF_CENTRAL_DIRECTORY, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  return Buffer.concat([...parts, directoryBytes, end]);
};
