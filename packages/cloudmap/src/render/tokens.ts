// SPDX-License-Identifier: MIT

/**
 * The colour vocabulary of the renderers: one frozen token table and the helpers
 * that map a semantic role - a container depth, a node status, a badge severity -
 * to `var(--cm-<token>, <literal>)`. Nothing here knows about geometry or markup,
 * and no other module is allowed to write a colour literal.
 */
import type { Badge } from '../model/view.js';
import type { SceneNode } from './scene.js';

/**
 * Colour tokens with their literal fallback; the only colours the serializer knows.
 *
 * Two contracts hold for every host palette that replaces these literals. A
 * boundary colour (`border`, `band-border`, `summary`) keeps **at least 3:1**
 * against every surface it is drawn on and against `tile` — the tiles carry
 * `tabindex`, so WCAG 1.4.11 applies to their boundary. And text keeps at least
 * 4.5:1 against the fill under it, which is why `text-on-signal` exists next to
 * `text`: `text` on `signal-ok` is 1.64:1, `text-on-signal` on it is 9.39:1.
 */
export const COLOR_TOKENS: Readonly<Record<string, string>> = Object.freeze({
  'surface-0': '#0f1218',
  'surface-1': '#151a22',
  'surface-2': '#1b2027',
  'surface-3': '#232a33',
  'surface-4': '#2b333d',
  'surface-5': '#333c47',
  tile: '#3d4854',
  border: '#8a95a5',
  text: '#e6e9ef',
  'text-muted': '#9aa4b2',
  'text-on-signal': '#0f1218',
  band: '#202833',
  'band-border': '#6b7686',
  badge: '#2c333d',
  summary: '#b6c0cf',
  'signal-ok': '#3ecf8e',
  'signal-degraded': '#f5a524',
  'signal-down': '#f4405f',
  'edge-authoritative': '#7c8798',
  'edge-inferred': '#5c93d6',
  'edge-declared': '#a78bfa',
});


/** `var(--cm-<name>, <literal>)`: the only shape a colour ever takes. */
export const token = (name: keyof typeof COLOR_TOKENS & string): string => `var(--cm-${name}, ${COLOR_TOKENS[name] ?? '#000000'})`;

/** Font stack of every text run; a host overrides it with `--cm-font`. */
export const FONT_STACK = 'var(--cm-font, ui-sans-serif, system-ui, sans-serif)';

/** Stroke of a node: its status when it has one, the neutral boundary otherwise. */
export const statusToken = (status: SceneNode['status']): string =>
  status === undefined ? token('border') : token(`signal-${status}`);

/** Plane fill of a container at `depth`; the ramp runs to `surface-5`. */
export const surfaceToken = (depth: number): string => token(`surface-${String(Math.min(Math.max(depth, 0), 5))}`);

/** Fill of a badge pill: neutral, or the severity's signal colour. */
export const badgeFillToken = (severity: Badge['severity']): string =>
  severity === undefined || severity === 'info' ? token('badge') : token(`signal-${severity}`);

/** Body text on a neutral pill, near-black on a signal pill (1.64:1 -> 9.39:1). */
export const badgeTextToken = (severity: Badge['severity']): string =>
  severity === undefined || severity === 'info' ? token('text') : token('text-on-signal');
