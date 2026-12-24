// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import type { CliIo } from '../io.js';
import { MIN_REDACTED_LENGTH, REDACTION, redact, redacted } from './redact.js';

const SEED = 'C+MHNZbBpwPhi+E5oQqSDlG5DzYnQxV7qEXKKYcvnFY=';

describe('redact', () => {
  it('replaces every occurrence, including inside a longer string', () => {
    expect(redact(`a ${SEED} b ${SEED}`, [SEED])).toBe(`a ${REDACTION} b ${REDACTION}`);
    expect(redact(`key=${SEED};`, [SEED])).toBe(`key=${REDACTION};`);
  });

  it('treats the secret as text, not as a pattern', () => {
    expect(redact('a+b', ['a+b'.padEnd(MIN_REDACTED_LENGTH, 'x')])).toBe('a+b');
    expect(redact('a+bxxxxx tail', ['a+bxxxxx'])).toBe(`${REDACTION} tail`);
  });

  it('leaves short values alone rather than blanking ordinary words', () => {
    expect(redact('the token is abc', ['abc'])).toBe('the token is abc');
  });
});

describe('redacted', () => {
  it('masks both streams', () => {
    let out = '';
    let err = '';
    const io: CliIo = {
      write: (text) => {
        out += text;
      },
      writeErr: (text) => {
        err += text;
      },
    };
    const wrapped = redacted(io, [SEED, '']);
    wrapped.write(`seed ${SEED}\n`);
    wrapped.writeErr(`seed ${SEED}\n`);
    expect(out).not.toContain(SEED);
    expect(err).not.toContain(SEED);
  });

  it('returns the sink untouched when there is nothing to hide', () => {
    const io: CliIo = { write: () => undefined, writeErr: () => undefined };
    expect(redacted(io, ['', ''])).toBe(io);
  });
});
