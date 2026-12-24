// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';

import type { CliIo } from './io.js';
import { forgetSecrets, guardedIo, knownSecrets, registerSecret } from './secrets.js';

const capture = (): { readonly io: CliIo; readonly text: () => string } => {
  const parts: string[] = [];
  return {
    io: { write: (text: string) => parts.push(text), writeErr: (text: string) => parts.push(text) },
    text: () => parts.join(''),
  };
};

afterEach(() => {
  forgetSecrets();
});

describe('the secret register', () => {
  it('masks a secret registered after the sink was wrapped', () => {
    const sink = capture();
    const guarded = guardedIo(sink.io);

    // The order a run actually takes: the dispatcher wraps first, the token is
    // resolved later, and the failure that quotes it is printed later still.
    guarded.writeErr('before\n');
    registerSecret('mih_ingest_a_real_looking_token');
    guarded.writeErr('config answered 401: Bearer mih_ingest_a_real_looking_token\n');

    expect(sink.text()).toContain('before');
    expect(sink.text()).not.toContain('mih_ingest_a_real_looking_token');
    expect(sink.text()).toContain('[redacted]');
  });

  it('ignores the empty value and reports what it holds', () => {
    registerSecret('');
    registerSecret('another-long-secret-value');
    registerSecret('another-long-secret-value');

    expect(knownSecrets()).toEqual(['another-long-secret-value']);
  });

  it('forgets everything on request, so one test cannot mask another', () => {
    registerSecret('a-secret-long-enough');
    forgetSecrets();
    const sink = capture();
    guardedIo(sink.io).write('a-secret-long-enough\n');

    expect(sink.text()).toContain('a-secret-long-enough');
  });
});
