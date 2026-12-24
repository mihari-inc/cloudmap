// SPDX-License-Identifier: MIT

/**
 * The adapter cannot issue a command the shipped policy does not authorise.
 *
 * `policy-coverage.test.ts` proves the *catalogue* and `policies.aws` agree.
 * This file closes the remaining gap: that the catalogue rows correspond to real
 * SDK command classes the adapter can actually construct, that the registry
 * knows every package they live in and no other, and that the two IAM calls the
 * self-check adds are themselves inside the `CloudmapSelfCheck` statement.
 */
import { AWS_SELF_CHECK_SID, awsPolicyActions, awsPolicyStatement } from '@mihari/cloudmap/policy';
import { describe, expect, it } from 'vitest';

import { OPERATIONS } from '../api/operations.js';
import { IAM_CLIENT, SDK_PACKAGES, sdkClientClass, sdkCommandClass } from './sdk.js';
import { SELF_CHECK_OPERATIONS } from './simulate.js';

/** Every command the adapter can construct: the catalogue plus the self-check probe. */
const ISSUABLE = Object.freeze([
  ...OPERATIONS.map((operation) => ({ client: operation.client, command: operation.command, action: operation.action })),
  ...SELF_CHECK_OPERATIONS.map((entry) => ({ client: entry.client, command: entry.command, action: entry.action })),
]);

const asList = (value: string | readonly string[] | undefined): readonly string[] =>
  value === undefined ? [] : typeof value === 'string' ? [value] : [...value];

describe('adapter conformance', () => {
  it('constructs every issuable command from its own SDK package', async () => {
    const missing: string[] = [];
    for (const entry of ISSUABLE) {
      const command = await sdkCommandClass(entry.client, entry.command).catch(() => undefined);
      if (typeof command !== 'function') missing.push(`${entry.client}#${entry.command}`);
    }
    expect(missing).toEqual([]);
  });

  it('resolves the client class of every package it can load', async () => {
    const missing: string[] = [];
    for (const packageName of SDK_PACKAGES) {
      const client = await sdkClientClass(packageName).catch(() => undefined);
      if (typeof client !== 'function') missing.push(packageName);
    }
    expect(missing).toEqual([]);
  });

  it('knows exactly the packages the catalogue and the self-check name', () => {
    const needed = new Set([...OPERATIONS.map((operation) => operation.client), ...SELF_CHECK_OPERATIONS.map((entry) => entry.client)]);
    expect([...SDK_PACKAGES].sort()).toEqual([...needed].sort());
  });

  it('authorises every issuable command in the shipped policy', () => {
    const granted = new Set(awsPolicyActions());
    const excess = [...new Set(ISSUABLE.map((entry) => entry.action))].filter((action) => !granted.has(action)).sort();
    expect(excess).toEqual([]);
  });

  it('keeps the two self-check actions inside the CloudmapSelfCheck statement', () => {
    const selfCheck = new Set(asList(awsPolicyStatement(AWS_SELF_CHECK_SID)?.Action));
    expect(SELF_CHECK_OPERATIONS.every((entry) => selfCheck.has(entry.action))).toBe(true);
  });

  it('adds no inventory action beyond the catalogue, so the IAM client stays the self-check\'s alone', () => {
    const inventoryClients = new Set(OPERATIONS.map((operation) => operation.client));
    expect(inventoryClients.has(IAM_CLIENT)).toBe(false);
  });
});
