// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import type { SceneGraph } from './scene.js';
import { DRAWIO_EDGE_PREFIX, DRAWIO_FORMAT_VERSION, renderDrawio } from './drawio.js';
import { HAS_XMLLINT, MXFILE_XSD, hostileNames, hostileScene, providerOfSnapshot, sceneFromSnapshot, xsdErrors } from './testing.js';

const aws = loadSnapshotFixture('aws-small');
const k8s = loadSnapshotFixture('k8s-cluster');
const mixed = loadSnapshotFixture('mixed-declared');
const awsScene = sceneFromSnapshot(aws);

const cells = (markup: string): readonly string[] => markup.match(/<object [^>]*>/g) ?? [];
const attrOf = (tag: string, name: string): string | undefined => new RegExp(` ${name}="([^"]*)"`).exec(tag)?.[1];

describe('renderDrawio', () => {
  it('writes one mxfile with the two root cells and the format version', () => {
    const markup = renderDrawio(awsScene, { title: 'aws' });
    expect(markup.startsWith('<?xml version="1.0" encoding="UTF-8"?><mxfile host="cloudmap" agent="@mihari/cloudmap"')).toBe(true);
    expect(markup).toContain(`version="${DRAWIO_FORMAT_VERSION}"`);
    expect(markup).toContain('<diagram id="d1" name="aws">');
    expect(markup).toContain('<root><mxCell id="0"/><mxCell id="1" parent="0"/>');
    expect(markup).not.toContain('modified=');
  });

  it('draws every node once, containers with container=1 and leaves as vertices', () => {
    const markup = renderDrawio(awsScene);
    const ids = cells(markup).map((tag) => attrOf(tag, 'id'));
    for (const node of awsScene.nodes) expect(ids).toContain(node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(markup.match(/container=1/g)?.length).toBeGreaterThan(0);
    expect(markup.match(/vertex="1"/g)?.length).toBe(awsScene.nodes.length + awsScene.bands.length);
  });

  it('uses parent-relative coordinates', () => {
    const markup = renderDrawio(awsScene);
    const byId = new Map(awsScene.nodes.map((node) => [node.id, node]));
    for (const node of awsScene.nodes) {
      const parent = node.parentId === null ? undefined : byId.get(node.parentId);
      const geometry = new RegExp(`<object id="${node.id}"[^>]*><mxCell[^>]*><mxGeometry x="([^"]*)" y="([^"]*)"`).exec(markup);
      expect(geometry, node.id).not.toBeNull();
      expect(Number(geometry?.[1])).toBe(node.rect.x - (parent?.rect.x ?? 0));
      expect(Number(geometry?.[2])).toBe(node.rect.y - (parent?.rect.y ?? 0));
    }
  });

  it('carries an edge per relationship with the engine kind and confidence as properties', () => {
    const markup = renderDrawio(awsScene);
    for (const edge of awsScene.edges) {
      const tag = cells(markup).find((cell) => attrOf(cell, 'id') === `${DRAWIO_EDGE_PREFIX}${edge.id}`);
      expect(tag, edge.id).toBeDefined();
      expect(attrOf(tag ?? '', 'cmKind')).toBe(edge.kind);
      expect(attrOf(tag ?? '', 'cmConfidence')).toBe(edge.confidence);
      expect(markup).toContain(`source="${edge.from}" target="${edge.to}"`);
    }
  });

  it('picks the aws4 stencils when the provider is known', () => {
    const markup = renderDrawio(awsScene, { providerOf: providerOfSnapshot(aws) });
    expect(markup).toContain('shape=mxgraph.aws4.group;grIcon=mxgraph.aws4.group_account;');
    expect(markup).toContain('grIcon=mxgraph.aws4.group_vpc;');
    expect(markup).toContain('shape=mxgraph.aws4.resourceIcon;resIcon=mxgraph.aws4.ec2;');
    expect(markup).toContain('resIcon=mxgraph.aws4.rds;');
  });

  it('picks the kubernetes, azure2 and gcp2 stencils per provider', () => {
    const k8sMarkup = renderDrawio(sceneFromSnapshot(k8s), { providerOf: providerOfSnapshot(k8s) });
    expect(k8sMarkup).toContain('shape=mxgraph.kubernetes.icon;prIcon=pod;');
    expect(k8sMarkup).toContain('prIcon=svc;');
    const mixedMarkup = renderDrawio(sceneFromSnapshot(mixed), { providerOf: providerOfSnapshot(mixed) });
    // `unknown` kinds fall through to the vendor-neutral glyph, never to a wrong stencil.
    expect(mixedMarkup).toContain('shape=image;aspect=fixed;image=data:image/svg+xml,');
    expect(mixedMarkup).not.toContain('azure2/unknown');
  });

  it('infers the stencil family from a vendor icon ref when no provider hook is given', () => {
    const scene: SceneGraph = {
      ...awsScene,
      nodes: awsScene.nodes.map((node) => (node.kind === 'instance' ? { ...node, icon: 'azure:vm' } : node)),
    };
    expect(renderDrawio(scene)).toContain('image=img/lib/azure2/compute/Virtual_Machine.svg;');
  });

  it('falls back to an inlined glyph and never to a colour literal', () => {
    const markup = renderDrawio(awsScene);
    expect(markup).toContain('image=data:image/svg+xml,%3Csvg');
    expect(markup).not.toMatch(/#[0-9a-f]{6}/i);
    expect(markup).not.toMatch(/(fill|stroke|font)Color=(?!none)/);
  });

  it('escapes every hostile name as an XML attribute', () => {
    const markup = renderDrawio(hostileScene());
    expect(markup).not.toContain('<script');
    expect(markup).not.toMatch(/\sonload="/);
    expect(markup).not.toContain('\u202e');
    expect(markup).not.toContain('\u0000');
    expect(markup).toContain('label="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;"');
    // a name that needs escaping never appears verbatim; one without special characters legitimately does
    for (const name of hostileNames().filter((entry) => /[&<>"'\u0000-\u001f\u202a-\u202e]/.test(entry.value))) {
      expect(markup, name.id).not.toContain(`label="${name.value}"`);
    }
  });

  it('is byte-stable and records a generator only when asked', () => {
    expect(renderDrawio(awsScene)).toBe(renderDrawio(awsScene));
    const stamped = renderDrawio(awsScene, { deterministic: false, generator: 'cli 0.2.0' });
    expect(stamped).toContain('agent="cli 0.2.0"');
    expect(stamped).toMatch(/ modified="\d{4}-\d{2}-\d{2}T/);
  });

  it.skipIf(!HAS_XMLLINT)('validates against the vendored jgraph/drawio-mcp shared/mxfile.xsd', () => {
    expect(xsdErrors(renderDrawio(awsScene, { providerOf: providerOfSnapshot(aws) }), 'aws')).toBe('');
    expect(xsdErrors(renderDrawio(hostileScene()), 'hostile')).toBe('');
  });

  // The schema this validates against is the upstream file, not one of ours: if the
  // vendored copy were ever swapped for a hand-written stand-in, the test name above
  // would start promising a validation it no longer performs. Pin the provenance.
  it('validates against the upstream schema, not a local stand-in', () => {
    const xsd = readFileSync(MXFILE_XSD, 'utf8');
    expect(xsd).toContain('draw.io mxFile XML Schema');
    expect(xsd).toContain('jgraph/drawio-mcp');
    expect(xsd).not.toMatch(/hand-written/i);
  });

  it.skipIf(!HAS_XMLLINT)('the schema rejects a document with a cell outside <root>', () => {
    expect(xsdErrors('<mxfile host="x"><diagram id="d" name="n"><mxCell id="0"/></diagram></mxfile>', 'bad')).not.toBe('');
  });

  // Upstream documents "IDs must be unique within a diagram" in prose but encodes no
  // xs:unique for it, so the XSD alone cannot catch a duplicate id. Assert it directly
  // rather than let the invariant lapse with the schema swap.
  it('gives every cell a unique id, which the upstream schema does not itself enforce', () => {
    for (const scene of [awsScene, sceneFromSnapshot(k8s), sceneFromSnapshot(mixed), hostileScene()]) {
      const ids = [...renderDrawio(scene).matchAll(/<(?:mxCell|object|UserObject) [^>]*\bid="([^"]*)"/g)].map((m) => m[1]);
      expect(ids.length).toBeGreaterThan(2);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });
});
