// SPDX-License-Identifier: MIT

/**
 * `cloudmap layout <graph.json>` — lays a snapshot out and writes the scene
 * graph as `cloudmap.scene/v1`. The document is stable (keys sorted, arrays in
 * id order), so it diffs cleanly and `render` can consume it directly.
 *
 * `--filter` and `--group-by` are the view the snapshot is laid out with; a
 * file that is already a scene is passed through and the flags are refused
 * loudly rather than ignored.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { renderJson } from '@mihari/cloudmap/render';

import type { CliCommand } from '../command.js';
import { writeText } from '../files.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { describeLayout, loadScene } from '../scene.js';
import { EXIT_OK } from '../usage.js';
import { buildView, describeView } from '../view.js';

const meta = { name: 'layout', description: 'Lay a snapshot out into a scene graph' };

const args = {
  file: { type: 'positional', description: 'Snapshot to lay out', valueHint: 'graph.json' },
  filter: { type: 'string', description: 'Keep only the resources this expression matches' },
  groupBy: { type: 'string', description: 'Ordered Group By keys, outermost first (e.g. account,vpc)' },
  out: { type: 'string', alias: 'o', description: 'Write the scene here instead of stdout' },
} satisfies ArgsDef;

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const view = buildView({ filter: parsed.filter, groupBy: parsed.groupBy });
  const loaded = await loadScene(parsed.file ?? '', view);
  if (loaded.viewIgnored === true) note(io, 'input is already a scene: --filter / --group-by need a snapshot and were not applied');
  else if (view !== undefined) note(io, `view: ${describeView(view)}`);

  await writeText(
    parsed.out,
    renderJson(loaded.scene, { pretty: true, ...(loaded.snapshotId === undefined ? {} : { snapshotId: loaded.snapshotId }) }),
    io,
  );
  if (loaded.stats !== undefined) note(io, describeLayout(loaded.stats));
  else note(io, `scene taken as it is: ${String(loaded.scene.nodes.length)} nodes`);
  return EXIT_OK;
};

/** The `layout` command. */
export const command: CliCommand = { meta, args, execute };
