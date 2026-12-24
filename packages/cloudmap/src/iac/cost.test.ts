// SPDX-License-Identifier: MIT
/**
 * The IaC importer is the only producer the dev/demo estate has, and until this
 * file existed it dropped every fact a cost model asks for: `instance_type`,
 * `instance_class`, `engine`, `multi_az`, `allocated_storage` and an EBS
 * volume's `type`/`size` all sat in the state file and none of them reached
 * `Resource.cost.hints`. The consequence was measured end to end — 158 of 178
 * resources on the demo estate reported "not priced" while the state file that
 * produced them carried the answers in plain text.
 *
 * These cases pin the two halves of the rule: every fact that IS in the state
 * is forwarded under the key its own cost model names, and a fact that is NOT
 * in the state stays absent rather than being defaulted into a confident wrong
 * price.
 */
import { describe, expect, it } from 'vitest';

import { costFactsOf } from './cost.js';

describe('costFactsOf', () => {
  it('reads an EC2 instance type under the key aws-instance.json asks for', () => {
    expect(costFactsOf('AWS::EC2::Instance', { instance_type: 't3.medium' })).toEqual({
      hints: { instanceType: 't3.medium' },
    });
  });

  it('reads an EBS volume type AND size — the two ebs.storage needs', () => {
    expect(costFactsOf('AWS::EC2::Volume', { type: 'gp3', size: 200 })).toEqual({
      hints: { volumeType: 'gp3' },
      size: { storageGb: 200 },
    });
  });

  it('reads an RDS class, engine, multi-AZ flag and allocated storage', () => {
    expect(
      costFactsOf('AWS::RDS::DBInstance', {
        instance_class: 'db.t3.medium',
        engine: 'postgres',
        multi_az: true,
        allocated_storage: 100,
      }),
    ).toEqual({
      hints: { instanceClass: 'db.t3.medium', engine: 'postgres', multiAz: 'true' },
      size: { storageGb: 100 },
    });
  });

  it('spells multiAz as the string aws-database.json maps, not as a boolean', () => {
    // The model's map is { "false": "Single-AZ", "true": "Multi-AZ" } — keyed by
    // STRING. A boolean hint would miss the map and leave the component unpriced.
    const facts = costFactsOf('AWS::RDS::DBInstance', { instance_class: 'db.m6i.large', engine: 'mysql', multi_az: false });
    expect(facts.hints?.['multiAz']).toBe('false');
  });

  it('omits a fact the state does not carry rather than inventing it', () => {
    // No instance_type in the state → no hint. The estimator then asks NO query
    // and reports the component unpriced, which is the honest answer.
    expect(costFactsOf('AWS::EC2::Instance', { tags: { env: 'prod' } })).toEqual({});
    expect(costFactsOf('AWS::EC2::Volume', {})).toEqual({});
  });

  it('never defaults an EBS volume type to gp3', () => {
    const facts = costFactsOf('AWS::EC2::Volume', { size: 50 });
    expect(facts.hints).toBeUndefined();
    expect(facts.size).toEqual({ storageGb: 50 });
  });

  it('says nothing about a type that has no cost model', () => {
    expect(costFactsOf('AWS::EC2::SecurityGroup', { name: 'web' })).toEqual({});
    expect(costFactsOf('AWS::DynamoDB::Table', { name: 'sessions' })).toEqual({});
  });

  it('rejects a non-finite or negative size rather than passing it on', () => {
    expect(costFactsOf('AWS::EC2::Volume', { type: 'gp3', size: -5 })).toEqual({ hints: { volumeType: 'gp3' } });
    expect(costFactsOf('AWS::EC2::Volume', { type: 'gp3', size: 'big' })).toEqual({ hints: { volumeType: 'gp3' } });
  });
});
