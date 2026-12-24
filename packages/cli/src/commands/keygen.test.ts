// SPDX-License-Identifier: MIT
import {
  displayFingerprint,
  fingerprint,
  headersFromWire,
  importPrivateKeySeed,
  isFingerprint,
  publicKeyFromPrivate,
  verifyRotation,
} from '@mihari/cloudmap/protocol';
import { afterEach, describe, expect, it } from 'vitest';

import { runCli, startFakeIngest } from '../testing.js';
import type { FakeIngest } from '../testing.js';

const KEY_LINE = /^CLOUDMAP_AGENT_KEY=(.+)$/m;
const FINGERPRINT_LINE = /^Fingerprint:\s+(\S+)$/m;

const TOKEN = 'mih_ingest_test_token';
const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';
const PINNED_PUBLIC_KEY = 'lx9T3E7HrsRsPJJMqss0tyJzBexJSil002O8/msopCY=';
const SOURCE_ID = 'src-1';

const CONFIG = {
  fullIntervalMin: 60,
  deltaIntervalSec: 30,
  excludedKinds: [],
  maxResources: 5000,
  scopeStatus: 'active',
} as const;

let ingest: FakeIngest | undefined;

afterEach(async () => {
  await ingest?.close();
  ingest = undefined;
});

describe('cloudmap keygen', () => {
  it('prints a fingerprint and no secret by default', async () => {
    const result = await runCli(['keygen']);
    expect(result.exitCode).toBe(0);
    const printed = FINGERPRINT_LINE.exec(result.stdout)?.[1] ?? '';
    expect(isFingerprint(printed)).toBe(true);
    expect(printed).toBe(displayFingerprint(printed));
    expect(result.stdout).not.toMatch(KEY_LINE);
  });

  it('--ci prints one CLOUDMAP_AGENT_KEY line whose seed round-trips to the printed fingerprint', async () => {
    const result = await runCli(['keygen', '--ci']);
    expect(result.exitCode).toBe(0);

    const keyLines = result.stdout.split('\n').filter((line) => line.startsWith('CLOUDMAP_AGENT_KEY='));
    expect(keyLines).toHaveLength(1);

    const seed = KEY_LINE.exec(result.stdout)?.[1] ?? '';
    const printed = FINGERPRINT_LINE.exec(result.stdout)?.[1] ?? '';

    const privateKey = await importPrivateKeySeed(seed);
    const publicKey = await publicKeyFromPrivate(privateKey);
    expect(displayFingerprint(await fingerprint(publicKey))).toBe(printed);
  });

  it('generates a different key on every run', async () => {
    const [a, b] = await Promise.all([runCli(['keygen', '--ci']), runCli(['keygen', '--ci'])]);
    expect(KEY_LINE.exec(a.stdout)?.[1]).not.toBe(KEY_LINE.exec(b.stdout)?.[1]);
  });

  it('tells the operator to store the seed as a masked variable', async () => {
    const result = await runCli(['keygen', '--ci']);
    expect(result.stderr).toMatch(/masked/i);
  });

  it('--rotate signs one message with both keys and prints the new seed once', async () => {
    ingest = await startFakeIngest(() => ({ status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } }));
    const result = await runCli(['keygen', '--rotate', '--scope-id', '123456789012', '--url', ingest.url], {
      env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED },
    });

    expect(result.exitCode).toBe(0);
    const [rotation] = ingest.on('rotate-key');
    expect(rotation).toBeDefined();

    const headers = headersFromWire((name) => rotation?.headers[name.toLowerCase()]);
    expect(headers.kind).toBe('rotate-key');
    expect(headers.publicKey).toBe(PINNED_PUBLIC_KEY);
    expect(headers.publicKeyNew).toBeDefined();

    const signatures = {
      signature: rotation?.headers['x-cloudmap-signature'] ?? '',
      signatureNew: rotation?.headers['x-cloudmap-signature-new'] ?? '',
    };
    const input = { sourceId: SOURCE_ID, headers, bodyBytes: new Uint8Array(rotation?.body ?? Buffer.alloc(0)) };
    expect(await verifyRotation(input, signatures, headers.publicKey)).toBe(true);

    const printedSeed = KEY_LINE.exec(result.stdout)?.[1] ?? '';
    expect(printedSeed).not.toBe(SEED);
    const publicKey = await publicKeyFromPrivate(await importPrivateKeySeed(printedSeed));
    expect(publicKey).toBe(headers.publicKeyNew);
    expect(FINGERPRINT_LINE.exec(result.stdout)?.[1]).toBe(displayFingerprint(await fingerprint(publicKey)));
    expect(result.stdout).not.toContain(SEED);
  });

  it('--rotate refuses without the scope it applies to, and sends nothing', async () => {
    ingest = await startFakeIngest(() => ({ status: 200, body: { sourceId: SOURCE_ID, config: CONFIG } }));
    const result = await runCli(['keygen', '--rotate', '--url', ingest.url], {
      env: { CLOUDMAP_TOKEN: TOKEN, CLOUDMAP_AGENT_KEY: SEED },
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toMatch(/--scope-id/);
    expect(ingest.requests).toHaveLength(0);
  });
});
