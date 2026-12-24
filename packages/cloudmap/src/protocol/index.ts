// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/protocol` — the `cloudmap.snapshot/v1` wire contract: envelope and
 * control messages, signed headers, chunking + gzip, Ed25519 sign/verify, sequence
 * numbers, key fingerprints, the config / error responses and the ingest guard that
 * keeps drawn data out of an observed inventory.
 *
 * Universal: WebCrypto + Compression Streams only (Node ≥ 22.13, Workers, Deno, Bun,
 * browsers). Never imported by `./view`. Normative text: `docs/protocol/snapshot-v1.md`.
 */
export { CloudmapError, isCloudmapError } from '../errors.js';
export * from './envelope.js';
export * from './chunk.js';
export * from './ingest-guard.js';
export * from './sign.js';
export * from './verify.js';
export * from './seq.js';
export * from './config.js';
export * from './fingerprint.js';
export * from './schema.js';
