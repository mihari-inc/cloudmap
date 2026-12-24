// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { loadSnapshotFixture } from '../graph/testing.js';
import type { SceneGraph } from './scene.js';
import { d2Identifiers, renderD2 } from './d2.js';
import { hostileNames, hostileScene, sceneFromSnapshot } from './testing.js';

const awsScene = sceneFromSnapshot(loadSnapshotFixture('aws-small'));

describe('renderD2', () => {
  it('nests containers and addresses edges by their full path', () => {
    const out = renderD2(awsScene, { title: 'aws' });
    expect(out.startsWith('# aws\n')).toBe(true);
    expect(out).toContain('direction: right\n');
    const account = awsScene.nodes.find((node) => node.kind === 'account');
    const vpc = awsScene.nodes.find((node) => node.kind === 'network');
    expect(account).toBeDefined();
    expect(out).toContain(`${account?.id ?? ''}: {\n  label: "${account?.label ?? ''}"`);
    // the VPC is two levels down: its block is indented under the region, itself under the account
    expect(out).toMatch(new RegExp(`\n    ${vpc?.id ?? ''}: \\{\n      label: "`));
    for (const edge of awsScene.edges) {
      expect(out).toMatch(new RegExp(`\n[a-z0-9.]+\\.${edge.from} -> [a-z0-9.]+\\.${edge.to}: "${edge.kind}"`));
    }
  });

  it('derives identifiers from engine ids using [a-z0-9] only, unique and never a D2 keyword', () => {
    const ids = d2Identifiers(['n-a', 'N_A', 'na', '"><x>', 'label', 'style']);
    expect([...ids.values()].every((id) => /^[a-z0-9]+$/.test(id))).toBe(true);
    expect(new Set(ids.values()).size).toBe(6);
    expect(ids.get('na')).toBe('na');
    expect(ids.get('label')).toBe('label2');
    expect(ids.get('style')).toBe('style2');
  });

  it('marks non-authoritative edges with a dash and no colour', () => {
    const out = renderD2(awsScene);
    expect(out).toContain('style.stroke-dash: 3');
    expect(out).not.toMatch(/#[0-9a-f]{6}/i);
    expect(out).not.toContain('stroke: ');
    expect(out).not.toContain('fill: ');
  });

  it('gives a database a cylinder and a queue a queue shape', () => {
    const scene: SceneGraph = {
      ...awsScene,
      nodes: awsScene.nodes.map((node) => (node.kind === 'target_group' ? { ...node, kind: 'queue' } : node)),
    };
    const out = renderD2(scene);
    expect(out).toContain('shape: cylinder');
    expect(out).toContain('shape: queue');
  });

  it('uses a host icon url only when the hook answers an https or root-relative url', () => {
    const icons = renderD2(awsScene, { iconUrlOf: (node) => (node.kind === 'instance' ? 'https://icons.example/ec2.svg' : 'javascript:alert(1)') });
    expect(icons).toContain('icon: https://icons.example/ec2.svg');
    expect(icons).toContain('shape: image');
    expect(icons).not.toContain('javascript:');
  });

  it('escapes every hostile label as a quoted string', () => {
    const out = renderD2(hostileScene());
    expect(out).toContain('label: "\\"><script>alert(1)</script>"');
    expect(out).not.toContain('\n\n\n');
    expect(out).not.toContain('\u202e');
    expect(out).not.toContain('\u0000');
    expect(out).not.toMatch(/[^\\]\$\{/);
    for (const name of hostileNames()) {
      if (name.value.includes('\n')) expect(out).not.toContain(name.value);
    }
    // a raw newline never splits a label: every label sits on one line
    for (const line of out.split('\n')) {
      if (line.includes('label: "')) expect(line.endsWith('"')).toBe(true);
    }
  });

  it('is byte-stable', () => {
    expect(renderD2(awsScene)).toBe(renderD2(awsScene));
  });
});
