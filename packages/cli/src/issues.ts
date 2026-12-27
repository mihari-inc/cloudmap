// SPDX-License-Identifier: MIT

/** How a command reports a document the engine refused. */
import { MAX_LISTED_ISSUES } from '@mihari/cloudmap';
import type { SnapshotIssue } from '@mihari/cloudmap';

import type { CliIo } from './io.js';
import { note } from './io.js';

/** Issues printed before the count is summarised. */
const MAX_PRINTED_ISSUES = 20;

/** `<n> <noun> in <path>:`, then the first issues. The engine lists no more than {@link MAX_LISTED_ISSUES}: a full list is a minimum. */
export const noteIssues = (io: CliIo, noun: string, path: string, issues: readonly SnapshotIssue[]): void => {
  const isFull = issues.length >= MAX_LISTED_ISSUES;
  note(io, `${isFull ? 'at least ' : ''}${String(issues.length)} ${noun} in ${path}:`);
  for (const issue of issues.slice(0, MAX_PRINTED_ISSUES)) {
    note(io, `  ${issue.path === '' ? '<root>' : issue.path}: ${issue.message}`);
  }
  if (issues.length > MAX_PRINTED_ISSUES) note(io, `  (+${String(issues.length - MAX_PRINTED_ISSUES)} ${isFull ? 'or ' : ''}more)`);
};
