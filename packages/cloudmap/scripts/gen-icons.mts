// SPDX-License-Identifier: MIT
/**
 * Generates `src/icons/tier1.generated.ts`: the Tier-1 sprite table cherry-picked
 * at build time from `@iconify-json/lucide` (ISC) and `@iconify-json/carbon`
 * (Apache-2.0), plus the Kubernetes community icons vendored under `src/icons/k8s/`
 * (Apache-2.0 option of their dual licence). The icon packages stay devDependencies.
 *
 *   pnpm --filter @mihari/cloudmap run gen:icons              # regenerate from local inputs (no network)
 *   pnpm --filter @mihari/cloudmap run gen:icons -- --fetch-k8s  # re-download the pinned Kubernetes SVGs first
 *
 * Symbol ids are `ic-<set>-<name>`; refs are `lu:` / `cb:` / `k8s:`.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { CARBON_IDS, K8S_COMMUNITY_COMMIT, K8S_COMMUNITY_REPO, K8S_ICONS, LUCIDE_SLUGS } from '../src/icons/picks.js';
import type { K8sIconPick } from '../src/icons/picks.js';
import { assertValidSymbol, symbolIdOf } from '../src/icons/symbol.js';
import type { IconSymbol } from '../src/icons/symbol.js';

/** Bump when the row shape or the cleaning rules change. */
const GENERATOR_VERSION = '1';
const SCRIPT = 'scripts/gen-icons.mts';
const OUTPUT = new URL('../src/icons/tier1.generated.ts', import.meta.url);
const K8S_DIR = new URL('../src/icons/k8s/', import.meta.url);
const K8S_RAW = `https://raw.githubusercontent.com/${K8S_COMMUNITY_REPO}/${K8S_COMMUNITY_COMMIT}/`;
const K8S_SOURCE = `https://github.com/${K8S_COMMUNITY_REPO}/blob/${K8S_COMMUNITY_COMMIT}/`;
const DECIMALS = 4;

interface IconifyIcon {
  readonly body: string;
  readonly width?: number;
  readonly height?: number;
  readonly left?: number;
  readonly top?: number;
  readonly hidden?: boolean;
  readonly rotate?: number;
  readonly hFlip?: boolean;
  readonly vFlip?: boolean;
  readonly parent?: string;
}

interface IconifyJson {
  readonly prefix: string;
  readonly icons: Readonly<Record<string, IconifyIcon>>;
  readonly aliases?: Readonly<Record<string, IconifyIcon>>;
  readonly width?: number;
  readonly height?: number;
}

interface IconifySet {
  readonly pkg: string;
  readonly prefix: string;
  readonly set: string;
  readonly license: string;
  readonly source: (name: string) => string;
}

interface K8sManifest {
  readonly repo: string;
  readonly commit: string;
  readonly license: string;
  readonly files: Readonly<Record<string, { readonly path: string; readonly sha256: string }>>;
}

const require = createRequire(import.meta.url);
const sha256 = (data: string): string => createHash('sha256').update(data).digest('hex');
const fail = (message: string): never => {
  throw new Error(`[gen-icons] ${message}`);
};

const ICONIFY_SETS: readonly IconifySet[] = [
  {
    pkg: '@iconify-json/lucide',
    prefix: 'lu',
    set: 'lucide',
    license: 'ISC',
    source: (name) => `https://lucide.dev/icons/${name}`,
  },
  {
    pkg: '@iconify-json/carbon',
    prefix: 'cb',
    set: 'carbon',
    license: 'Apache-2.0',
    source: (name) => `https://github.com/carbon-design-system/carbon/tree/main/packages/icons#${name}`,
  },
];

// ─── iconify cherry-pick ────────────────────────────────────────────────────

const packageVersion = (pkg: string): string =>
  (JSON.parse(readFileSync(require.resolve(`${pkg}/package.json`), 'utf8')) as { version: string }).version;

const hasTransform = (icon: IconifyIcon): boolean => (icon.rotate ?? 0) !== 0 || icon.hFlip === true || icon.vFlip === true;

/** The icon data for `name`, following one level of untransformed alias. */
const iconifyIcon = (json: IconifyJson, name: string): IconifyIcon => {
  const direct = json.icons[name];
  if (direct !== undefined) return direct;
  const alias = json.aliases?.[name];
  const parent = alias?.parent === undefined ? undefined : json.icons[alias.parent];
  if (alias === undefined || parent === undefined) return fail(`${json.prefix}: icon "${name}" not found`);
  if (hasTransform(alias)) return fail(`${json.prefix}: alias "${name}" carries a transform; pick its parent instead`);
  return { ...parent, ...alias, body: parent.body };
};

const iconifySymbol = (set: IconifySet, json: IconifyJson, name: string): IconSymbol => {
  const icon = iconifyIcon(json, name);
  if (icon.hidden === true) fail(`${set.prefix}: icon "${name}" is hidden upstream`);
  const ref = `${set.prefix}:${name}`;
  const viewBox = `${icon.left ?? 0} ${icon.top ?? 0} ${icon.width ?? json.width ?? 16} ${icon.height ?? json.height ?? 16}`;
  return { ref, id: symbolIdOf(ref), viewBox, body: icon.body, license: set.license, source: set.source(name), set: set.set };
};

const iconifySymbols = (set: IconifySet, names: readonly string[]): readonly IconSymbol[] => {
  const json = JSON.parse(readFileSync(require.resolve(`${set.pkg}/icons.json`), 'utf8')) as IconifyJson;
  return names.map((name) => iconifySymbol(set, json, name));
};

// ─── Kubernetes SVG cleaning ────────────────────────────────────────────────

const DROPPED_BLOCKS = [
  /<\?xml[\s\S]*?\?>/g,
  /<!--[\s\S]*?-->/g,
  /<metadata[\s\S]*?<\/metadata>/g,
  /<sodipodi:namedview[\s\S]*?(?:\/>|<\/sodipodi:namedview>)/g,
  /<defs(?:\s[^>]*)?\/>/g,
  /<defs(?:\s[^>]*)?>\s*<\/defs>/g,
  /<\/?a(?:\s[^>]*)?>/g,
];
const KEPT_TAGS: ReadonlySet<string> = new Set(['g', 'path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);
const DROPPED_ATTRIBUTES = /^(?:id|xml:space|inkscape:[a-z-]+|sodipodi:[a-z-]+)$/;
const NUMERIC_ATTRIBUTES: ReadonlySet<string> = new Set([
  'd', 'transform', 'x', 'y', 'width', 'height', 'rx', 'ry', 'cx', 'cy', 'r', 'points', 'x1', 'y1', 'x2', 'y2',
  'stroke-width', 'stroke-dasharray', 'stroke-dashoffset', 'opacity', 'fill-opacity', 'stroke-opacity',
]);
/** `style` properties promoted to presentation attributes; everything else (fonts, inkscape hints) is dropped. */
const STYLE_ALLOWLIST: ReadonlySet<string> = new Set([
  'fill', 'fill-rule', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin',
  'stroke-miterlimit', 'stroke-dasharray', 'stroke-dashoffset', 'stroke-opacity', 'opacity',
]);
const DEFAULT_STYLE_VALUES: Readonly<Record<string, string>> = {
  'fill-opacity': '1', 'stroke-opacity': '1', 'stroke-dasharray': 'none', 'stroke-dashoffset': '0', 'stroke-miterlimit': '4', opacity: '1',
};
const NUMBER = /-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/gi;

const roundNumbers = (value: string): string =>
  value.replace(NUMBER, (token) => {
    const n = Number(token);
    return Number.isFinite(n) ? String(Number(n.toFixed(DECIMALS))) : token;
  });

const parseAttributes = (raw: string): ReadonlyMap<string, string> =>
  new Map([...raw.matchAll(/([a-zA-Z:-]+)\s*=\s*"([^"]*)"/g)].map((m) => [m[1] ?? '', m[2] ?? '']));

/** `style="a:b;c:d"` -> presentation attributes, allowlisted and with defaults dropped. */
const styleAttributes = (style: string, strokeless: boolean): ReadonlyMap<string, string> =>
  new Map(
    style
      .split(';')
      .map((decl) => decl.split(':').map((s) => s.trim()))
      .filter((pair): pair is [string, string] => pair.length === 2 && STYLE_ALLOWLIST.has(pair[0] ?? ''))
      .filter(([name, value]) => DEFAULT_STYLE_VALUES[name] !== value)
      .filter(([name]) => !(strokeless && name.startsWith('stroke-'))),
  );

const cleanAttributes = (raw: string): string => {
  const attributes = parseAttributes(raw);
  const style = attributes.get('style') ?? '';
  const strokeless = /(?:^|;)\s*stroke\s*:\s*none/.test(style) && !attributes.has('stroke');
  const merged = new Map<string, string>([...styleAttributes(style, strokeless), ...attributes]);
  merged.delete('style');
  return [...merged.entries()]
    .filter(([name]) => !DROPPED_ATTRIBUTES.test(name))
    .map(([name, value]) => ` ${name}="${NUMERIC_ATTRIBUTES.has(name) ? roundNumbers(value) : value.trim()}"`)
    .join('');
};

const cleanTag = (_match: string, close: string, name: string, attributes: string, selfClose: string): string => {
  if (!KEPT_TAGS.has(name)) return fail(`unexpected <${name}> in a Kubernetes icon`);
  if (close === '/') return `</${name}>`;
  return `<${name}${cleanAttributes(attributes)}${selfClose === '/' ? '/' : ''}>`;
};

/** Strips editor metadata from an upstream Kubernetes SVG and returns `[viewBox, body]`. */
const cleanK8sSvg = (svg: string, name: string): readonly [string, string] => {
  const stripped = DROPPED_BLOCKS.reduce((text, pattern) => text.replace(pattern, ''), svg);
  const root = /<svg\b([^>]*)>([\s\S]*)<\/svg>/.exec(stripped);
  if (root === null) return fail(`${name}.svg: no <svg> root`);
  const viewBox = parseAttributes(root[1] ?? '').get('viewBox');
  if (viewBox === undefined) return fail(`${name}.svg: no viewBox`);
  const body = (root[2] ?? '')
    .replace(/<(\/?)([a-zA-Z:]+)([^>]*?)(\/?)>/g, cleanTag)
    .replace(/>\s+</g, '><')
    .trim();
  return [roundNumbers(viewBox.trim().split(/\s+/).join(' ')), body];
};

// ─── Kubernetes vendoring (fetch + manifest) ────────────────────────────────

const manifestUrl = new URL('manifest.json', K8S_DIR);

const download = async (path: string): Promise<string> => {
  const response = await fetch(`${K8S_RAW}${path}`);
  if (!response.ok) return fail(`GET ${K8S_RAW}${path} -> ${response.status}`);
  return response.text();
};

const fetchK8sIcons = async (): Promise<void> => {
  mkdirSync(K8S_DIR, { recursive: true });
  const files: Record<string, { path: string; sha256: string }> = {};
  for (const pick of K8S_ICONS) {
    const svg = await download(pick.path);
    writeFileSync(new URL(`${pick.name}.svg`, K8S_DIR), svg);
    files[pick.name] = { path: pick.path, sha256: sha256(svg) };
  }
  writeFileSync(new URL('LICENSE', K8S_DIR), await download('LICENSE'));
  const manifest: K8sManifest = {
    repo: K8S_COMMUNITY_REPO,
    commit: K8S_COMMUNITY_COMMIT,
    license: 'Apache-2.0 (option of the Apache-2.0 OR CC-BY-4.0 dual licence of the Kubernetes Icons Set)',
    files,
  };
  writeFileSync(manifestUrl, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`[gen-icons] fetched ${K8S_ICONS.length} Kubernetes icons at ${K8S_COMMUNITY_COMMIT.slice(0, 12)}`);
};

const readManifest = (): K8sManifest => {
  if (!existsSync(manifestUrl)) return fail('src/icons/k8s/manifest.json missing — run with --fetch-k8s first');
  const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8')) as K8sManifest;
  if (manifest.commit !== K8S_COMMUNITY_COMMIT) return fail(`manifest commit ${manifest.commit} differs from picks.ts — run with --fetch-k8s`);
  return manifest;
};

const k8sSymbol = (pick: K8sIconPick, manifest: K8sManifest): IconSymbol => {
  const entry = manifest.files[pick.name] ?? fail(`${pick.name}.svg is not in the manifest — run with --fetch-k8s`);
  const svg = readFileSync(new URL(`${pick.name}.svg`, K8S_DIR), 'utf8');
  if (sha256(svg) !== entry.sha256) fail(`${pick.name}.svg differs from the manifest checksum (vendored files are never edited)`);
  const [viewBox, body] = cleanK8sSvg(svg, pick.name);
  const ref = `k8s:${pick.name}`;
  return { ref, id: symbolIdOf(ref), viewBox, body, license: 'Apache-2.0', source: `${K8S_SOURCE}${pick.path}`, set: 'kubernetes' };
};

// ─── emission ───────────────────────────────────────────────────────────────

const byRef = (a: IconSymbol, b: IconSymbol): number => (a.ref < b.ref ? -1 : a.ref > b.ref ? 1 : 0);

const symbolLine = (s: IconSymbol): string =>
  `  Object.freeze({ ref: ${JSON.stringify(s.ref)}, id: ${JSON.stringify(s.id)}, viewBox: ${JSON.stringify(s.viewBox)}, ` +
  `body: ${JSON.stringify(s.body)}, license: ${JSON.stringify(s.license)}, source: ${JSON.stringify(s.source)}, set: ${JSON.stringify(s.set)} }),`;

const render = (symbols: readonly IconSymbol[], versions: Readonly<Record<string, string>>): string =>
  [
    '// SPDX-License-Identifier: MIT AND ISC AND Apache-2.0',
    `// DO NOT EDIT — generated by ${SCRIPT} (pnpm --filter @mihari/cloudmap run gen:icons).`,
    `// Sources: @iconify-json/lucide ${versions['lucide']} (ISC), @iconify-json/carbon ${versions['carbon']} (Apache-2.0),`,
    `// ${K8S_COMMUNITY_REPO}@${K8S_COMMUNITY_COMMIT} icons (Apache-2.0 option of the dual licence). Edit picks.ts, then regenerate.`,
    "import type { IconSymbol } from './symbol.js';",
    '',
    '/** Provenance of this file. */',
    'export const TIER1_GENERATOR = Object.freeze({',
    `  script: ${JSON.stringify(SCRIPT)},`,
    `  version: ${JSON.stringify(GENERATOR_VERSION)},`,
    `  sources: Object.freeze({ lucide: ${JSON.stringify(versions['lucide'])}, carbon: ${JSON.stringify(versions['carbon'])}, kubernetes: ${JSON.stringify(K8S_COMMUNITY_COMMIT)} }),`,
    '});',
    '',
    `/** ${symbols.length} Tier-1 symbols, sorted by ref. */`,
    'export const TIER1_GENERATED: readonly IconSymbol[] = Object.freeze([',
    ...symbols.map(symbolLine),
    ']);',
    '',
  ].join('\n');

const main = async (): Promise<void> => {
  if (process.argv.includes('--fetch-k8s')) await fetchK8sIcons();
  const manifest = readManifest();
  const symbols = [
    ...iconifySymbols(ICONIFY_SETS[0] as IconifySet, LUCIDE_SLUGS),
    ...iconifySymbols(ICONIFY_SETS[1] as IconifySet, CARBON_IDS),
    ...K8S_ICONS.map((pick) => k8sSymbol(pick, manifest)),
  ].sort(byRef);
  for (const symbol of symbols) assertValidSymbol(symbol);
  if (new Set(symbols.map((s) => s.id)).size !== symbols.length) fail('duplicate symbol ids');
  const versions = Object.fromEntries(ICONIFY_SETS.map((set) => [set.set, packageVersion(set.pkg)]));
  writeFileSync(OUTPUT, render(symbols, versions));
  console.log(`[gen-icons] wrote ${symbols.length} symbols to ${fileURLToPath(OUTPUT)}`);
};

await main();
