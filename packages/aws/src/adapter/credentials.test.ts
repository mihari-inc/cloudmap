// SPDX-License-Identifier: MIT

/**
 * The credential half of the adapter.
 *
 * The assertion that matters is negative: whatever the options say, the base of
 * the chain is the ambient ones the process already has, and the only thing an
 * operator can add is a role ARN plus a *source* for its ExternalId. No test
 * here reads a credential file or resolves a credential — the factories are
 * injected, and the real ones are never invoked.
 */
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { CloudmapError } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { credentialPlan } from '../credentials.js';
import { DEFAULT_SESSION_NAME, buildCredentialProvider, resolveExternalId } from './credentials.js';
import type { CredentialFactories, TemporaryCredentialOptions } from './credentials.js';

/** Two distinguishable provider functions; neither is ever called. */
const ambientProvider = fromNodeProviderChain();
const temporaryProvider = fromNodeProviderChain();

interface Spy {
  readonly factories: CredentialFactories;
  readonly ambientCalls: () => number;
  readonly temporaryCalls: () => readonly TemporaryCredentialOptions[];
}

const spy = (): Spy => {
  const temporary: TemporaryCredentialOptions[] = [];
  let ambient = 0;
  return {
    factories: {
      ambient: () => {
        ambient += 1;
        return ambientProvider;
      },
      temporary: (options: TemporaryCredentialOptions) => {
        temporary.push(options);
        return temporaryProvider;
      },
    },
    ambientCalls: () => ambient,
    temporaryCalls: () => temporary,
  };
};

describe('buildCredentialProvider', () => {
  it('uses the ambient chain when no role hop was asked for', () => {
    const probe = spy();
    const provider = buildCredentialProvider(credentialPlan(), undefined, probe.factories);
    expect(provider).toBe(ambientProvider);
    expect(probe.ambientCalls()).toBe(1);
    expect(probe.temporaryCalls()).toEqual([]);
  });

  it('keeps the ambient chain as the master credentials of the role hop', () => {
    const probe = spy();
    const provider = buildCredentialProvider(
      credentialPlan({ roleArn: 'arn:aws:iam::123456789012:role/cloudmap' }),
      undefined,
      probe.factories,
    );
    expect(provider).toBe(temporaryProvider);
    const [options] = probe.temporaryCalls();
    expect(options?.masterCredentials).toBe(ambientProvider);
    expect(options?.params).toEqual({ RoleArn: 'arn:aws:iam::123456789012:role/cloudmap', RoleSessionName: DEFAULT_SESSION_NAME });
  });

  it('passes the ExternalId it was handed, and omits the member when there is none', () => {
    const probe = spy();
    buildCredentialProvider(
      credentialPlan({ roleArn: 'arn:aws:iam::123456789012:role/cloudmap', sessionName: 'cloudmap-agent-7' }),
      'the-external-id',
      probe.factories,
    );
    const [options] = probe.temporaryCalls();
    expect(options?.params).toEqual({
      RoleArn: 'arn:aws:iam::123456789012:role/cloudmap',
      RoleSessionName: 'cloudmap-agent-7',
      ExternalId: 'the-external-id',
    });
    expect(Object.keys(probe.temporaryCalls()[0]?.params ?? {})).not.toContain('accessKeyId');
  });

  it('never puts a static key anywhere in the options it builds', () => {
    const probe = spy();
    buildCredentialProvider(credentialPlan({ roleArn: 'arn:aws:iam::123456789012:role/cloudmap' }), 'x', probe.factories);
    const serialised = JSON.stringify(probe.temporaryCalls()[0]?.params ?? {});
    expect(serialised).not.toContain('accessKeyId');
    expect(serialised).not.toContain('secretAccessKey');
    expect(serialised).not.toContain('sessionToken');
  });
});

describe('resolveExternalId', () => {
  it('reads nothing when no role hop is in play', async () => {
    await expect(resolveExternalId(credentialPlan(), {})).resolves.toBeUndefined();
  });

  it('reads the value from the source the operator chose', async () => {
    const plan = credentialPlan({ roleArn: 'arn:aws:iam::1:role/r', externalId: { kind: 'file', path: '/run/secrets/eid' } });
    const value = await resolveExternalId(plan, { readFile: async (path) => `  ${path}  ` });
    expect(value).toBe('/run/secrets/eid');
  });

  it('falls back to the environment variable, and to no ExternalId when it is unset', async () => {
    const plan = credentialPlan({ roleArn: 'arn:aws:iam::1:role/r' });
    await expect(resolveExternalId(plan, { env: { CLOUDMAP_EXTERNAL_ID: 'from-env' } })).resolves.toBe('from-env');
    await expect(resolveExternalId(plan, { env: {} })).resolves.toBeUndefined();
  });

  it('refuses an explicitly chosen source that produced nothing', async () => {
    const plan = credentialPlan({ roleArn: 'arn:aws:iam::1:role/r', externalId: { kind: 'stdin' } });
    const error = await resolveExternalId(plan, { readStdin: async () => '   ' }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(CloudmapError);
    expect(String((error as CloudmapError).message)).not.toContain('   ');
  });
});
