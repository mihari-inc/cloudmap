// SPDX-License-Identifier: MIT
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { fixture, runCli, tempDir } from '../testing.js';

const SNAPSHOT = fixture('snapshots/aws-small.json');
const CACHE = fixture('pricing/aws-small-prices.json');

describe('cloudmap price', () => {
  it('prices the estate from the cache, deterministically', async () => {
    const result = await runCli(['price', SNAPSHOT, '--cache', CACHE]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain('Estimated list price');
    // 2 x t3.medium (730 x 0.0456) + ALB hours (730 x 0.027) + db.m6g.large (730 x 0.203).
    expect(result.stdout).toContain('≈ €234.48/mo (list)');
  });

  it('prints its assumptions inside the document, not beside it', async () => {
    const result = await runCli(['price', SNAPSHOT, '--cache', CACHE]);
    expect(result.stdout).toContain('Assumptions: 730 hours per month;');
    expect(result.stdout).toMatch(/no committed-use or savings-plan discount/);
    expect(result.stdout).toMatch(/no tax/);
    expect(result.stdout).toMatch(/A list price is not a bill/);
  });

  it('keeps the usage-dependent components out of the total and says how many there are', async () => {
    const result = await runCli(['price', SNAPSHOT, '--cache', CACHE]);
    expect(result.stdout).toContain('depends on usage');
    expect(result.stdout).toContain('4 components depend on usage and are NOT in this total');
    expect(result.stdout).toContain('7 resources have no cost model in this build');
  });

  it('says on stderr that it asked no vendor anything', async () => {
    const result = await runCli(['price', SNAPSHOT, '--cache', CACHE]);
    expect(result.stderr).toContain('no request was made');
  });

  it('emits the same breakdown as JSON', async () => {
    const result = await runCli(['price', SNAPSHOT, '--cache', CACHE, '--format', 'json']);
    expect(result.exitCode).toBe(0);
    const document = JSON.parse(result.stdout) as {
      currency: string;
      assumptions: string[];
      total: { knownMonthly: number; usageDependentCount: number; unpricedCount: number; label: string };
      estimates: { components: { id: string; monthly: number | null; confidence: string | null; display: string }[] }[];
    };
    expect(document.currency).toBe('EUR');
    expect(document.assumptions).toContain('730 hours per month');
    expect(document.total.knownMonthly).toBeCloseTo(234.476, 6);
    expect(document.total.usageDependentCount).toBe(4);
    expect(document.total.unpricedCount).toBe(0);
    const usageComponents = document.estimates.flatMap((one) => one.components).filter((one) => one.confidence === 'usage');
    expect(usageComponents.length).toBe(4);
    for (const one of usageComponents) {
      expect(one.monthly).toBeNull();
      expect(one.display).toBe('depends on usage');
    }
  });

  it('promotes a usage component when the operator types the quantity', async () => {
    const workspace = await tempDir();
    try {
      const usage = join(workspace.path, 'usage.json');
      await writeFile(usage, JSON.stringify({ 'rds.storage': 100 }), 'utf8');
      const result = await runCli(['price', SNAPSHOT, '--cache', CACHE, '--usage', usage, '--format', 'json']);
      expect(result.exitCode).toBe(0);
      const document = JSON.parse(result.stdout) as { total: { knownMonthly: number; usageDependentCount: number } };
      // 100 GB-Mo x €0.127 joins the total, and one unknown becomes an assumption.
      expect(document.total.knownMonthly).toBeCloseTo(247.176, 6);
      expect(document.total.usageDependentCount).toBe(3);
    } finally {
      await workspace.cleanup();
    }
  });

  it('refuses a negative typed quantity', async () => {
    const workspace = await tempDir();
    try {
      const usage = join(workspace.path, 'usage.json');
      await writeFile(usage, JSON.stringify({ 'rds.storage': -5 }), 'utf8');
      const result = await runCli(['price', SNAPSHOT, '--cache', CACHE, '--usage', usage]);
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toMatch(/non-negative/);
    } finally {
      await workspace.cleanup();
    }
  });

  it('says how to create a cache instead of printing an ENOENT', async () => {
    const workspace = await tempDir();
    try {
      const result = await runCli(['price', SNAPSHOT, '--cache', join(workspace.path, 'absent.json')]);
      expect(result.exitCode).toBe(3);
      expect(result.stderr).toMatch(/cloudmap price sync/);
    } finally {
      await workspace.cleanup();
    }
  });

  it('names the snapshot it wants when given none', async () => {
    const result = await runCli(['price']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/pass the snapshot to price/);
  });
});

describe('cloudmap price sync', () => {
  it('fetches nothing when the cache already covers the estate', async () => {
    const result = await runCli(['price', 'sync', SNAPSHOT, '--cache', CACHE]);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain('already covers every product');
  });

  it('refuses to mix currencies rather than converting at an undated rate', async () => {
    const workspace = await tempDir();
    try {
      const cache = join(workspace.path, 'empty-eur.json');
      await writeFile(cache, JSON.stringify({ version: 1, currency: 'EUR', asOf: '2026-09-01T00:00:00Z', prices: [] }), 'utf8');
      const result = await runCli(['price', 'sync', SNAPSHOT, '--cache', cache]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/publishes USD only/);
    } finally {
      await workspace.cleanup();
    }
  });

  it('reports the optional AWS client as a missing capability, with the command to fix it', async () => {
    const workspace = await tempDir();
    try {
      const cache = join(workspace.path, 'empty-usd.json');
      await writeFile(cache, JSON.stringify({ version: 1, currency: 'USD', asOf: '2026-09-01T00:00:00Z', prices: [] }), 'utf8');
      const result = await runCli(['price', 'sync', SNAPSHOT, '--cache', cache]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toMatch(/@aws-sdk\/client-pricing/);
    } finally {
      await workspace.cleanup();
    }
  });

  it('names the snapshot it wants when given none', async () => {
    const result = await runCli(['price', 'sync']);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toMatch(/pass the snapshot whose products/);
  });
});
