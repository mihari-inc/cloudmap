// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { nodeContext } from '../normalize/node.js';
import { createRecordedApi } from '../testing.js';
import { scanTagIndex, unknownTaggedNodes } from './tagging.js';
import type { ScanContext } from './runtime.js';

const ctx = (responses: Parameters<typeof createRecordedApi>[0], region = 'eu-west-1'): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: '123456789012', observedAt: '2026-09-09T00:00:00.000Z' }),
  region,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const EFS = 'arn:aws:elasticfilesystem:eu-west-1:123456789012:file-system/fs-1';
const KINESIS = 'arn:aws:kinesis:eu-west-1:123456789012:stream/events';
const INSTANCE = 'arn:aws:ec2:eu-west-1:123456789012:instance/i-1';

const INDEX = {
  'tag:GetResources': {
    ResourceTagMappingList: [
      { ResourceARN: INSTANCE, Tags: [{ Key: 'Name', Value: 'web' }] },
      { ResourceARN: EFS, Tags: [{ Key: 'Name', Value: 'shared' }] },
      { ResourceARN: KINESIS, Tags: [] },
    ],
  },
};

describe('scanTagIndex', () => {
  it('lists every tagged ARN with its tags and an ok row', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    expect(index.tagged.map((item) => item.arn)).toEqual([INSTANCE, EFS, KINESIS]);
    expect(index.tagged[1]?.tags).toEqual({ Name: 'shared' });
    expect(index.coverage).toContainEqual({ provider: 'aws', region: 'eu-west-1', service: 'tag', status: 'ok', rows: 3 });
  });

  it('reports a denial instead of throwing', async () => {
    const index = await scanTagIndex(ctx({ 'tag:GetResources': Object.assign(new Error('no'), { name: 'AccessDenied' }) }));
    expect(index.tagged).toEqual([]);
    expect(index.coverage[0]).toMatchObject({ service: 'tag', status: 'denied' });
  });
});

describe('unknownTaggedNodes', () => {
  it('emits a node of kind unknown for every ARN no handler produced', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    const extra = await unknownTaggedNodes(ctx({}), index.tagged, new Set([INSTANCE]));
    expect(extra.resources.map((resource) => resource.nativeId)).toEqual([EFS, KINESIS]);
    expect(new Set(extra.resources.map((resource) => resource.kind))).toEqual(new Set(['unknown']));
  });

  it('keeps the category the registry knows, so the glyph and the grouping still work', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    const extra = await unknownTaggedNodes(ctx({}), index.tagged, new Set());
    const efs = extra.resources.find((resource) => resource.nativeId === EFS);
    expect(efs?.type).toBe('AWS::EFS::FileSystem');
    expect(efs?.category).toBe('storage');
    expect(efs?.name).toBe('shared');
  });

  it('names the ARN when there is no Name tag', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    const extra = await unknownTaggedNodes(ctx({}), index.tagged, new Set());
    expect(extra.resources.find((resource) => resource.nativeId === KINESIS)?.name).toBe('events');
  });

  it('reports one unsupported coverage row per uncovered service', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    const extra = await unknownTaggedNodes(ctx({}), index.tagged, new Set([INSTANCE]));
    expect(extra.coverage.map((row) => row.service)).toEqual(['elasticfilesystem', 'kinesis']);
    expect(extra.coverage.every((row) => row.status === 'unsupported' && row.rows === 1)).toBe(true);
  });

  it('emits nothing when every tagged ARN was already produced', async () => {
    const index = await scanTagIndex(ctx(INDEX));
    const extra = await unknownTaggedNodes(ctx({}), index.tagged, new Set([INSTANCE, EFS, KINESIS]));
    expect(extra).toEqual({ resources: [], coverage: [] });
  });
});
