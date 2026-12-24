// SPDX-License-Identifier: MIT

/**
 * The `--filter` / `--group-by` pair, shared by `layout` and `render`.
 *
 * Both flags describe a {@link View}, which is what the layout pipeline already
 * accepts: the filter is the engine's boolean grammar (`type=ec2 AND env=prod`)
 * and Group By is an ordered list, outermost key first.
 */
import { parseFilterOrThrow } from '@mihari/cloudmap';
import type { View } from '@mihari/cloudmap';

import { CliError } from './errors.js';
import { EXIT_VALIDATION } from './usage.js';

/** `--group-by` named nothing usable. */
export const E_VIEW_GROUP_BY = 'E_VIEW_GROUP_BY';

/** Separator of a `--group-by` list: `--group-by account,vpc`. */
export const GROUP_BY_SEPARATOR = ',';

/** What the two flags carry, before a {@link View} is built from them. */
export interface ViewFlags {
  readonly filter?: string | undefined;
  readonly groupBy?: string | undefined;
}

/** Splits `account, vpc` into `['account', 'vpc']`, dropping empty entries. */
export const parseGroupBy = (value: string | undefined): readonly string[] =>
  value === undefined
    ? []
    : value
        .split(GROUP_BY_SEPARATOR)
        .map((key) => key.trim())
        .filter((key) => key !== '');

/**
 * Builds the {@link View} the flags describe, or `undefined` when neither was
 * given — so a run without them keeps the pipeline's own defaults.
 *
 * @throws CliError when `--group-by` is present but names no key, and the
 * engine's `E_FILTER_SYNTAX` (exit 3) when `--filter` does not parse.
 */
export const buildView = (flags: ViewFlags): View | undefined => {
  const filter = flags.filter?.trim() ?? '';
  const groupBy = parseGroupBy(flags.groupBy);
  if (flags.groupBy !== undefined && groupBy.length === 0) {
    throw new CliError(E_VIEW_GROUP_BY, '--group-by takes at least one key, e.g. --group-by account,vpc', EXIT_VALIDATION);
  }
  if (filter === '' && groupBy.length === 0) return undefined;
  // Parsed here so a syntax error is reported before the snapshot is laid out.
  if (filter !== '') parseFilterOrThrow(filter);
  return { name: 'cli', filter, groupBy: [...groupBy], projection: '2d', excludedKinds: [] };
};

/** One-line summary of the view a run applied, for stderr. */
export const describeView = (view: View): string =>
  [
    view.filter === '' ? undefined : `filter ${view.filter}`,
    view.groupBy.length === 0 ? undefined : `group by ${view.groupBy.join(GROUP_BY_SEPARATOR)}`,
  ]
    .filter((part): part is string => part !== undefined)
    .join(', ');
