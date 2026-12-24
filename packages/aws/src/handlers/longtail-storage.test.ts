// SPDX-License-Identifier: MIT

/** EFS, FSx and ECR: the three storage-shaped handlers of FR-DIS-15. */
import { resourceId } from '@mihari/cloudmap';
import { describe, expect, it } from 'vitest';

import { ECR_FIXTURE, EFS_FIXTURE, FSX_FIXTURE, LONGTAIL_ARNS } from '../__fixtures__/longtail.js';
import { nodeContext } from '../normalize/node.js';
import { awsFailure, createRecordedApi } from '../testing.js';
import { ecrHandler } from './ecr.js';
import { efsHandler } from './efs.js';
import { fsxHandler } from './fsx.js';
import type { ScanContext } from './runtime.js';

const ACCOUNT = '123456789012';
const REGION = 'eu-west-1';

const ctx = (responses: Parameters<typeof createRecordedApi>[0]): ScanContext => ({
  api: createRecordedApi(responses),
  node: nodeContext({ account: ACCOUNT, observedAt: '2026-09-09T00:00:00.000Z' }),
  region: REGION,
  paginate: { sleep: async (): Promise<void> => {}, random: (): number => 1 },
  envHeuristic: true,
});

const subnetId = (name: string): Promise<string> =>
  resourceId('aws', 'AWS::EC2::Subnet', ACCOUNT, `arn:aws:ec2:${REGION}:${ACCOUNT}:subnet/${name}`);

describe('efs handler', () => {
  it('emits one volume node per file system, named by its Name member', async () => {
    const batch = await efsHandler.run(ctx(EFS_FIXTURE));
    expect(batch.resources).toHaveLength(1);
    const fileSystem = batch.resources[0];
    expect(fileSystem?.nativeId).toBe(LONGTAIL_ARNS.fileSystem);
    expect(fileSystem?.kind).toBe('volume');
    expect(fileSystem?.name).toBe('shared-state');
    expect(fileSystem?.tags).toEqual({ env: 'prod' });
    expect(fileSystem?.state).toBe('available');
  });

  it('reports the size in gigabytes rather than the API bytes', async () => {
    const batch = await efsHandler.run(ctx(EFS_FIXTURE));
    expect(batch.resources[0]?.size?.storageGb).toBe(10);
  });

  it('places the file system in its first mount target subnet and keeps every mount target address', async () => {
    const batch = await efsHandler.run(ctx(EFS_FIXTURE));
    const first = await subnetId('subnet-a');
    expect(batch.resources[0]?.placement?.subnetId).toBe(first);
    expect(batch.resources[0]?.network?.privateIps).toEqual(['10.0.1.10', '10.0.2.10']);
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'contains', from: first, to: batch.resources[0]?.id }),
    );
  });

  it('attaches the file system to every further mount target subnet', async () => {
    const batch = await efsHandler.run(ctx(EFS_FIXTURE));
    const second = await subnetId('subnet-b');
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'attached_to', from: batch.resources[0]?.id, to: second }),
    );
  });

  it('keeps the file system when the mount targets are denied, and says so', async () => {
    const batch = await efsHandler.run(ctx({ ...EFS_FIXTURE, 'efs:DescribeMountTargets': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toHaveLength(1);
    expect(batch.resources[0]?.placement).toBeUndefined();
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'efs', status: 'denied' }));
  });

  it('reports a denial as a coverage row instead of throwing', async () => {
    const batch = await efsHandler.run(ctx({ 'efs:DescribeFileSystems': awsFailure('AccessDenied') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'efs', status: 'denied' }));
  });
});

describe('fsx handler', () => {
  it('emits one volume node with its storage capacity and DNS name', async () => {
    const batch = await fsxHandler.run(ctx(FSX_FIXTURE));
    const fileSystem = batch.resources[0];
    expect(fileSystem?.nativeId).toBe(LONGTAIL_ARNS.fsxFileSystem);
    expect(fileSystem?.kind).toBe('volume');
    expect(fileSystem?.name).toBe('home-shares');
    expect(fileSystem?.size?.storageGb).toBe(300);
    expect(fileSystem?.network?.dnsNames).toEqual(['amznfsx1234.corp.example']);
    expect(fileSystem?.state).toBe('available');
  });

  it('places the file system in its first subnet', async () => {
    const batch = await fsxHandler.run(ctx(FSX_FIXTURE));
    const first = await subnetId('subnet-a');
    expect(batch.resources[0]?.placement?.subnetId).toBe(first);
    expect(batch.relationships).toContainEqual(
      expect.objectContaining({ type: 'contains', from: first, to: batch.resources[0]?.id }),
    );
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await fsxHandler.run(ctx({ 'fsx:DescribeFileSystems': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'fsx', status: 'denied' }));
  });
});

describe('ecr handler', () => {
  it('emits one registry node whose URI is an aka, so an image reference resolves to it', async () => {
    const batch = await ecrHandler.run(ctx(ECR_FIXTURE));
    const repository = batch.resources[0];
    expect(repository?.nativeId).toBe(LONGTAIL_ARNS.repository);
    expect(repository?.kind).toBe('registry');
    expect(repository?.name).toBe('web');
    expect(repository?.akas).toContain(`${ACCOUNT}.dkr.ecr.${REGION}.amazonaws.com/web`);
    expect(repository?.state).toBe('available');
  });

  it('reports a denial as a coverage row', async () => {
    const batch = await ecrHandler.run(ctx({ 'ecr:DescribeRepositories': awsFailure('AccessDeniedException') }));
    expect(batch.resources).toEqual([]);
    expect(batch.coverage).toContainEqual(expect.objectContaining({ service: 'ecr', status: 'denied' }));
  });
});
