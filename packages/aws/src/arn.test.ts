// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { arnAccount, arnRegion, buildArn, cfnTypeFromArn, isArn, parseArn, regionOfZone } from './arn.js';

describe('parseArn', () => {
  it('splits a slash-separated resource into type and id', () => {
    expect(parseArn('arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc')).toEqual({
      partition: 'aws',
      service: 'ec2',
      region: 'eu-west-1',
      account: '123456789012',
      resource: 'instance/i-0abc',
      resourceType: 'instance',
      resourceId: 'i-0abc',
    });
  });

  it('splits a colon-separated resource into type and id', () => {
    expect(parseArn('arn:aws:lambda:eu-west-1:123456789012:function:api')).toMatchObject({
      resourceType: 'function',
      resourceId: 'api',
    });
  });

  it('keeps the whole resource when there is no type prefix', () => {
    expect(parseArn('arn:aws:s3:::my-bucket')).toMatchObject({
      region: '',
      account: '',
      resourceType: '',
      resourceId: 'my-bucket',
    });
  });

  it('keeps colons inside the resource id', () => {
    expect(parseArn('arn:aws:lambda:eu-west-1:123456789012:function:api:PROD')?.resourceId).toBe('api:PROD');
  });

  it('rejects non-ARNs and truncated ARNs', () => {
    expect(parseArn('i-0abc')).toBeUndefined();
    expect(parseArn('arn:aws:ec2:eu-west-1:123456789012')).toBeUndefined();
    expect(parseArn('arn:aws:ec2:eu-west-1:123456789012:')).toBeUndefined();
    expect(isArn('arn:aws:ec2:eu-west-1:123456789012:instance/i-0abc')).toBe(true);
    expect(isArn('nope')).toBe(false);
  });
});

describe('buildArn', () => {
  it('builds a regional ARN', () => {
    expect(buildArn({ service: 'ec2', region: 'eu-west-1', account: '123456789012', resource: 'vpc/vpc-1' })).toBe(
      'arn:aws:ec2:eu-west-1:123456789012:vpc/vpc-1',
    );
  });

  it('leaves region and account empty for a global ARN and honours the partition', () => {
    expect(buildArn({ partition: 'aws-cn', service: 's3', resource: 'bucket' })).toBe('arn:aws-cn:s3:::bucket');
  });

  it('round-trips through parseArn', () => {
    const arn = buildArn({ service: 'elasticloadbalancing', region: 'eu-west-1', account: '1', resource: 'loadbalancer/app/a/b' });
    expect(parseArn(arn)?.resource).toBe('loadbalancer/app/a/b');
  });
});

describe('arn helpers', () => {
  it('reads region and account, treating empty fields as absent', () => {
    expect(arnRegion('arn:aws:ec2:eu-west-1:1:vpc/vpc-1')).toBe('eu-west-1');
    expect(arnRegion('arn:aws:s3:::bucket')).toBeUndefined();
    expect(arnAccount('arn:aws:ec2:eu-west-1:1:vpc/vpc-1')).toBe('1');
    expect(arnAccount('arn:aws:s3:::bucket')).toBeUndefined();
  });

  it('derives a region from a zone name', () => {
    expect(regionOfZone('eu-west-1a')).toBe('eu-west-1');
    expect(regionOfZone('ap-southeast-4c')).toBe('ap-southeast-4');
    expect(regionOfZone('nonsense')).toBeUndefined();
  });
});

describe('cfnTypeFromArn', () => {
  it('maps a handled service onto its CloudFormation name', () => {
    expect(cfnTypeFromArn('arn:aws:ec2:eu-west-1:1:instance/i-1')).toBe('AWS::EC2::Instance');
    expect(cfnTypeFromArn('arn:aws:dynamodb:eu-west-1:1:table/orders')).toBe('AWS::DynamoDB::Table');
  });

  it('maps an un-handled service through the namespace table', () => {
    expect(cfnTypeFromArn('arn:aws:elasticfilesystem:eu-west-1:1:file-system/fs-1')).toBe('AWS::EFS::FileSystem');
    expect(cfnTypeFromArn('arn:aws:states:eu-west-1:1:stateMachine:orders')).toBe('AWS::StepFunctions::StateMachine');
  });

  it('upper-cases an unknown service namespace', () => {
    expect(cfnTypeFromArn('arn:aws:qldb:eu-west-1:1:ledger/l1')).toBe('AWS::QLDB::Ledger');
  });

  it('returns undefined when the ARN carries no resource type', () => {
    expect(cfnTypeFromArn('arn:aws:s3:::bucket')).toBeUndefined();
    expect(cfnTypeFromArn('not-an-arn')).toBeUndefined();
  });
});
