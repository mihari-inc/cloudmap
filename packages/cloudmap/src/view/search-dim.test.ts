// SPDX-License-Identifier: MIT
/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';

import { isCloudmapError } from '../errors.js';
import { E_FILTER_SYNTAX } from '../filter/grammar.js';
import { SVG_NAMESPACE } from '../render/svg.js';
import { DIM_ATTRIBUTE, DIM_OPACITY, DIM_TRANSITION, compileSearch, dim, undim } from './search-dim.js';
import { demoResources } from './testing.js';

const el = (): SVGGElement => document.createElementNS(SVG_NAMESPACE, 'g');

describe('compileSearch', () => {
  const resources = demoResources();
  const resolveResource = (id: string): ReturnType<typeof resources.get> => resources.get(id);

  it('matches everything for an empty query', () => {
    const match = compileSearch('   ');
    expect(match({ resourceId: 'web-1', text: 'web server' })).toBe(true);
  });

  it('uses the filter grammar when resources resolve', () => {
    const match = compileSearch('kind=instance', { resolveResource });
    expect(match({ resourceId: 'web-1', text: 'web server' })).toBe(true);
    expect(match({ resourceId: 'db-1', text: 'orders db' })).toBe(false);
  });

  it('supports boolean grammar and tag terms', () => {
    const match = compileSearch('tag:env=prod AND NOT kind=database', { resolveResource });
    expect(match({ resourceId: 'web-1', text: 'web server' })).toBe(true);
    expect(match({ resourceId: 'db-1', text: 'orders db' })).toBe(false);
  });

  it('falls back to a case-insensitive text match when a resource is unknown', () => {
    const match = compileSearch('ORDERS');
    expect(match({ resourceId: 'db-1', text: 'db-1 orders db database' })).toBe(true);
    expect(match({ resourceId: 'web-1', text: 'web-1 web server instance' })).toBe(false);
  });

  it('throws a typed error on a syntax error', () => {
    try {
      compileSearch('(kind=instance');
      expect.unreachable('should have thrown');
    } catch (error) {
      expect(isCloudmapError(error) && error.code).toBe(E_FILTER_SYNTAX);
    }
  });
});

describe('dim / undim', () => {
  it('dims to exactly 0.32 and marks the element', () => {
    const node = el();
    dim(node);
    expect(node.style.opacity).toBe('0.32');
    expect(DIM_OPACITY).toBe(0.32);
    expect(node.getAttribute(DIM_ATTRIBUTE)).toBe('true');
  });

  it('animates the change unless motion is reduced', () => {
    const animated = el();
    dim(animated, { transition: DIM_TRANSITION });
    expect(animated.style.transition).toBe(DIM_TRANSITION);

    const still = el();
    dim(still, { transition: null });
    expect(still.style.transition).toBe('');
  });

  it('undim restores the element to its untouched state', () => {
    const node = el();
    dim(node, { transition: DIM_TRANSITION });
    undim(node);
    expect(node.style.opacity).toBe('');
    expect(node.style.transition).toBe('');
    expect(node.hasAttribute(DIM_ATTRIBUTE)).toBe(false);
    expect(node.getAttribute('style')).toBeNull();
  });
});
