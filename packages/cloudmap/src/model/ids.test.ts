// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  RESOURCE_ID_LENGTH,
  RESOURCE_ID_PATTERN,
  addAkas,
  base32Encode,
  buildUrn,
  canonicalJson,
  hasAka,
  k8sTypeKey,
  parseUrn,
  rawHash,
  resourceId,
  sha256Hex,
  typeKeyOf,
} from './ids.js';

describe('base32Encode', () => {
  it('encodes RFC 4648 §6 test vectors in lower case without padding', () => {
    const enc = (s: string): string => base32Encode(new TextEncoder().encode(s));
    expect(enc('')).toBe('');
    expect(enc('f')).toBe('my');
    expect(enc('fo')).toBe('mzxq');
    expect(enc('foo')).toBe('mzxw6');
    expect(enc('foob')).toBe('mzxw6yq');
    expect(enc('fooba')).toBe('mzxw6ytb');
    expect(enc('foobar')).toBe('mzxw6ytboi');
  });

  it('never uses the Crockford alphabet or upper case', () => {
    const out = base32Encode(new Uint8Array(Array.from({ length: 32 }, (_, i) => i * 7)));
    expect(out).toMatch(/^[a-z2-7]+$/);
  });
});

describe('sha256Hex', () => {
  it('matches node:crypto for strings and bytes', async () => {
    const text = 'cloudmap|é|😀';
    expect(await sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    const bytes = new Uint8Array([1, 2, 3, 250]);
    expect(await sha256Hex(bytes)).toBe(createHash('sha256').update(bytes).digest('hex'));
  });
});

describe('resourceId', () => {
  it('is 26 lower-case base32 characters of the sha256 of the joined inputs', async () => {
    const id = await resourceId('aws', 'AWS::EC2::Instance', '123456789012', 'arn:aws:ec2:eu-west-1:123456789012:instance/i-1');
    expect(id).toHaveLength(RESOURCE_ID_LENGTH);
    expect(id).toMatch(RESOURCE_ID_PATTERN);
    const digest = createHash('sha256')
      .update('aws|AWS::EC2::Instance|123456789012|arn:aws:ec2:eu-west-1:123456789012:instance/i-1', 'utf8')
      .digest();
    expect(id).toBe(base32Encode(new Uint8Array(digest)).slice(0, 26));
  });

  it('does not trim or normalise its inputs', async () => {
    const a = await resourceId('aws', 'AWS::S3::Bucket', '1', 'arn:aws:s3:::b');
    const b = await resourceId('aws', 'AWS::S3::Bucket', '1', ' arn:aws:s3:::b');
    const c = await resourceId('aws', 'AWS::S3::Bucket', '1', 'arn:aws:s3:::B');
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe('typeKeyOf / k8sTypeKey', () => {
  it('strips the version from Kubernetes apiVersion/Kind', () => {
    expect(k8sTypeKey('apps/v1/Deployment')).toBe('apps/Deployment');
    expect(k8sTypeKey('apps/v1beta2/Deployment')).toBe('apps/Deployment');
    expect(k8sTypeKey('batch/v1beta1/CronJob')).toBe('batch/CronJob');
    expect(k8sTypeKey('networking.k8s.io/v1/Ingress')).toBe('networking.k8s.io/Ingress');
  });

  it('maps the core group to core/Kind', () => {
    expect(k8sTypeKey('v1/Pod')).toBe('core/Pod');
    expect(k8sTypeKey('v1/Namespace')).toBe('core/Namespace');
  });

  it('leaves synthetic and already-keyed types untouched', () => {
    expect(k8sTypeKey('cm::Cluster')).toBe('cm::Cluster');
    expect(k8sTypeKey('apps/Deployment')).toBe('apps/Deployment');
  });

  it('is the verbatim type for every other provider', () => {
    expect(typeKeyOf('aws', 'AWS::EC2::Instance')).toBe('AWS::EC2::Instance');
    expect(typeKeyOf('azure', 'microsoft.compute/virtualmachines')).toBe('microsoft.compute/virtualmachines');
    expect(typeKeyOf('kubernetes', 'apps/v1/Deployment')).toBe('apps/Deployment');
  });
});

describe('urn', () => {
  it('builds cm:<provider>:<account>:<region|global>:<type>:<local>', () => {
    expect(
      buildUrn({ provider: 'aws', account: '123456789012', region: 'eu-west-1', type: 'AWS::EC2::Instance', local: 'i-1' }),
    ).toBe('cm:aws:123456789012:eu-west-1:AWS::EC2::Instance:i-1');
    expect(buildUrn({ provider: 'aws', account: '123456789012', type: 'AWS::S3::Bucket', local: 'my-bucket' })).toBe(
      'cm:aws:123456789012:global:AWS::S3::Bucket:my-bucket',
    );
  });

  it('round-trips through parseUrn', () => {
    const parts = { provider: 'kubernetes', account: 'uid-1', region: 'global', type: 'apps/v1/Deployment', local: 'ns/web' } as const;
    expect(parseUrn(buildUrn(parts))).toEqual(parts);
    expect(parseUrn('cm:aws:1:eu-west-1:AWS::EC2::Instance:i-1')).toEqual({
      provider: 'aws',
      account: '1',
      region: 'eu-west-1',
      type: 'AWS::EC2::Instance',
      local: 'i-1',
    });
  });

  it('returns undefined for malformed urns', () => {
    expect(parseUrn('urn:aws:1:2:3:4')).toBeUndefined();
    expect(parseUrn('cm:aws:1')).toBeUndefined();
  });
});

describe('akas helpers', () => {
  it('addAkas returns a new deduplicated array and never mutates its input', () => {
    const akas = ['i-1'];
    const out = addAkas(akas, 'eni-1', 'i-1', '10.0.0.1');
    expect(out).toEqual(['i-1', 'eni-1', '10.0.0.1']);
    expect(akas).toEqual(['i-1']);
    expect(out).not.toBe(akas);
  });

  it('hasAka looks up akas and nativeId, never name', () => {
    const resource = { nativeId: 'arn:x', akas: ['i-1'], name: 'web' };
    expect(hasAka(resource, 'i-1')).toBe(true);
    expect(hasAka(resource, 'arn:x')).toBe(true);
    expect(hasAka(resource, 'web')).toBe(false);
  });
});

describe('canonicalJson / rawHash', () => {
  it('sorts object keys recursively and drops undefined values', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: undefined } })).toBe('{"a":{"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('hashes the canonical JSON so key order does not matter', async () => {
    expect(await rawHash({ a: 1, b: 2 })).toBe(await rawHash({ b: 2, a: 1 }));
    expect(await rawHash({ a: 1 })).not.toBe(await rawHash({ a: 2 }));
    expect(await rawHash({ a: 1 })).toMatch(/^[0-9a-f]{64}$/);
  });
});
