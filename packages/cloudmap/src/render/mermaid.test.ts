// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import { MERMAID_HEADER, mermaidIcon, renderMermaid } from './mermaid.js';
import type { SceneGraph } from './scene.js';
import { hostileScene, sceneFromSnapshot } from './testing.js';

const awsScene = sceneFromSnapshot(loadSnapshotFixture('aws-small'));
const k8sScene = sceneFromSnapshot(loadSnapshotFixture('k8s-cluster'));

const isGroup = (scene: SceneGraph, id: string): boolean => scene.nodes.some((node) => node.parentId === id);

/** First sorted direct service of a group, descending into its first child group when it holds only groups. */
const memberOf = (scene: SceneGraph, groupId: string): string => {
  const children = scene.nodes.filter((node) => node.parentId === groupId).sort((a, b) => (a.id < b.id ? -1 : 1));
  const service = children.find((node) => !isGroup(scene, node.id));
  return service?.id ?? memberOf(scene, children[0]?.id ?? groupId);
};

const anchorOf = (scene: SceneGraph, id: string): string => (isGroup(scene, id) ? memberOf(scene, id) : id);
const parentOf = (scene: SceneGraph, id: string): string | null => scene.nodes.find((node) => node.id === id)?.parentId ?? null;

/** Whether the two anchored ends share a parent group (or are one node) — what Mermaid rejects for a `{group}` edge. */
const sharesGroup = (scene: SceneGraph, from: string, to: string): boolean =>
  anchorOf(scene, from) === anchorOf(scene, to) || parentOf(scene, anchorOf(scene, from)) === parentOf(scene, anchorOf(scene, to));

/** What the writer must emit for an edge end: the node id, or a member service plus `{group}` for a group. */
const endpointOf = (scene: SceneGraph, id: string): string => (isGroup(scene, id) ? `${memberOf(scene, id)}{group}` : id);

describe('renderMermaid', () => {
  it('writes an architecture-beta document with groups, services and edges', () => {
    const out = renderMermaid(awsScene, { title: 'aws' });
    expect(out.startsWith(`${MERMAID_HEADER}\n`)).toBe(true);
    expect(out).toContain('%% aws\n');
    const account = awsScene.nodes.find((node) => node.kind === 'account');
    const region = awsScene.nodes.find((node) => node.kind === 'region');
    expect(out).toContain(`    group ${account?.id ?? ''}(cloud)["${account?.label ?? ''}"]\n`);
    expect(out).toContain(`    group ${region?.id ?? ''}(cloud)["${region?.label ?? ''}"] in ${account?.id ?? ''}\n`);
    const db = awsScene.nodes.find((node) => node.kind === 'database');
    expect(out).toMatch(new RegExp(`    service ${db?.id ?? ''}\\(database\\)\\["${db?.label ?? ''}"\\] in [a-z0-9]+\n`));
    for (const edge of awsScene.edges) {
      expect(out).toMatch(new RegExp(`    ${endpointOf(awsScene, edge.from)}:[LRTB] --> [LRTB]:${endpointOf(awsScene, edge.to)}\n`));
    }
  });

  it('limits icons to the built-in set', () => {
    for (const kind of ['database', 'cache']) expect(mermaidIcon(kind)).toBe('database');
    for (const kind of ['bucket', 'volume', 'snapshot', 'image']) expect(mermaidIcon(kind)).toBe('disk');
    for (const kind of ['cdn', 'dns_zone', 'internet_gateway', 'api']) expect(mermaidIcon(kind)).toBe('internet');
    for (const kind of ['account', 'region', 'network', 'subnet']) expect(mermaidIcon(kind)).toBe('cloud');
    expect(mermaidIcon('instance')).toBe('server');
    expect(mermaidIcon('made-up')).toBe('server');
    const out = renderMermaid(k8sScene);
    expect(out.match(/\((cloud|database|disk|internet|server)\)/g)?.length).toBe(k8sScene.nodes.length);
  });

  it('draws a container without children as a service, never an empty group', () => {
    const out = renderMermaid(k8sScene);
    for (const node of k8sScene.nodes) {
      const isParent = k8sScene.nodes.some((other) => other.parentId === node.id);
      expect(out).toContain(`    ${isParent ? 'group' : 'service'} ${node.id}(`);
    }
  });

  it('escapes brackets, angle brackets and quotes in labels with entity codes', () => {
    const out = renderMermaid(hostileScene());
    expect(out).not.toContain('<script');
    expect(out).not.toContain('onload="');
    expect(out).not.toContain('\u202e');
    expect(out).not.toContain('\u0000');
    expect(out).toContain('["#34;#62;#60;script#62;alert(1)#60;/script#62;"]');
    expect(out).toContain('["#93;#93;#62;#60;!--comment--#62;"]');
    for (const line of out.split('\n')) {
      if (line.includes('[')) expect(line.match(/\[/g)?.length, line).toBe(1);
    }
  });

  it('uses an undirected edge for a symmetric relationship and identifiers from engine ids', () => {
    const out = renderMermaid({ ...awsScene, edges: [{ ...awsScene.edges[0]!, kind: 'peers_with' }] });
    expect(out).toMatch(/:[LRTB] -- [LRTB]:/);
    const hostile = renderMermaid(hostileScene());
    expect(hostile).toMatch(/service nscripttag\(/);
    const keyword = renderMermaid({ ...awsScene, nodes: awsScene.nodes.map((node) => (node.kind === 'account' ? { ...node, id: 'group' } : node)) });
    expect(keyword).toContain(' group2(cloud)[');
    expect(keyword).not.toMatch(/ group\(/);
  });

  it('is byte-stable', () => {
    expect(renderMermaid(awsScene)).toBe(renderMermaid(awsScene));
  });
});

/**
 * `ARCH_TITLE` of mermaid 11.15's `architecture-beta` grammar (`@mermaid-js/parser`):
 * a bare label is `[\w ]+` only, so a hyphen or an entity code (`#34;`) needs the
 * quoted form. Checked here against the terminal verbatim; the app's docs renderer
 * (mermaid 11.15.0, `securityLevel: 'strict'`) was the manual check that found it.
 */
const ARCH_TITLE = /^\[(?:"([^"\\]|\\.)*"|'([^'\\]|\\.)*'|[\w ]+)\]$/;

describe('renderMermaid labels parse under the architecture-beta grammar', () => {
  const labelsOf = (out: string): string[] =>
    out
      .split('\n')
      .filter((line) => /^ {4}(?:group|service) /.test(line))
      .map((line) => line.slice(line.indexOf('['), line.lastIndexOf(']') + 1));

  it('writes every label in the quoted form the ARCH_TITLE terminal accepts', () => {
    const labels = [...labelsOf(renderMermaid(awsScene)), ...labelsOf(renderMermaid(k8sScene)), ...labelsOf(renderMermaid(hostileScene()))];
    expect(labels.length).toBeGreaterThan(0);
    for (const label of labels) {
      expect(label, label).toMatch(ARCH_TITLE);
      expect(label.startsWith('["') && label.endsWith('"]'), label).toBe(true);
    }
  });

  it('keeps a hyphenated host label such as eu-west-1 parseable', () => {
    const region = awsScene.nodes.find((node) => node.label.includes('-'));
    expect(region).toBeDefined();
    expect(renderMermaid(awsScene)).toContain(`["${region?.label ?? ''}"]`);
  });

  it('never leaves a raw double quote or backslash inside a quoted label', () => {
    const scene = { ...hostileScene() };
    const withBackslash = { ...scene, nodes: scene.nodes.map((node, i) => (i === 0 ? { ...node, label: 'a\\b"c' } : node)) };
    for (const label of labelsOf(renderMermaid(withBackslash))) {
      expect(label.slice(2, -2), label).not.toMatch(/["\\]/);
    }
    expect(renderMermaid(withBackslash)).toContain('["a#92;b#34;c"]');
  });
});

/**
 * Mermaid's architecture db reads `nodes[id].in` for both ends of every edge, so an
 * end must be a service (never a group id — that throws at render time), and
 * `{group}` means "the parent group of that service"; an edge whose two ends share
 * a parent group with the modifier throws as well.
 */
describe('renderMermaid group edges', () => {
  it('anchors a group end on a member service with {group}, never on the group id', () => {
    for (const scene of [awsScene, k8sScene]) {
      const out = renderMermaid(scene);
      const groups = scene.nodes.filter((node) => isGroup(scene, node.id)).map((node) => node.id);
      expect(groups.length).toBeGreaterThan(0);
      for (const group of groups) expect(out, group).not.toContain(`${group}{group}`);
      const groupEdges = scene.edges.filter((edge) => isGroup(scene, edge.from) || isGroup(scene, edge.to));
      expect(groupEdges.length).toBeGreaterThan(0);
      for (const edge of groupEdges) {
        const line = new RegExp(`    ${endpointOf(scene, edge.from)}:[LRTB] (?:-->|--) [LRTB]:${endpointOf(scene, edge.to)}\n`);
        // A nested-container edge (child group -> parent group) resolves both ends into one group: containment, not drawn.
        if (sharesGroup(scene, edge.from, edge.to)) expect(out, edge.id).not.toMatch(line);
        else expect(out, edge.id).toMatch(line);
      }
    }
  });

  it('skips an edge between a service and its own container (both ends would share a parent group)', () => {
    const subnet = awsScene.nodes.find((node) => node.kind === 'subnet' && awsScene.nodes.some((child) => child.parentId === node.id && !isGroup(awsScene, child.id)));
    const member = awsScene.nodes.find((node) => node.parentId === subnet?.id && !isGroup(awsScene, node.id));
    expect(subnet).toBeDefined();
    expect(member).toBeDefined();
    const edge = { ...awsScene.edges[0]!, id: 'zz-self', from: member?.id ?? '', to: subnet?.id ?? '' };
    const out = renderMermaid({ ...awsScene, edges: [edge] });
    expect(out).not.toMatch(/ (?:-->|--) /);
  });
});
