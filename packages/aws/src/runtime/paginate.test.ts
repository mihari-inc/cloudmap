// SPDX-License-Identifier: MIT
import { isCloudmapError } from '@mihari/cloudmap';
import { describe, expect, it, vi } from 'vitest';

import type { AwsApi, AwsCall, AwsResponse } from '../api/operations.js';
import { E_AWS_UNKNOWN_OPERATION, fetchItems, fetchPages } from './paginate.js';

const noSleep = { sleep: async (): Promise<void> => {}, random: (): number => 1 };

const apiOf = (responses: readonly AwsResponse[]): { api: AwsApi; calls: AwsCall[] } => {
  const calls: AwsCall[] = [];
  const api: AwsApi = {
    send: async (call) => {
      calls.push(call);
      return responses[calls.length - 1] ?? {};
    },
  };
  return { api, calls };
};

describe('fetchPages', () => {
  it('makes exactly one call for an unpaginated operation', async () => {
    const { api, calls } = apiOf([{ Account: '1' }]);
    const result = await fetchPages(api, 'sts:GetCallerIdentity', 'global', {}, noSleep);
    expect(result.pages).toEqual([{ Account: '1' }]);
    expect(calls).toEqual([{ operation: 'sts:GetCallerIdentity', region: 'global', input: {} }]);
    expect(result.truncated).toBe(false);
  });

  it('assembles every page and threads the token through', async () => {
    const { api, calls } = apiOf([
      { Reservations: [1], NextToken: 't1' },
      { Reservations: [2], NextToken: 't2' },
      { Reservations: [3] },
    ]);
    const result = await fetchPages(api, 'ec2:DescribeInstances', 'eu-west-1', { Filters: [] }, noSleep);
    expect(result.pages).toHaveLength(3);
    expect(calls.map((call) => call.input['NextToken'])).toEqual([undefined, 't1', 't2']);
    expect(calls[0]?.input).toEqual({ Filters: [], MaxResults: 1000 });
  });

  it('treats an empty token as the end of the listing', async () => {
    const { api, calls } = apiOf([{ NextToken: '' }, { NextToken: 'never-read' }]);
    await fetchPages(api, 'ec2:DescribeVpcs', 'eu-west-1', {}, noSleep);
    expect(calls).toHaveLength(1);
  });

  it('reads a nested output token', async () => {
    const { api, calls } = apiOf([{ DistributionList: { NextMarker: 'm1' } }, { DistributionList: {} }]);
    await fetchPages(api, 'cloudfront:ListDistributions', 'global', {}, noSleep);
    expect(calls.map((call) => call.input['Marker'])).toEqual([undefined, 'm1']);
  });

  it('threads every token of a multi-token paginator', async () => {
    const { api, calls } = apiOf([
      { NextRecordName: 'a.example.com.', NextRecordType: 'A' },
      {},
    ]);
    await fetchPages(api, 'route53:ListResourceRecordSets', 'global', { HostedZoneId: 'Z1' }, noSleep);
    expect(calls[1]?.input).toMatchObject({
      HostedZoneId: 'Z1',
      StartRecordName: 'a.example.com.',
      StartRecordType: 'A',
    });
    expect(calls[1]?.input['StartRecordIdentifier']).toBeUndefined();
  });

  it('stops at maxPages and reports the listing as truncated', async () => {
    const { api, calls } = apiOf(Array.from({ length: 10 }, () => ({ NextToken: 'more' })));
    const result = await fetchPages(api, 'ec2:DescribeInstances', 'eu-west-1', {}, { ...noSleep, maxPages: 3 });
    expect(calls).toHaveLength(3);
    expect(result.truncated).toBe(true);
  });

  it('retries a throttled page and then assembles the listing', async () => {
    const calls: string[] = [];
    const api: AwsApi = {
      send: async () => {
        calls.push('call');
        if (calls.length === 1) throw Object.assign(new Error('Rate exceeded'), { name: 'ThrottlingException' });
        return { Buckets: [] };
      },
    };
    const result = await fetchPages(api, 's3:ListBuckets', 'global', {}, noSleep);
    expect(calls).toHaveLength(2);
    expect(result.pages).toEqual([{ Buckets: [] }]);
  });

  it('rejects an operation absent from the catalogue rather than issuing it', async () => {
    const send = vi.fn();
    await expect(fetchPages({ send }, 'ec2:DeleteEverything', 'eu-west-1', {}, noSleep)).rejects.toSatisfy(
      (error: unknown) => isCloudmapError(error) && error.code === E_AWS_UNKNOWN_OPERATION,
    );
    expect(send).not.toHaveBeenCalled();
  });
});

describe('fetchItems', () => {
  it('concatenates the items of every page in order', async () => {
    const { api } = apiOf([
      { Vpcs: [{ VpcId: 'vpc-1' }], NextToken: 't' },
      { Vpcs: [{ VpcId: 'vpc-2' }, { VpcId: 'vpc-3' }] },
    ]);
    const result = await fetchItems(api, 'ec2:DescribeVpcs', 'eu-west-1', {}, 'Vpcs', noSleep);
    expect(result.items.map((item) => item['VpcId'])).toEqual(['vpc-1', 'vpc-2', 'vpc-3']);
    expect(result.truncated).toBe(false);
  });

  it('returns an empty list when the member is missing', async () => {
    const { api } = apiOf([{}]);
    const result = await fetchItems(api, 'ec2:DescribeVpcs', 'eu-west-1', {}, 'Vpcs', noSleep);
    expect(result.items).toEqual([]);
  });
});
