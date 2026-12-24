// SPDX-License-Identifier: MIT

/**
 * `cloudmap render <file> --format …` — writes a scene as SVG, PNG or JSON
 * through the engine's exporter registry.
 *
 * `--filter` and `--group-by` describe the view the snapshot is laid out with;
 * a file that is already a scene is drawn as it is and the flags are refused
 * loudly rather than ignored.
 */
import type { ArgsDef } from 'citty';
import { parseArgs } from 'citty';

import { EXPORT_FORMATS } from '@mihari/cloudmap/render';

import type { CliCommand } from '../command.js';
import { assertExportable, writeScene } from '../export.js';
import type { CliIo } from '../io.js';
import { note } from '../io.js';
import { describeLayout, loadScene } from '../scene.js';
import { EXIT_OK } from '../usage.js';
import { buildView, describeView } from '../view.js';

export { E_RENDER_BINARY_STDOUT, E_RENDER_FORMAT } from '../export.js';

const meta = { name: 'render', description: `Render a snapshot or a scene (${EXPORT_FORMATS.join(', ')})` };

const args = {
  file: { type: 'positional', description: 'Snapshot or scene to render', valueHint: 'graph.json' },
  format: { type: 'string', description: `Output format (${EXPORT_FORMATS.join('|')})`, default: 'svg' },
  filter: { type: 'string', description: 'Keep only the resources this expression matches (snapshot input only)' },
  groupBy: { type: 'string', description: 'Ordered Group By keys, outermost first (snapshot input only)' },
  out: { type: 'string', alias: 'o', description: 'Write the document here instead of stdout' },
} satisfies ArgsDef;

const execute = async (rawArgs: readonly string[], io: CliIo): Promise<number> => {
  const parsed = parseArgs<typeof args>([...rawArgs], args);
  const format = parsed.format ?? 'svg';
  assertExportable(format, parsed.out);

  const view = buildView({ filter: parsed.filter, groupBy: parsed.groupBy });
  const loaded = await loadScene(parsed.file ?? '', view);
  if (loaded.viewIgnored === true) note(io, 'input is already a scene: --filter / --group-by need a snapshot and were not applied');
  else if (view !== undefined) note(io, `view: ${describeView(view)}`);
  if (loaded.stats !== undefined) note(io, describeLayout(loaded.stats));

  await writeScene(format, loaded.scene, parsed.out, loaded.snapshotId, io, loaded.blueprint === true ? { blueprint: true } : {});
  return EXIT_OK;
};

/** The `render` command. */
export const command: CliCommand = { meta, args, execute };
