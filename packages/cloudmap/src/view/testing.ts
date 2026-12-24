// SPDX-License-Identifier: MIT

/**
 * Test-only helpers of the viewer: a hand-built scene, its matching resources and
 * a jsdom host element. Kept out of the `./view` barrel so nothing here ships.
 */
import type { SceneGraph, SceneNode } from '../render/scene.js';
import { sceneBounds } from '../render/scene.js';
import type { Kind } from '../model/kinds.js';
import type { Resource } from '../model/resource.js';

const leaf = (id: string, label: string, kind: SceneNode['kind'], x: number, y: number): SceneNode => ({
  id,
  kind,
  rect: { x, y, w: 120, h: 70 },
  depth: 1,
  parentId: 'vpc-1',
  icon: 'lu:box',
  label,
  badges: [],
});

/** A container with three leaves and one edge; ids double as resource ids. */
export const demoScene = (): SceneGraph => {
  const nodes: readonly SceneNode[] = [
    {
      id: 'vpc-1',
      kind: 'network',
      rect: { x: 0, y: 0, w: 300, h: 240 },
      depth: 0,
      parentId: null,
      icon: 'lu:box',
      label: 'prod vpc',
      badges: [],
    },
    leaf('web-1', 'web server', 'instance', 20, 40),
    leaf('db-1', 'orders db', 'database', 160, 40),
    leaf('cache-1', 'session cache', 'cache', 20, 150),
  ];
  return {
    nodes,
    edges: [
      {
        id: 'depends_on|web-1|db-1',
        from: 'web-1',
        to: 'db-1',
        kind: 'depends_on',
        points: [
          [80, 75],
          [220, 75],
        ],
        confidence: 'authoritative',
      },
    ],
    bands: [],
    bounds: sceneBounds(nodes),
    projection: '2d',
  };
};

/**
 * A resource of the demo scene. Built here rather than through `graph/testing.ts`
 * so the module loads under the jsdom environment, where `import.meta.url` is an
 * http URL and a fixture path cannot be resolved.
 */
const resource = (id: string, name: string, kind: Kind, type: string): Resource => ({
  id,
  urn: `cm:aws:acct:eu-west-1:${type}:${id}`,
  nativeId: `arn:aws:${id}`,
  akas: [],
  provider: 'aws',
  type,
  kind,
  category: 'unknown',
  service: 'ec2',
  name,
  scope: { provider: 'aws', account: 'acct', region: 'eu-west-1' },
  parentId: null,
  state: 'running',
  tags: { env: 'prod' },
  exposure: 'internal',
  raw: {},
  rawHash: '0'.repeat(64),
  provenance: { source: 'aws-sdk', observedAt: '2026-09-01T08:00:00.000Z' },
});

/** The resources {@link demoScene} draws, indexed by id. */
export const demoResources = (): ReadonlyMap<string, Resource> =>
  new Map(
    (
      [
        ['vpc-1', 'prod vpc', 'network', 'AWS::EC2::VPC'],
        ['web-1', 'web server', 'instance', 'AWS::EC2::Instance'],
        ['db-1', 'orders db', 'database', 'AWS::RDS::DBInstance'],
        ['cache-1', 'session cache', 'cache', 'AWS::ElastiCache::CacheCluster'],
      ] as const
    ).map(([id, name, kind, type]) => [id, resource(id, name, kind, type)]),
  );

/** A detached div in the given document, sized like a real canvas. */
export const makeHost = (doc: Document): HTMLDivElement => {
  const host = doc.createElement('div');
  doc.body.append(host);
  return host;
};

/** A fixed viewport for environments where layout boxes are always zero (jsdom). */
export const testViewport = (): { readonly width: number; readonly height: number } => ({ width: 800, height: 600 });
