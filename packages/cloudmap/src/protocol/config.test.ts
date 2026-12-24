// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
  ConfigResponseSchema,
  ErrorBodySchema,
  RUN_ERROR_CODES,
  RUN_STATUSES,
  SCOPE_STATUSES,
  WIRE_ERRORS,
  normalizeScopeStatus,
  parseConfigResponse,
  wireErrorStatus,
} from './config.js';

const config = {
  fullIntervalMin: 15,
  deltaIntervalSec: 30,
  excludedKinds: ['network_interface'],
  maxResources: 100_000,
  scopeStatus: 'active',
};

describe('config response', () => {
  it('freezes the four neutral scope statuses and the run statuses', () => {
    expect([...SCOPE_STATUSES]).toEqual(['pending', 'active', 'quota', 'disabled']);
    expect([...RUN_STATUSES]).toEqual(['ok', 'partial', 'failed']);
  });

  it('accepts GET config and POST 202 shapes, including lastRunStatus', () => {
    expect(ConfigResponseSchema.safeParse({ sourceId: 'src', config }).success).toBe(true);
    const posted = parseConfigResponse({
      sourceId: 'src',
      accepted: true,
      lastSeq: 12,
      runId: 'run-1',
      config: { ...config, scopeStatus: 'quota', reason: 'plan cap', retryAfterSec: 900, lastRunStatus: { seq: 11, status: 'failed', error: 'SCHEMA_INVALID:resources.3.id' } },
    });
    expect(posted.config.lastRunStatus?.status).toBe('failed');
    expect(posted.config.scopeStatus).toBe('quota');
  });

  it('rejects the retired vocabulary and unknown statuses', () => {
    expect(ConfigResponseSchema.safeParse({ sourceId: 'src', config: { ...config, scopeStatus: 'paused' } }).success).toBe(false);
    expect(() => parseConfigResponse({ config })).toThrow(expect.objectContaining({ code: 'E_CONFIG_INVALID' }));
  });

  it('maps the retired accepted|pending|paused|rejected words once', () => {
    expect(normalizeScopeStatus('accepted')).toBe('active');
    expect(normalizeScopeStatus('paused')).toBe('quota');
    expect(normalizeScopeStatus('rejected')).toBe('disabled');
    expect(normalizeScopeStatus('pending')).toBe('pending');
    expect(normalizeScopeStatus('active')).toBe('active');
    expect(normalizeScopeStatus('stale')).toBeUndefined();
  });
});

describe('error codes', () => {
  it('ErrorBodySchema is { error: { code, message, url? } }', () => {
    expect(ErrorBodySchema.safeParse({ error: { code: 'HELLO_REQUIRED', message: 'send hello first' } }).success).toBe(true);
    expect(ErrorBodySchema.safeParse({ error: { code: 'X', message: 'm', url: 'https://example.invalid/docs' } }).success).toBe(true);
    expect(ErrorBodySchema.safeParse({ code: 'X' }).success).toBe(false);
  });

  it('lists the normative wire codes with their HTTP status', () => {
    const codes = WIRE_ERRORS.map((e) => e.code);
    for (const code of ['BAD_HEADERS', 'BAD_CHUNK', 'BAD_SIGNATURE', 'AGENT_ID_MISMATCH', 'HELLO_REQUIRED', 'SCOPE_DISABLED', 'AGENT_KEY_MISMATCH', 'CHUNK_MISMATCH', 'CHUNK_TOO_LARGE', 'CONTROL_MESSAGE_TOO_LARGE', 'CONTROL_MESSAGE_MUST_BE_PLAIN', 'RATE_LIMITED', 'BYTE_BUDGET', 'PENDING_SCOPE_LIMIT']) {
      expect(codes).toContain(code);
    }
    expect(wireErrorStatus('HELLO_REQUIRED')).toBe(403);
    expect(wireErrorStatus('BAD_SIGNATURE')).toBe(401);
    expect(wireErrorStatus('CONTROL_MESSAGE_MUST_BE_PLAIN')).toBe(415);
    expect(wireErrorStatus('CHUNK_TOO_LARGE')).toBe(413);
    expect(wireErrorStatus('AGENT_KEY_MISMATCH')).toBe(409);
    expect(wireErrorStatus('nope')).toBeUndefined();
    expect([...RUN_ERROR_CODES]).toEqual(['SCHEMA_INVALID', 'ENVELOPE_HEADER_MISMATCH', 'INFLATED_TOO_LARGE', 'MANUAL_SOURCE_NOT_INGESTABLE']);
  });
});
