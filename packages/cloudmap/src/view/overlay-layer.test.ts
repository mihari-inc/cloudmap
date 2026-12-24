// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it } from 'vitest';

import type { OverlayCell } from '../model/view.js';
import type { Rect } from '../render/scene.js';
import { SVG_NAMESPACE } from '../render/svg.js';
import {
  OVERLAY_ARC_CLASS,
  OVERLAY_BADGE_CLASS,
  OVERLAY_CELL_CLASS,
  OVERLAY_KIND_ATTRIBUTE,
  OVERLAY_PIN_CLASS,
  createOverlayLayer,
} from './overlay-layer.js';

const RECTS: Readonly<Record<string, readonly Rect[]>> = {
  'web-1': [{ x: 0, y: 0, w: 120, h: 70 }],
  'db-1': [
    { x: 160, y: 0, w: 120, h: 70 },
    { x: 160, y: 200, w: 120, h: 70 },
  ],
};

const cell = (partial: Partial<OverlayCell> = {}): OverlayCell => ({ badges: [], facts: [], ...partial });

describe('createOverlayLayer', () => {
  let layer: SVGGElement;

  beforeEach(() => {
    document.body.replaceChildren();
    layer = document.createElementNS(SVG_NAMESPACE, 'g');
    document.body.append(layer);
  });

  const build = (): ReturnType<typeof createOverlayLayer> =>
    createOverlayLayer(layer, (resourceId) => RECTS[resourceId] ?? []);

  it('never paints a badge wider than the resource it annotates', () => {
    // A badge is anchored to its own tile. With a 64-character ceiling at 6 px a
    // pill reached 394 px over a 120 px tile, so one resource's badge covered its
    // two neighbours and their labels overprinted into a smear.
    const api = build();
    api.set('monitors', {
      'web-1': cell({ badges: [{ kind: 'monitor', label: 'Checkout API POST /v3/charge responding in 1200 ms' }] }),
      'db-1': cell({ badges: [{ kind: 'monitor', label: 'Primary database replica lag above threshold' }] }),
    });

    const pills = [...layer.querySelectorAll(`g.${OVERLAY_BADGE_CLASS} rect`)];
    expect(pills.length).toBeGreaterThan(0);
    const box = (r: Element) => ({
      x: Number(r.getAttribute('x')),
      w: Number(r.getAttribute('width')),
      y: Number(r.getAttribute('y')),
    });
    for (const pill of pills) expect(box(pill).w).toBeLessThanOrEqual(120);

    // …and two badges on the same row must not overlap each other.
    const rows = new Map<number, ReturnType<typeof box>[]>();
    for (const pill of pills) {
      const b = box(pill);
      rows.set(b.y, [...(rows.get(b.y) ?? []), b]);
    }
    for (const row of rows.values()) {
      const sorted = [...row].sort((a, b) => a.x - b.x);
      for (let i = 1; i < sorted.length; i += 1) {
        expect(sorted[i]!.x).toBeGreaterThanOrEqual(sorted[i - 1]!.x + sorted[i - 1]!.w);
      }
    }
  });

  it('paints badges on the cells whose resource is on screen', () => {
    build().set('security', {
      'web-1': cell({ badges: [{ kind: 'finding', label: '2 high', severity: 'down' }] }),
      'ghost-9': cell({ badges: [{ kind: 'finding', label: 'invisible' }] }),
    });

    const cells = [...layer.querySelectorAll(`.${OVERLAY_CELL_CLASS}`)];
    expect(cells.map((c) => c.getAttribute('data-id'))).toEqual(['web-1']);
    const badge = layer.querySelector(`.${OVERLAY_BADGE_CLASS}`);
    expect(badge?.getAttribute('data-kind')).toBe('finding');
    expect(badge?.getAttribute('data-severity')).toBe('down');
    expect(badge?.textContent).toBe('2 high');
  });

  it('paints one cell per drawing of the same resource and paints pins', () => {
    build().set('incidents', { 'db-1': cell({ pins: [{ kind: 'incident', label: 'page' }] }) });

    expect(layer.querySelectorAll(`.${OVERLAY_CELL_CLASS}`)).toHaveLength(2);
    expect(layer.querySelectorAll(`.${OVERLAY_PIN_CLASS}`)).toHaveLength(2);
  });

  it('replaces a kind on set and removes only that kind on clear', () => {
    const overlay = build();
    overlay.set('security', { 'web-1': cell({ badges: [{ kind: 'finding', count: 3 }] }) });
    overlay.set('cost', { 'web-1': cell({ badges: [{ kind: 'cost', label: 'high' }] }) });
    expect(overlay.kinds()).toEqual(['cost', 'security']);
    expect(layer.querySelectorAll(`.${OVERLAY_BADGE_CLASS}`)).toHaveLength(2);

    overlay.set('security', { 'web-1': cell({ badges: [{ kind: 'finding', count: 4 }] }) });
    expect(layer.querySelectorAll(`.${OVERLAY_BADGE_CLASS}`)).toHaveLength(2);

    overlay.clear('security');
    expect(overlay.kinds()).toEqual(['cost']);
    const left = [...layer.querySelectorAll(`[${OVERLAY_KIND_ATTRIBUTE}]`)];
    expect(left.every((node) => node.getAttribute(OVERLAY_KIND_ATTRIBUTE) === 'cost')).toBe(true);

    overlay.clearAll();
    expect(layer.childElementCount).toBe(0);
    expect(overlay.kinds()).toEqual([]);
  });

  it('never evaluates a host string and drops a href that is not same-origin', () => {
    build().set('security', {
      'web-1': cell({
        badges: [{ kind: '"><script>alert(1)</script>', label: '<img src=x onerror=alert(1)>', href: 'javascript:alert(1)' }],
        pins: [{ kind: 'incident', label: 'ok', href: '/infrastructure/resources/web-1' }],
      }),
    });

    expect(layer.querySelector('script')).toBeNull();
    expect(layer.innerHTML).not.toContain('<img');
    expect(layer.querySelector(`.${OVERLAY_BADGE_CLASS}`)?.textContent).toContain('<img src=x onerror=alert(1)>');
    expect([...layer.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['/infrastructure/resources/web-1']);
  });

  it('collapses newlines and strips bidi overrides from a label', () => {
    build().set('security', { 'web-1': cell({ badges: [{ kind: 'finding', label: 'a\n‮b' }] }) });
    expect(layer.querySelector(`.${OVERLAY_BADGE_CLASS}`)?.textContent).toBe('a b');
  });
});

describe('overlay badge contrast', () => {
  let layer: SVGGElement;

  beforeEach(() => {
    document.body.replaceChildren();
    layer = document.createElementNS(SVG_NAMESPACE, 'g');
    document.body.append(layer);
  });

  it('never draws overlay text in the body colour on a signal pill', () => {
    createOverlayLayer(layer, (id) => RECTS[id] ?? []).set('security', {
      'web-1': cell({
        badges: [
          { kind: 'finding', label: '2 high', severity: 'down' },
          { kind: 'note', label: 'ok' },
        ],
        pins: [{ kind: 'alert', label: '!', severity: 'degraded' }],
      }),
    });
    for (const group of layer.querySelectorAll(`.${OVERLAY_BADGE_CLASS}, .${OVERLAY_PIN_CLASS}`)) {
      const fill = group.querySelector('rect, circle')?.getAttribute('fill') ?? '';
      const text = group.querySelector('text')?.getAttribute('fill') ?? '';
      expect(fill.length, group.outerHTML).toBeGreaterThan(0);
      expect(text, group.outerHTML).toBe(fill.includes('--cm-signal-') ? 'var(--cm-text-on-signal, #0f1218)' : 'var(--cm-text, #e6e9ef)');
    }
  });
});

describe('overlay pins, arcs and provenance', () => {
  let layer: SVGGElement;

  beforeEach(() => {
    document.body.replaceChildren();
    layer = document.createElementNS(SVG_NAMESPACE, 'g');
    document.body.append(layer);
  });

  const build = (): ReturnType<typeof createOverlayLayer> => createOverlayLayer(layer, (id) => RECTS[id] ?? []);

  it('gives a pin a stable id so it can be found, and removes it by id on the next set', () => {
    const overlay = build();
    overlay.set('monitors', { 'web-1': cell({ pins: [{ kind: 'monitor', label: 'down', severity: 'down' }] }) });
    const id = 'cm-ov-monitors-web-1-0-pin-0';
    const pin = layer.querySelector(`#${id}`);
    expect(pin?.getAttribute('class')).toBe(OVERLAY_PIN_CLASS);
    expect(pin?.getAttribute('data-id')).toBe('web-1');

    overlay.set('monitors', { 'web-1': cell({ badges: [{ kind: 'monitor', count: 1 }] }) });
    expect(layer.querySelector(`#${id}`)).toBeNull();
    expect(layer.querySelectorAll(`.${OVERLAY_PIN_CLASS}`)).toHaveLength(0);
  });

  it('carries source and confidence of a badge and a pin into data attributes', () => {
    build().set('errors', {
      'web-1': cell({
        badges: [{ kind: 'errors', count: 4, source: 'error_issues', confidence: 'inferred' }],
        pins: [{ kind: 'monitor', label: 'ok', source: 'monitors' }],
      }),
    });
    const badge = layer.querySelector(`.${OVERLAY_BADGE_CLASS}`);
    expect(badge?.getAttribute('data-source')).toBe('error_issues');
    expect(badge?.getAttribute('data-confidence')).toBe('inferred');
    const pin = layer.querySelector(`.${OVERLAY_PIN_CLASS}`);
    expect(pin?.getAttribute('data-source')).toBe('monitors');
    expect(pin?.hasAttribute('data-confidence')).toBe(false);
  });

  it('paints an arc per drawing of the target with kind, source, confidence and weight', () => {
    build().set('telemetry', {
      'web-1': cell({ arcs: [{ to: 'db-1', kind: 'observed', weight: 3, source: 'servicesMap', confidence: 'inferred' }] }),
    });
    const arcs = [...layer.querySelectorAll(`.${OVERLAY_ARC_CLASS}`)];
    expect(arcs).toHaveLength(2);
    const [arc] = arcs;
    expect(arc?.getAttribute('data-from')).toBe('web-1');
    expect(arc?.getAttribute('data-to')).toBe('db-1');
    expect(arc?.getAttribute('data-kind')).toBe('observed');
    expect(arc?.getAttribute('data-source')).toBe('servicesMap');
    expect(arc?.getAttribute('data-confidence')).toBe('inferred');
    expect(arc?.getAttribute('data-weight')).toBe('3');
    expect(arc?.getAttribute('stroke')).toContain('var(--cm-edge-inferred,');
    expect(arc?.getAttribute('fill')).toBe('none');
    expect(arc?.getAttribute('d')).toMatch(/^M [-\d.]+ [-\d.]+ Q [-\d.]+ [-\d.]+ [-\d.]+ [-\d.]+$/);
    expect(arc?.querySelector('title')?.textContent).toBe('observed · servicesMap · inferred');
    expect(arc?.id).toBe('cm-ov-telemetry-web-1-0-arc-0-0');
  });

  it('skips an arc whose target is not drawn and clears arcs with their kind', () => {
    const overlay = build();
    overlay.set('telemetry', { 'web-1': cell({ arcs: [{ to: 'ghost-9', kind: 'observed' }, { to: 'db-1', kind: 'observed' }] }) });
    expect(layer.querySelectorAll(`.${OVERLAY_ARC_CLASS}`)).toHaveLength(2);
    overlay.clear('telemetry');
    expect(layer.querySelectorAll(`.${OVERLAY_ARC_CLASS}`)).toHaveLength(0);
  });

  it('never lets a hostile source or kind reach an attribute unsanitised', () => {
    build().set('telemetry', {
      'web-1': cell({ arcs: [{ to: 'db-1', kind: 'a\n‮b', source: 'x" onload="alert(1)' }] }),
    });
    const arc = layer.querySelector(`.${OVERLAY_ARC_CLASS}`);
    expect(arc?.getAttribute('data-kind')).toBe('a b');
    expect(arc?.getAttribute('data-source')).toBe('x" onload="alert(1)');
    expect([...layer.querySelectorAll('*')].every((element) => !element.hasAttribute('onload'))).toBe(true);
    expect(arc?.querySelector('title')?.textContent).toBe('a b · x" onload="alert(1)');
  });
});
