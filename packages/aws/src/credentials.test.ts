// SPDX-License-Identifier: MIT
import { isCloudmapError } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import {
  AMBIENT_SOURCES,
  E_AWS_EXTERNAL_ID_SOURCE,
  E_AWS_STATIC_CREDENTIALS,
  EXTERNAL_ID_ENV,
  assertNoStaticCredentials,
  credentialPlan,
  readExternalId,
} from './credentials.js';

const codeOf = (error: unknown): string | undefined => (isCloudmapError(error) ? error.code : undefined);

describe('assertNoStaticCredentials', () => {
  it.each([
    ['accessKeyId'],
    ['secretAccessKey'],
    ['sessionToken'],
    ['credentials'],
    ['externalId'],
    ['AWS_ACCESS_KEY_ID'],
  ])('refuses %s', (member) => {
    try {
      assertNoStaticCredentials({ [member]: 'value' });
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(codeOf(error)).toBe(E_AWS_STATIC_CREDENTIALS);
      expect((error as Error).message).toContain(member);
      expect((error as Error).message).not.toContain('value');
    }
  });

  it('accepts an options object that carries no credential', () => {
    expect(() => assertNoStaticCredentials({ regions: ['eu-west-1'], maxResources: 10 })).not.toThrow();
    expect(() => assertNoStaticCredentials(undefined)).not.toThrow();
  });
});

describe('readExternalId', () => {
  it('reads the environment variable', async () => {
    await expect(readExternalId({ kind: 'env' }, { env: { [EXTERNAL_ID_ENV]: '  secret  ' } })).resolves.toBe('secret');
  });

  it('reads a file', async () => {
    await expect(readExternalId({ kind: 'file', path: '/run/secrets/eid' }, { readFile: async () => 'secret\n' })).resolves.toBe('secret');
  });

  it('reads stdin', async () => {
    await expect(readExternalId({ kind: 'stdin' }, { readStdin: async () => 'secret' })).resolves.toBe('secret');
  });

  it('refuses an empty source without echoing anything', async () => {
    await expect(readExternalId({ kind: 'env' }, { env: {} })).rejects.toSatisfy(
      (error: unknown) => codeOf(error) === E_AWS_EXTERNAL_ID_SOURCE,
    );
    await expect(readExternalId({ kind: 'stdin' }, {})).rejects.toSatisfy(
      (error: unknown) => codeOf(error) === E_AWS_EXTERNAL_ID_SOURCE,
    );
  });
});

describe('credentialPlan', () => {
  it('is always ambient and carries only the role hop', () => {
    expect(credentialPlan()).toEqual({ chain: 'ambient' });
    expect(credentialPlan({ roleArn: 'arn:aws:iam::1:role/r', externalId: { kind: 'env' } })).toEqual({
      chain: 'ambient',
      role: { roleArn: 'arn:aws:iam::1:role/r', externalId: { kind: 'env' } },
    });
  });

  it('documents the ambient sources the SDK chain tries', () => {
    expect(AMBIENT_SOURCES).toContain('EC2 instance profile (IMDSv2)');
    expect(AMBIENT_SOURCES).toContain('web identity token (IRSA)');
  });
});
