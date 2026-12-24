// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { CloudmapError, isCloudmapError } from './errors.js';

describe('CloudmapError', () => {
  it('carries a stable code, a message and an optional cause', () => {
    const cause = new Error('boom');
    const error = new CloudmapError('E_FIXTURE', 'fixture failed', { cause });

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe('CloudmapError');
    expect(error.code).toBe('E_FIXTURE');
    expect(error.message).toBe('fixture failed');
    expect(error.cause).toBe(cause);
  });

  it('is detected by the type guard, plain errors are not', () => {
    expect(isCloudmapError(new CloudmapError('E_X', 'x'))).toBe(true);
    expect(isCloudmapError(new Error('x'))).toBe(false);
    expect(isCloudmapError({ code: 'E_X', message: 'x' })).toBe(false);
    expect(isCloudmapError(null)).toBe(false);
  });
});
