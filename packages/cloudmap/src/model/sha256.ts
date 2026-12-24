// SPDX-License-Identifier: MIT

/**
 * SHA-256 (FIPS 180-4) in plain JavaScript — the fallback behind
 * {@link sha256Bytes} for the one runtime that has `crypto` but no `subtle`: a
 * browser on a plain-http origin that is not `localhost`. Every other runtime
 * takes WebCrypto and never loads this module.
 *
 * WHY THIS EXISTS. `crypto.subtle` is gated on a secure context, and a
 * self-hosted Mihari reached as `http://intranet-host:3000` is not one. There,
 * `subtle` is `undefined`, the digest behind every blueprint id throws, and the
 * designer can draw nothing — each commit dies stamping the content hash and the
 * only trace is a warning. The CI e2e job runs its API as `http://test-api:3000`
 * and found it.
 *
 * The digest here MUST equal WebCrypto's bit for bit: it feeds `resourceId`, a
 * normative recipe of the v1 contract, and `blueprintId`, which the server files
 * as a row's `contentHash`. `sha256.test.ts` holds it to that against `node:crypto`
 * across every padding boundary.
 *
 * The state words and the message schedule are updated in place: this is the
 * one hot numeric loop in the model, and a fresh array per round would cost
 * more than the whole hash. Nothing escapes the function but the digest.
 */

const ROUND_CONSTANTS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const INITIAL_STATE = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const BLOCK_BYTES = 64;
const LENGTH_BYTES = 8;
const SCHEDULE_WORDS = 64;
const WORD_BYTES = 4;
const DIGEST_BYTES = 32;

const rotr = (x: number, n: number): number => (x >>> n) | (x << (32 - n));
const word = (words: Uint32Array, i: number): number => words[i] ?? 0;

/**
 * Pads `input` to a whole number of 64-byte blocks: the `0x80` terminator, zeros,
 * then the message length in BITS as a big-endian 64-bit integer.
 */
const pad = (input: Uint8Array): Uint8Array => {
  const blocks = Math.ceil((input.length + 1 + LENGTH_BYTES) / BLOCK_BYTES);
  const padded = new Uint8Array(blocks * BLOCK_BYTES);
  padded.set(input);
  padded[input.length] = 0x80;
  const view = new DataView(padded.buffer);
  // Two 32-bit halves rather than one 64-bit value: `input.length * 8` stays a
  // safe integer far past any message this model will ever see, and splitting
  // it by division sidesteps BigInt on the hot path.
  const bits = input.length * 8;
  view.setUint32(padded.length - LENGTH_BYTES, Math.floor(bits / 0x100000000));
  view.setUint32(padded.length - WORD_BYTES, bits >>> 0);
  return padded;
};

/** SHA-256 digest of `input`, 32 bytes. */
export const sha256 = (input: Uint8Array): Uint8Array => {
  const padded = pad(input);
  const view = new DataView(padded.buffer);
  const state = new Uint32Array(INITIAL_STATE);
  const schedule = new Uint32Array(SCHEDULE_WORDS);

  for (let offset = 0; offset < padded.length; offset += BLOCK_BYTES) {
    for (let i = 0; i < 16; i += 1) schedule[i] = view.getUint32(offset + i * WORD_BYTES);
    for (let i = 16; i < SCHEDULE_WORDS; i += 1) {
      const w15 = word(schedule, i - 15);
      const w2 = word(schedule, i - 2);
      const s0 = rotr(w15, 7) ^ rotr(w15, 18) ^ (w15 >>> 3);
      const s1 = rotr(w2, 17) ^ rotr(w2, 19) ^ (w2 >>> 10);
      schedule[i] = (word(schedule, i - 16) + s0 + word(schedule, i - 7) + s1) >>> 0;
    }

    let a = word(state, 0);
    let b = word(state, 1);
    let c = word(state, 2);
    let d = word(state, 3);
    let e = word(state, 4);
    let f = word(state, 5);
    let g = word(state, 6);
    let h = word(state, 7);

    for (let i = 0; i < SCHEDULE_WORDS; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + word(ROUND_CONSTANTS, i) + word(schedule, i)) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }

    state[0] = (word(state, 0) + a) >>> 0;
    state[1] = (word(state, 1) + b) >>> 0;
    state[2] = (word(state, 2) + c) >>> 0;
    state[3] = (word(state, 3) + d) >>> 0;
    state[4] = (word(state, 4) + e) >>> 0;
    state[5] = (word(state, 5) + f) >>> 0;
    state[6] = (word(state, 6) + g) >>> 0;
    state[7] = (word(state, 7) + h) >>> 0;
  }

  const digest = new Uint8Array(DIGEST_BYTES);
  const out = new DataView(digest.buffer);
  for (let i = 0; i < state.length; i += 1) out.setUint32(i * WORD_BYTES, word(state, i));
  return digest;
};
