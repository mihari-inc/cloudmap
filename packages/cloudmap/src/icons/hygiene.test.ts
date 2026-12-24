// SPDX-License-Identifier: MIT
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ICON_ATTRIBUTIONS, iconAttributions } from './attribution.js';
import { K8S_ICONS } from './picks.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..', '..');

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? (name === 'node_modules' || name === 'dist' ? [] : walk(full)) : [full];
  });

// Assembled so this file does not match its own grep.
const VENDOR_PACKAGE = ['aws', 'icons'].join('-');
const VENDOR_DIRS = ['aws', 'azure', 'gcp'];

describe('no vendor artwork in the package', () => {
  const sources = walk(join(packageRoot, 'src'));

  it(`no source file mentions ${VENDOR_PACKAGE}`, () => {
    const offenders = sources.filter((f) => readFileSync(f, 'utf8').includes(VENDOR_PACKAGE));
    expect(offenders.map((f) => relative(packageRoot, f))).toEqual([]);
  });

  it('the only SVG files under src are the vendored Kubernetes icons', () => {
    const svgs = sources.filter((f) => f.endsWith('.svg')).map((f) => relative(here, f));
    expect(svgs.length).toBe(K8S_ICONS.length);
    for (const svg of svgs) expect(svg.startsWith('k8s/')).toBe(true);
    for (const dir of VENDOR_DIRS) expect(svgs.some((f) => f.startsWith(`${dir}/`))).toBe(false);
  });

  it('the vendored Kubernetes icons ship with their LICENSE and manifest', () => {
    expect(readFileSync(join(here, 'k8s', 'LICENSE'), 'utf8')).toContain('Apache License');
    const manifest = JSON.parse(readFileSync(join(here, 'k8s', 'manifest.json'), 'utf8')) as {
      commit: string;
      files: Record<string, { sha256: string; path: string }>;
    };
    expect(manifest.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(Object.keys(manifest.files).sort()).toEqual([...K8S_ICONS].map((i) => i.name).sort());
  });
});

describe('attribution list for an About panel', () => {
  it('names the three Tier-1 sets and the cloudmap tiles with SPDX ids and sources', () => {
    const names = ICON_ATTRIBUTIONS.map((a) => a.name);
    expect(names).toEqual(expect.arrayContaining(['Lucide', 'Carbon Icons', 'Kubernetes Icons Set', 'cloudmap tiles']));
    for (const a of ICON_ATTRIBUTIONS) {
      expect(a.spdx.length).toBeGreaterThan(0);
      expect(a.source).toMatch(/^https:\/\//);
      expect(a.count).toBeGreaterThan(0);
    }
    expect(Object.isFrozen(ICON_ATTRIBUTIONS)).toBe(true);
  });

  it('iconAttributions() appends registered vendor sets', () => {
    expect(iconAttributions().length).toBe(ICON_ATTRIBUTIONS.length);
  });
});
