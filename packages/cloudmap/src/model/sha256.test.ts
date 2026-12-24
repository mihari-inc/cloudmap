// SPDX-License-Identifier: MIT
import { createHash, randomBytes } from 'node:crypto';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { sha256Hex } from './ids.js';
import { sha256 } from './sha256.js';

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');
const reference = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('sha256 (the plain-JavaScript fallback)', () => {
  it('reproduces the FIPS 180-4 vectors', () => {
    expect(hex(sha256(new Uint8Array(0)))).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    );
    expect(hex(sha256(new TextEncoder().encode('abc')))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    expect(
      hex(sha256(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))),
    ).toBe('248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  });

  it('matches node:crypto on every padding boundary and well past one block', () => {
    // 55/56 straddle the last byte that still fits the length in the first
    // block; 63/64 the block edge; 119/120 and 127/128 the same edges one block
    // on. A padding bug lives at exactly one of these and nowhere else.
    for (const length of [1, 3, 31, 32, 55, 56, 57, 63, 64, 65, 119, 120, 121, 127, 128, 129, 1000, 4096]) {
      const bytes = new Uint8Array(randomBytes(length));
      expect(hex(sha256(bytes)), `length ${length}`).toBe(reference(bytes));
    }
  });

  it('agrees with node:crypto on random input of random length', () => {
    for (let round = 0; round < 200; round += 1) {
      const bytes = new Uint8Array(randomBytes(Math.floor(Math.random() * 600)));
      expect(hex(sha256(bytes))).toBe(reference(bytes));
    }
  });

  it('leaves its input untouched', () => {
    const bytes = new Uint8Array(randomBytes(200));
    const before = Buffer.from(bytes).toString('hex');
    sha256(bytes);
    expect(Buffer.from(bytes).toString('hex')).toBe(before);
  });
});

describe('sha256Hex without crypto.subtle — the plain-http origin', () => {
  const real = globalThis.crypto;

  afterEach(() => {
    vi.stubGlobal('crypto', real);
    vi.unstubAllGlobals();
  });

  it('digests through the fallback and comes out identical', async () => {
    // What a browser exposes on `http://some-host:3000`: `crypto` is there,
    // `getRandomValues` is there, `subtle` is not. This is the shape that made
    // the designer unable to draw a single box on such an origin.
    vi.stubGlobal('crypto', { getRandomValues: real.getRandomValues.bind(real) });
    expect(globalThis.crypto.subtle).toBeUndefined();
    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const bytes = new Uint8Array(randomBytes(777));
    expect(await sha256Hex(bytes)).toBe(reference(bytes));
  });
});
