// SPDX-License-Identifier: MIT
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * Every `optionalDependency` is loaded by a dynamic `import()` inside a
 * try/catch, so a consumer who did not install it degrades instead of crashing.
 * A bundler does not know that: Vite statically analyses the specifier and
 * fails the entire transform of any application importing the subpath, which is
 * how a missing `@dagrejs/dagre` took down a whole dashboard rather than falling
 * back. `/* @vite-ignore *\/` is what tells it to leave the import alone.
 */
const OPTIONAL = ['@dagrejs/dagre', '@resvg/resvg-js', '@aws-sdk/client-pricing'] as const;

const sources = (dir: string): readonly string[] =>
  readdirSync(dir).flatMap((entry) => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return path.endsWith('.ts') && !path.endsWith('.test.ts') ? [path] : [];
  });

describe('optional dependencies', () => {
  const files = sources(new URL('.', import.meta.url).pathname);

  it.each(OPTIONAL)('imports %s with a bundler-ignore marker', (name) => {
    const importing = files.filter((file) => readFileSync(file, 'utf8').includes(`import(`) && readFileSync(file, 'utf8').includes(name));
    expect(importing.length).toBeGreaterThan(0);
    for (const file of importing) {
      const text = readFileSync(file, 'utf8');
      const bare = new RegExp(String.raw`import\(\s*['"]${name.replace('/', '\\/')}['"]`);
      expect(bare.test(text), `${file} imports ${name} without /* @vite-ignore */`).toBe(false);
    }
  });
});
