// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { awsErrorName, classifyFailure, coverageRow, isRetryable, mergeCoverage, runStatus } from './coverage.js';

const awsError = (name: string, httpStatusCode?: number): Error =>
  Object.assign(new Error(`${name} raised`), {
    name,
    ...(httpStatusCode === undefined ? {} : { $metadata: { httpStatusCode } }),
  });

describe('classifyFailure', () => {
  it('maps every access-denied spelling onto denied', () => {
    for (const name of ['AccessDenied', 'AccessDeniedException', 'UnauthorizedOperation', 'AuthFailure', 'UnrecognizedClientException']) {
      expect(classifyFailure(awsError(name)).status).toBe('denied');
    }
  });

  it('maps a 403 without a known name onto denied', () => {
    expect(classifyFailure(awsError('SomethingElse', 403)).status).toBe('denied');
  });

  it('maps every throttling spelling onto throttled', () => {
    for (const name of ['Throttling', 'ThrottlingException', 'RequestLimitExceeded', 'TooManyRequestsException', 'RequestThrottled', 'SlowDown']) {
      expect(classifyFailure(awsError(name)).status).toBe('throttled');
    }
    expect(classifyFailure(awsError('Whatever', 429)).status).toBe('throttled');
  });

  it('maps timeouts and aborts onto timeout', () => {
    expect(classifyFailure(awsError('TimeoutError')).status).toBe('timeout');
    expect(classifyFailure(awsError('AbortError')).status).toBe('timeout');
    expect(classifyFailure(Object.assign(new Error('x'), { code: 'ETIMEDOUT' })).status).toBe('timeout');
  });

  it('maps a region or action the account cannot use onto unsupported', () => {
    expect(classifyFailure(awsError('OptInRequired')).status).toBe('unsupported');
    expect(classifyFailure(awsError('UnsupportedOperation')).status).toBe('unsupported');
  });

  it('reports an unclassified error as unsupported and keeps its name', () => {
    const classified = classifyFailure(awsError('SomethingBrandNew'));
    expect(classified.status).toBe('unsupported');
    expect(classified.reason).toContain('SomethingBrandNew');
  });

  it('never lets the reason carry more than the error name and message', () => {
    const error = Object.assign(new Error('boom'), { name: 'AccessDenied', secret: 'AKIAIOSFODNN7EXAMPLE' });
    expect(classifyFailure(error).reason).not.toContain('AKIA');
  });

  it('reads the error name from a plain object as well as an Error', () => {
    expect(awsErrorName({ name: 'ThrottlingException' })).toBe('ThrottlingException');
    expect(awsErrorName('nope')).toBeUndefined();
  });
});

describe('isRetryable', () => {
  it('retries throttling and timeouts only', () => {
    expect(isRetryable('throttled')).toBe(true);
    expect(isRetryable('timeout')).toBe(true);
    expect(isRetryable('denied')).toBe(false);
    expect(isRetryable('unsupported')).toBe(false);
    expect(isRetryable('truncated')).toBe(false);
  });
});

describe('coverageRow', () => {
  it('records a successful service with its row count', () => {
    expect(coverageRow({ service: 'ec2', region: 'eu-west-1', status: 'ok', rows: 12 })).toEqual({
      provider: 'aws',
      region: 'eu-west-1',
      service: 'ec2',
      status: 'ok',
      rows: 12,
    });
  });

  it('records a failure with its reason and omits the region for a global service', () => {
    expect(coverageRow({ service: 's3', status: 'denied', error: 'AccessDenied: no' })).toEqual({
      provider: 'aws',
      service: 's3',
      status: 'denied',
      error: 'AccessDenied: no',
    });
  });
});

describe('mergeCoverage and runStatus', () => {
  it('keeps the worst status per (region, service) and sums the rows', () => {
    const merged = mergeCoverage([
      coverageRow({ service: 'ec2', region: 'eu-west-1', status: 'ok', rows: 3 }),
      coverageRow({ service: 'ec2', region: 'eu-west-1', status: 'denied', error: 'AccessDenied' }),
      coverageRow({ service: 'ec2', region: 'us-east-1', status: 'ok', rows: 1 }),
    ]);
    expect(merged).toEqual([
      { provider: 'aws', region: 'eu-west-1', service: 'ec2', status: 'denied', rows: 3, error: 'AccessDenied' },
      { provider: 'aws', region: 'us-east-1', service: 'ec2', status: 'ok', rows: 1 },
    ]);
  });

  it('is partial as soon as one row is not ok, and never failed', () => {
    expect(runStatus([coverageRow({ service: 'ec2', status: 'ok', rows: 1 })])).toBe('complete');
    expect(runStatus([coverageRow({ service: 'ec2', status: 'ok' }), coverageRow({ service: 'rds', status: 'denied' })])).toBe('partial');
    expect(runStatus([])).toBe('complete');
  });
});
