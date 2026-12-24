// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { E_VIEW_MARKUP, indexViewNodes, overlayLayerOf, parseSvgMarkup, safeHref, sceneLayerOf } from './dom.js';

const parse = (markup: string): SVGSVGElement => parseSvgMarkup(markup, document);

const codeOf = (run: () => unknown): string | undefined => {
  try {
    run();
    return undefined;
  } catch (error) {
    return isCloudmapError(error) ? error.code : 'not-a-cloudmap-error';
  }
};

describe('safeHref', () => {
  it('accepts fragments and same-origin absolute paths', () => {
    expect(safeHref('#ic-lu-box')).toBe('#ic-lu-box');
    expect(safeHref(' /infrastructure/resources/x ')).toBe('/infrastructure/resources/x');
  });

  it('rejects everything else', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,x', '//evil.example', 'https://evil.example', 'resources/x', '#a b']) {
      expect(safeHref(href)).toBeUndefined();
    }
  });
});

describe('parseSvgMarkup', () => {
  it('refuses markup whose root is not an svg element', () => {
    expect(codeOf(() => parse('<html xmlns="http://www.w3.org/1999/xhtml"><body/></html>'))).toBe(E_VIEW_MARKUP);
  });

  it('refuses markup that is not well formed', () => {
    expect(codeOf(() => parse('<svg xmlns="http://www.w3.org/2000/svg"><g></svg>'))).toBe(E_VIEW_MARKUP);
  });

  it('drops external references and keeps sprite fragments', () => {
    const root = parse(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><g id="scene">` +
        `<use href="#ic-lu-box"/><use xlink:href="https://evil.example/x.svg#a"/><image href="/logo.png"/></g></svg>`,
    );
    const uses = [...root.querySelectorAll('use')];
    expect(uses.map((use) => use.getAttribute('href'))).toEqual(['#ic-lu-box', null]);
    expect(root.querySelector('image')).toBeNull();
  });
});

describe('layers and index', () => {
  it('wraps a document without a scene layer and creates the overlay group', () => {
    const root = parse('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>');
    const layer = sceneLayerOf(root);
    expect(layer.id).toBe('scene');
    expect(layer.querySelector('rect')).not.toBeNull();

    const overlay = overlayLayerOf(root);
    expect(overlay.parentElement).toBe(layer);
    expect(overlayLayerOf(root)).toBe(overlay);
  });

  it('indexes drawn nodes with their resource id, geometry and dim targets', () => {
    const root = parse(
      `<svg xmlns="http://www.w3.org/2000/svg"><g id="scene">` +
        `<g class="cm-container" data-id="vpc-1" data-kind="network" aria-label="prod vpc (network)">` +
        `<rect class="cm-plane" x="0" y="0" width="300" height="240"/><text class="cm-title">prod vpc</text>` +
        `<g class="cm-node" data-id="web-1@vpc-1" data-instance-of="web-1" data-kind="instance" aria-label="web (instance)">` +
        `<rect class="cm-tile" x="20" y="40" width="120" height="70"/></g></g>` +
        `<g class="cm-node" data-kind="instance"><rect x="0" y="0" width="1" height="1"/></g></g></svg>`,
    );
    const [container, leaf, ...rest] = indexViewNodes(root);

    expect(rest).toEqual([]);
    expect(container?.container).toBe(true);
    expect(container?.rect).toEqual({ x: 0, y: 0, w: 300, h: 240 });
    expect(container?.dimTargets).toHaveLength(2);
    expect(leaf?.nodeId).toBe('web-1@vpc-1');
    expect(leaf?.resourceId).toBe('web-1');
    expect(leaf?.dimTargets).toEqual([leaf?.element]);
    expect(leaf?.text).toContain('web (instance)');
  });
});
