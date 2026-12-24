// SPDX-License-Identifier: MIT

/**
 * Chunking and gzip of envelope bodies. Caps (normative): ≤ 8 MB canonical JSON and
 * ≤ 20 000 resources per chunk, ≤ 10 MB compressed on the wire. Control messages are
 * never chunked nor compressed — this module only ever sees envelopes.
 *
 * gzip uses the universal `CompressionStream` / `DecompressionStream`; `node:zlib` is
 * loaded dynamically only when those streams are missing at runtime.
 */
import { CloudmapError } from '../errors.js';
import { canonicalJson } from '../model/ids.js';
import { GZIP_MAGIC, serializeEnvelope } from './envelope.js';
import type { ChunkPosition, Envelope, SignedHeaders } from './envelope.js';

const MIB = 1024 * 1024;
/** Canonical JSON bytes per chunk. */
export const MAX_CHUNK_BYTES = 8 * MIB;
/** Resources per chunk. */
export const MAX_CHUNK_RESOURCES = 20_000;
/** Compressed bytes per chunk (transport cap a server enforces before reading). */
export const MAX_COMPRESSED_CHUNK_BYTES = 10 * MIB;
/** Default inflation bound a server applies (a 10 MB gzip bomb stays a blob). */
export const DEFAULT_MAX_INFLATED_BYTES = 64 * MIB;

export const E_CHUNK_TOO_LARGE = 'E_CHUNK_TOO_LARGE';
export const E_CHUNK_TOO_MANY_RESOURCES = 'E_CHUNK_TOO_MANY_RESOURCES';
export const E_CHUNK_ITEM_TOO_LARGE = 'E_CHUNK_ITEM_TOO_LARGE';
export const E_CHUNK_MISMATCH = 'E_CHUNK_MISMATCH';
export const E_INFLATED_TOO_LARGE = 'E_INFLATED_TOO_LARGE';
export const E_NOT_GZIP = 'E_NOT_GZIP';
export const E_GUNZIP_FAILED = 'E_GUNZIP_FAILED';

/** Per-chunk caps; defaults are the normative ones. */
export interface ChunkLimits {
  readonly maxBytes: number;
  readonly maxResources: number;
}
export const DEFAULT_CHUNK_LIMITS: ChunkLimits = Object.freeze({ maxBytes: MAX_CHUNK_BYTES, maxResources: MAX_CHUNK_RESOURCES });

/** One chunk ready to be gzipped, signed and sent. */
export interface EnvelopeChunk extends ChunkPosition {
  readonly envelope: Envelope;
  /** Plain canonical JSON of `envelope` (gzip these bytes for the wire). */
  readonly bytes: Uint8Array;
}

type ArrayField = 'resources' | 'relationships' | 'deleted';
const ARRAY_FIELDS: readonly ArrayField[] = ['resources', 'relationships', 'deleted'];
const COMMA_BYTES = 1;

interface Item {
  readonly field: ArrayField;
  readonly value: unknown;
  readonly bytes: number;
}
interface Group {
  readonly items: readonly Item[];
  readonly bytes: number;
  readonly resources: number;
}

const encoder = new TextEncoder();
const utf8Length = (text: string): number => encoder.encode(text).byteLength;

/** The envelope with its three arrays emptied — repeated verbatim in every chunk. */
const headOf = (envelope: Envelope): Envelope => ({ ...envelope, resources: [], relationships: [], deleted: [] });

const itemsOf = (envelope: Envelope): readonly Item[] =>
  ARRAY_FIELDS.flatMap((field) => envelope[field].map((value): Item => ({ field, value, bytes: utf8Length(canonicalJson(value)) })));

/** Exact byte cost of appending `item` to a group (a comma when its array is non-empty). */
const costOf = (group: Group, item: Item): number =>
  item.bytes + (group.items.some((existing) => existing.field === item.field) ? COMMA_BYTES : 0);

const groupItems = (items: readonly Item[], baseBytes: number, limits: ChunkLimits): readonly Group[] => {
  const empty: Group = { items: [], bytes: baseBytes, resources: 0 };
  const groups: Group[] = [];
  let current = empty;
  for (const item of items) {
    if (baseBytes + item.bytes > limits.maxBytes) {
      throw new CloudmapError(E_CHUNK_ITEM_TOO_LARGE, `A single ${item.field} entry (${item.bytes} bytes) exceeds the ${limits.maxBytes}-byte chunk cap`);
    }
    const isResource = item.field === 'resources';
    const fits = current.bytes + costOf(current, item) <= limits.maxBytes && (!isResource || current.resources < limits.maxResources);
    if (!fits) {
      groups.push(current);
      current = empty;
    }
    current = { items: [...current.items, item], bytes: current.bytes + costOf(current, item), resources: current.resources + (isResource ? 1 : 0) };
  }
  return [...groups, current];
};

const envelopeOf = (head: Envelope, group: Group): Envelope => ({
  ...head,
  resources: group.items.filter((i) => i.field === 'resources').map((i) => i.value as Envelope['resources'][number]),
  relationships: group.items.filter((i) => i.field === 'relationships').map((i) => i.value as Envelope['relationships'][number]),
  deleted: group.items.filter((i) => i.field === 'deleted').map((i) => i.value as Envelope['deleted'][number]),
});

/**
 * Splits an envelope into chunks that each repeat the head (agent, scope, seq, kind,
 * observedAt, ref, coverage, stats) and carry a slice of `resources`, `relationships`
 * and `deleted`, in order, within `limits`. Always returns at least one chunk; never
 * mutates its input. Throws `E_CHUNK_ITEM_TOO_LARGE` when one entry alone exceeds the cap.
 */
export const chunkEnvelope = (envelope: Envelope, limits: ChunkLimits = DEFAULT_CHUNK_LIMITS): readonly EnvelopeChunk[] => {
  const head = headOf(envelope);
  const groups = groupItems(itemsOf(envelope), serializeEnvelope(head).byteLength, limits);
  return groups.map((group, index) => {
    const chunk = envelopeOf(head, group);
    const bytes = serializeEnvelope(chunk);
    if (bytes.byteLength > limits.maxBytes) {
      throw new CloudmapError(E_CHUNK_TOO_LARGE, `Chunk ${index} serialised to ${bytes.byteLength} bytes, above ${limits.maxBytes}`);
    }
    return { index, total: groups.length, envelope: chunk, bytes };
  });
};

/** Worker-side re-check of one received chunk against the caps. */
export const assertChunkLimits = (envelope: Envelope, limits: ChunkLimits = DEFAULT_CHUNK_LIMITS): void => {
  if (envelope.resources.length > limits.maxResources) {
    throw new CloudmapError(E_CHUNK_TOO_MANY_RESOURCES, `${envelope.resources.length} resources in one chunk; the cap is ${limits.maxResources}`);
  }
  const size = serializeEnvelope(envelope).byteLength;
  if (size > limits.maxBytes) throw new CloudmapError(E_CHUNK_TOO_LARGE, `Chunk is ${size} bytes; the cap is ${limits.maxBytes}`);
};

/** Reassembles the chunks of one seq; throws `E_CHUNK_MISMATCH` when heads differ or nothing was given. */
export const mergeChunks = (chunks: readonly Envelope[]): Envelope => {
  const [first, ...rest] = chunks;
  if (first === undefined) throw new CloudmapError(E_CHUNK_MISMATCH, 'No chunks to merge');
  const head = canonicalJson(headOf(first));
  const drift = rest.findIndex((c) => canonicalJson(headOf(c)) !== head);
  if (drift !== -1) throw new CloudmapError(E_CHUNK_MISMATCH, `Chunk ${drift + 1} carries a different envelope head than chunk 0`);
  return {
    ...headOf(first),
    resources: chunks.flatMap((c) => c.resources),
    relationships: chunks.flatMap((c) => c.relationships),
    deleted: chunks.flatMap((c) => c.deleted),
  };
};

/** Stamps a chunk position onto the shared headers of a push. */
export const chunkHeaders = (base: Omit<SignedHeaders, 'chunk'>, position: ChunkPosition): SignedHeaders => ({
  ...base,
  chunk: { index: position.index, total: position.total },
});

/** `true` when the bytes start with the gzip magic `1f 8b`. */
export const isGzip = (bytes: Uint8Array): boolean => bytes[0] === GZIP_MAGIC[0] && bytes[1] === GZIP_MAGIC[1];

/** Options of {@link gunzip}. */
export interface GunzipOptions {
  /** Inflation bound; exceeding it throws `E_INFLATED_TOO_LARGE`. */
  readonly maxOutputBytes?: number;
}

const hasCompressionStreams = (): boolean =>
  typeof globalThis.CompressionStream === 'function' && typeof globalThis.DecompressionStream === 'function';

const loadZlib = async (): Promise<typeof import('node:zlib')> => {
  const specifier = 'node:zlib';
  return (await import(specifier)) as typeof import('node:zlib');
};

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array<ArrayBuffer>> =>
  new ReadableStream<Uint8Array<ArrayBuffer>>({
    start: (controller) => {
      controller.enqueue(new Uint8Array(bytes));
      controller.close();
    },
  });

const concat = (parts: readonly Uint8Array[], total: number): Uint8Array =>
  parts.reduce<{ out: Uint8Array; offset: number }>(
    (acc, part) => {
      acc.out.set(part, acc.offset);
      return { out: acc.out, offset: acc.offset + part.byteLength };
    },
    { out: new Uint8Array(total), offset: 0 },
  ).out;

const readBounded = async (stream: ReadableStream<Uint8Array<ArrayBuffer>>, maxBytes: number): Promise<Uint8Array> => {
  const reader = stream.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return concat(parts, total);
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new CloudmapError(E_INFLATED_TOO_LARGE, `Inflated body exceeds ${maxBytes} bytes`);
    }
    parts.push(value);
  }
};

/** gzip-compresses bytes (wire body of snapshot routes). */
export const gzip = async (bytes: Uint8Array): Promise<Uint8Array> => {
  if (!hasCompressionStreams()) {
    const zlib = await loadZlib();
    return new Uint8Array(zlib.gzipSync(bytes));
  }
  const compressed = streamOf(bytes).pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(compressed).arrayBuffer());
};

const gunzipWithZlib = async (bytes: Uint8Array, maxOutputBytes: number): Promise<Uint8Array> => {
  const zlib = await loadZlib();
  try {
    return new Uint8Array(zlib.gunzipSync(bytes, { maxOutputLength: maxOutputBytes }));
  } catch (cause) {
    const code = (cause as { code?: unknown }).code;
    if (code === 'ERR_BUFFER_TOO_LARGE') throw new CloudmapError(E_INFLATED_TOO_LARGE, `Inflated body exceeds ${maxOutputBytes} bytes`, { cause });
    throw new CloudmapError(E_GUNZIP_FAILED, 'Body is not a valid gzip stream', { cause });
  }
};

/**
 * Inflates a gzip body with a hard output bound (default 64 MB). Throws `E_NOT_GZIP`
 * (magic missing), `E_INFLATED_TOO_LARGE` (bound hit; inflation stops there) or
 * `E_GUNZIP_FAILED` (corrupt stream).
 */
export const gunzip = async (bytes: Uint8Array, options: GunzipOptions = {}): Promise<Uint8Array> => {
  if (!isGzip(bytes)) throw new CloudmapError(E_NOT_GZIP, 'Body does not start with the gzip magic bytes');
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_INFLATED_BYTES;
  if (!hasCompressionStreams()) return gunzipWithZlib(bytes, maxOutputBytes);
  try {
    return await readBounded(streamOf(bytes).pipeThrough(new DecompressionStream('gzip')), maxOutputBytes);
  } catch (cause) {
    if (cause instanceof CloudmapError) throw cause;
    throw new CloudmapError(E_GUNZIP_FAILED, 'Body is not a valid gzip stream', { cause });
  }
};
