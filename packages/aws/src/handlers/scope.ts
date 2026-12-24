// SPDX-License-Identifier: MIT

/**
 * Who the scan is, where it can look, and the two synthetic container levels.
 *
 * The identity comes from `sts:GetCallerIdentity` and nothing else: the account
 * and the partition are read from the caller's own ARN, never configured. The
 * region list comes from `ec2:DescribeRegions` first — 05-TECH-DOC.md §12.1
 * pins that order so a customer using the managed `SecurityAudit` policy, which
 * grants `ec2:Describe*` but not `account:ListRegions`, is not denied on the
 * very first call. `account:ListRegions` is then attempted for the opt-in
 * states, and its `AccessDenied` is a silent skip, not a coverage row.
 */
import type { Coverage, Resource } from '@mihari/cloudmap';

import { parseArn } from '../arn.js';
import { GLOBAL_REGION } from '../api/operations.js';
import { buildNode } from '../normalize/node.js';
import { ACCOUNT_TYPE, REGION_TYPE } from '../normalize/registry.js';
import { readString } from '../read.js';
import { accountNativeId, regionNativeId } from './refs.js';
import { getOne, listItems, okRow } from './runtime.js';
import type { ScanContext } from './runtime.js';

/** Who the credentials belong to. */
export interface CallerIdentity {
  readonly account: string;
  readonly partition: string;
  /** The caller's ARN, as `sts:GetCallerIdentity` returned it. */
  readonly arn: string;
}

/** A caller identity plus the coverage the lookup produced. */
export interface IdentityResult {
  readonly identity: CallerIdentity | undefined;
  readonly coverage: readonly Coverage[];
}

/**
 * Reads the caller identity.
 *
 * @param ctx - a scan context in the {@link GLOBAL_REGION}.
 * @returns the identity, or `undefined` with a coverage row when STS refused.
 */
export const readIdentity = async (ctx: ScanContext): Promise<IdentityResult> => {
  const response = await getOne(ctx, 'sts', 'sts:GetCallerIdentity', {});
  const account = readString(response.value, 'Account');
  const arn = readString(response.value, 'Arn');
  if (account === undefined || arn === undefined) return { identity: undefined, coverage: response.coverage };
  return {
    identity: { account, arn, partition: parseArn(arn)?.partition ?? 'aws' },
    coverage: [...response.coverage, okRow(ctx, 'sts', 1)],
  };
};

/** Regions the account can use, and the coverage the lookups produced. */
export interface RegionResult {
  readonly regions: readonly string[];
  readonly coverage: readonly Coverage[];
}

/**
 * Lists the regions of the account.
 *
 * @param ctx - a scan context in the {@link GLOBAL_REGION}.
 * @returns the region names; empty with a coverage row when EC2 refused.
 */
export const readRegions = async (ctx: ScanContext): Promise<RegionResult> => {
  const listed = await listItems(ctx, 'ec2', 'ec2:DescribeRegions', {}, 'Regions');
  const regions = listed.value.flatMap((item) => {
    const name = readString(item, 'RegionName');
    return name === undefined ? [] : [name];
  });
  // Optional: adds only the ENABLING/DISABLING state of opt-in regions, so a
  // denial is a silent skip rather than a coverage row (05-TECH-DOC.md §12.1).
  const optIn = await listItems(ctx, 'account', 'account:ListRegions', {}, 'Regions');
  const enabled = optIn.value.flatMap((item) => {
    const status = readString(item, 'RegionOptStatus');
    const name = readString(item, 'RegionName');
    return name === undefined || status === 'DISABLED' ? [] : [name];
  });
  const merged = enabled.length === 0 ? regions : regions.filter((region) => enabled.includes(region));
  return { regions: merged, coverage: [...listed.coverage, okRow(ctx, 'ec2', merged.length)] };
};

/**
 * The account node and one region node per scanned region, plus `global`.
 *
 * These are the two synthetic container levels of the AWS chain
 * (03-ARCHITECTURE.md §6.1): without them a VPC would have no parent and the
 * global services would have nowhere to sit.
 *
 * @param ctx - a scan context in the {@link GLOBAL_REGION}.
 * @param regions - the regions this run scanned.
 * @returns the container nodes, outermost first.
 */
export const scopeNodes = async (ctx: ScanContext, regions: readonly string[]): Promise<readonly Resource[]> => {
  const account = await buildNode(ctx.node, {
    type: ACCOUNT_TYPE,
    nativeId: accountNativeId(ctx),
    name: ctx.node.account,
    akas: [ctx.node.account],
    state: 'available',
    tags: {},
    raw: { Id: ctx.node.account, Arn: accountNativeId(ctx), Status: 'ACTIVE' },
  });
  const names = Array.from(new Set([...regions, GLOBAL_REGION])).sort();
  const regionNodes = await Promise.all(
    names.map((region) =>
      buildNode(ctx.node, {
        type: REGION_TYPE,
        nativeId: regionNativeId(ctx, region),
        name: region,
        akas: [region],
        ...(region === GLOBAL_REGION ? {} : { region }),
        state: 'available',
        tags: {},
        raw: { RegionName: region },
      }),
    ),
  );
  return [account, ...regionNodes];
};
