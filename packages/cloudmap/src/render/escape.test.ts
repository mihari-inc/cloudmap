// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { MAX_LABEL_LENGTH, escapeAttr, escapeLabel, escapeXml, sanitizeLabel } from './escape.js';

const HOSTILE = JSON.parse(
  readFileSync(fileURLToPath(new URL('../../../../fixtures/hostile-names.json', import.meta.url)), 'utf8'),
) as { readonly names: ReadonlyArray<{ readonly id: string; readonly value: string }> };

const cp = (code: number): string => String.fromCodePoint(code);
const range = (from: number, to: number): string => `${cp(from)}-${cp(to)}`;
/** C0, DEL + C1, bidi embeddings/overrides and isolates — none may survive a label. */
const CONTROL_OR_BIDI = new RegExp(`[${range(0, 0x1f)}${range(0x7f, 0x9f)}${range(0x202a, 0x202e)}${range(0x2066, 0x2069)}]`, 'u');
const UNSAFE_MARKUP = /[<>"']/;

describe('escapeXml', () => {
  it('escapes the five XML entities and nothing else', () => {
    expect(escapeXml('a & b < c > d " e \' f')).toBe('a &amp; b &lt; c &gt; d &quot; e &apos; f');
    expect(escapeXml('plain-text_1.2')).toBe('plain-text_1.2');
  });

  it('escapes an already-escaped ampersand again (no double-decoding)', () => {
    expect(escapeXml('&amp;')).toBe('&amp;amp;');
  });

  it('leaves no unescaped angle bracket or quote for any hostile name', () => {
    for (const { id, value } of HOSTILE.names) {
      expect(escapeXml(value), id).not.toMatch(UNSAFE_MARKUP);
    }
  });
});

describe('escapeAttr', () => {
  it('escapes entities and strips control characters', () => {
    expect(escapeAttr(`a${cp(0)}bc`)).toBe('abc');
    expect(escapeAttr('x" onload="alert(1)')).toBe('x&quot; onload=&quot;alert(1)');
  });

  it('never emits a raw newline inside an attribute value', () => {
    expect(escapeAttr('line one\nline two')).not.toContain('\n');
  });
});

describe('sanitizeLabel', () => {
  it('collapses newlines and tabs into single spaces', () => {
    expect(sanitizeLabel('line one\nline two\r\nline three')).toBe('line one line two line three');
    expect(sanitizeLabel('tab\there')).toBe('tab here');
  });

  it('strips C0 controls and bidi overrides', () => {
    expect(sanitizeLabel(`safe${cp(0x202e)}evil${cp(0x2066)}isolate${cp(0x2069)}`)).toBe('safeevilisolate');
    expect(sanitizeLabel(`nul${cp(0)}end`)).toBe('nulend');
  });

  it('truncates at the documented length with an ellipsis, on code points', () => {
    const out = sanitizeLabel('A'.repeat(4096));
    expect([...out]).toHaveLength(MAX_LABEL_LENGTH);
    expect(out.endsWith('…')).toBe(true);
    expect([...sanitizeLabel(cp(0x1f600).repeat(300))]).toHaveLength(MAX_LABEL_LENGTH);
  });

  it('is idempotent', () => {
    for (const { id, value } of HOSTILE.names) {
      expect(sanitizeLabel(sanitizeLabel(value)), id).toBe(sanitizeLabel(value));
    }
  });
});

describe('escapeLabel', () => {
  it('sanitizes then escapes, leaving no markup and no control characters', () => {
    for (const { id, value } of HOSTILE.names) {
      const out = escapeLabel(value);
      expect(out, id).not.toMatch(UNSAFE_MARKUP);
      expect(out, id).not.toMatch(CONTROL_OR_BIDI);
    }
  });
});
