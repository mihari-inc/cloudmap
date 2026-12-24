// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { RESOURCE_ID_PATTERN, resourceId } from '../model/ids.js';
import { MANUAL_NATIVE_ID_PREFIX, MANUAL_TYPE_KEY, UUIDV7_PATTERN, manualNativeId, mintManualNodeId, mintOp, reviseOp, uuidv7, withdrawOp } from './ops.js';
import { ownedField, parseManualOp } from './schema.js';

const id = (c: string): string => c.repeat(26);
const NODE = id('a');
const OTHER = id('b');
const ENTROPY = Uint8Array.from([0x1f, 0x2e, 0xff, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99, 0xaa]);

describe('vendored uuid v7', () => {
  it('emits the RFC 9562 layout: version 7 nibble and the 10xx variant bits', () => {
    const value = uuidv7({ now: 1_767_225_600_000, entropy: ENTROPY });
    expect(value).toMatch(UUIDV7_PATTERN);
    expect(value[14]).toBe('7');
    expect(['8', '9', 'a', 'b']).toContain(value[19]);
  });

  it('is deterministic for a given clock and entropy', () => {
    expect(uuidv7({ now: 1_767_225_600_000, entropy: ENTROPY })).toBe(uuidv7({ now: 1_767_225_600_000, entropy: ENTROPY }));
  });

  it('puts the timestamp first, so ids minted later sort later as strings', () => {
    const early = uuidv7({ now: 1_767_225_600_000, entropy: ENTROPY });
    const late = uuidv7({ now: 1_767_225_600_001, entropy: ENTROPY });
    expect(early < late).toBe(true);
  });

  it('draws its own entropy when none is given, and never repeats', () => {
    const values = Array.from({ length: 64 }, () => uuidv7());
    expect(new Set(values).size).toBe(64);
    for (const value of values) expect(value).toMatch(UUIDV7_PATTERN);
  });
});

describe('drawn ids are shape-identical to observed ids', () => {
  it('mints a 26-character base32 id through the engine helper', async () => {
    const minted = await mintManualNodeId('aws', '123456789012');
    expect(minted).toMatch(RESOURCE_ID_PATTERN);
    expect(minted).toHaveLength(26);
  });

  it('hashes `manual:<uuid v7>` as the nativeId, through resourceId, with no second id space', async () => {
    const nativeId = manualNativeId({ now: 1_767_225_600_000, entropy: ENTROPY });
    expect(nativeId.startsWith(MANUAL_NATIVE_ID_PREFIX)).toBe(true);
    expect(nativeId.slice(MANUAL_NATIVE_ID_PREFIX.length)).toMatch(UUIDV7_PATTERN);
    const minted = await mintManualNodeId('aws', '123456789012', nativeId);
    expect(minted).toBe(await resourceId('aws', MANUAL_TYPE_KEY, '123456789012', nativeId));
  });

  it('gives two drawn nodes different ids even when they carry the same label', async () => {
    const first = await mintManualNodeId('aws', 'acct');
    const second = await mintManualNodeId('aws', 'acct');
    expect(first).not.toBe(second);
  });
});

describe('minting ops', () => {
  const options = { actor: 'ana', now: 1_767_225_600_000, opId: 'op-1', versionNonce: 7 };

  it('stamps the envelope and parses the result through the schema', () => {
    const op = mintOp({ op: 'node.rename', field: 'label', nodeId: NODE, label: 'payments-api' }, options);
    expect(op).toEqual({
      op: 'node.rename', field: 'label', nodeId: NODE, label: 'payments-api',
      opId: 'op-1', version: 1, versionNonce: 7, updated: 1_767_225_600_000, isDeleted: false, actor: 'ana',
    });
    expect(parseManualOp(op)).toEqual(op);
    expect(ownedField(op)).toBe('label');
  });

  it('refuses to mint an op naming a field outside the allowlist', () => {
    expect(() => mintOp({ op: 'node.rename', field: 'state', nodeId: NODE, label: 'x' } as never, options)).toThrow();
  });

  it('draws an opId and a 32-bit nonce of its own when none is supplied', () => {
    const ops = Array.from({ length: 32 }, () => mintOp({ op: 'node.hide', field: 'hidden', nodeId: NODE, hidden: true }, { actor: 'ana' }));
    expect(new Set(ops.map((op) => op.opId)).size).toBe(32);
    for (const op of ops) {
      expect(Number.isInteger(op.versionNonce)).toBe(true);
      expect(op.versionNonce).toBeGreaterThanOrEqual(0);
      expect(op.versionNonce).toBeLessThanOrEqual(2 ** 32 - 1);
    }
  });

  it('revises an assertion in place: same opId, version + 1, a fresh nonce and clock', () => {
    const first = mintOp({ op: 'node.rename', field: 'label', nodeId: NODE, label: 'old' }, options);
    const second = reviseOp(first, { label: 'new' }, { actor: 'bo', now: 1_767_225_600_900, versionNonce: 9 });
    expect(second.opId).toBe(first.opId);
    expect(second.version).toBe(2);
    expect(second.versionNonce).toBe(9);
    expect(second.updated).toBe(1_767_225_600_900);
    expect(second.actor).toBe('bo');
    expect(second.op === 'node.rename' && second.label).toBe('new');
    expect(first).toMatchObject({ label: 'old' });
  });

  it('withdraws an assertion as a tombstone, never by deleting the row', () => {
    const first = mintOp({ op: 'edge.add', relType: 'manual:depends_on', from: NODE, to: OTHER }, options);
    const gone = withdrawOp(first, { actor: 'ana', now: 1_767_225_601_000, versionNonce: 3 });
    expect(gone.isDeleted).toBe(true);
    expect(gone.version).toBe(2);
    expect(gone.opId).toBe(first.opId);
    expect(first.isDeleted).toBe(false);
  });

  it('never lets a revision change the op kind', () => {
    const first = mintOp({ op: 'node.hide', field: 'hidden', nodeId: NODE, hidden: true }, options);
    expect(() => reviseOp(first, { op: 'node.rename' } as never, { actor: 'ana' })).toThrow();
  });
});
