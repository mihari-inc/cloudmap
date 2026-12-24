// SPDX-License-Identifier: MIT

/**
 * Test-only helpers of the blueprint module: a compact valid document and the box
 * factory the geometry tests build on. Not exported from the package.
 */
import { makeRelationship, makeResource } from '../graph/testing.js';
import type { Relationship } from '../model/relationship.js';
import type { Resource } from '../model/resource.js';
import { BLUEPRINT_SCHEMA } from './schema.js';
import type { Blueprint, Box } from './schema.js';

/** A 26-character engine id made of one repeated character. */
export const bpId = (character: string): string => character.repeat(26);

const PLACEHOLDER_ID = '0'.repeat(64);

/** A default box; `over` replaces any of its four numbers. */
export const makeBox = (over: Partial<Box> = {}): Box => ({ x: 0, y: 0, w: 160, h: 80, ...over });

/** The two resources every blueprint test draws with: a network and an instance inside it. */
export const blueprintResources = (): Resource[] => [
  makeResource({ id: bpId('a'), provider: 'aws', type: 'AWS::EC2::VPC', kind: 'network', category: 'network', name: 'planned-vpc' }),
  makeResource({ id: bpId('b'), provider: 'aws', type: 'AWS::EC2::Instance', kind: 'instance', category: 'compute', name: 'planned-web', parentId: bpId('a') }),
];

/** A `routes_to` edge between the two default resources. */
export const blueprintRelationships = (): Relationship[] => [makeRelationship('routes_to', bpId('a'), bpId('b'), 'declared')];

/** A structurally valid document; `over` replaces any top-level field. */
export const makeBlueprint = (over: Partial<Blueprint> = {}): Blueprint => {
  const resources = over.resources ?? blueprintResources();
  return {
    schema: BLUEPRINT_SCHEMA,
    id: PLACEHOLDER_ID,
    name: 'Payments rebuild',
    slug: 'payments-rebuild',
    version: 1,
    resources,
    relationships: blueprintRelationships(),
    geometry: Object.fromEntries(resources.map((r, i) => [r.id, makeBox({ x: i * 200 })])),
    annotations: [],
    ...over,
  };
};
