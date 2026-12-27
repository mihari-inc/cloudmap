// SPDX-License-Identifier: MIT

/**
 * `validateBlueprint()`: the zod parse plus the four structural rules a document must
 * satisfy that a per-field schema cannot express.
 *
 * GEOMETRY IS TOTAL, in both directions. Every resource has a box, and every box belongs
 * to a resource. This is the invariant the whole subpath rests on: because there is no
 * observation behind an authored document, there is nothing for a layout pass to
 * compute, and a partial geometry would quietly hand half the drawing back to ELK and
 * move boxes the author placed by hand.
 *
 * The other three are ordinary referential integrity — unique ids, resolvable `parentId`,
 * resolvable edge endpoints — plus the {@link MAX_BLUEPRINT_RESOURCES} cap, which the
 * schema carries as `maxItems` so the generated JSON Schema states it too.
 */
import { z } from 'zod';

import { MAX_LISTED_ISSUES, boundedSafeParse, issuesLeft } from '../bounded-parse.js';
import { CloudmapError } from '../errors.js';
import type { Blueprint } from './schema.js';
import { BlueprintSchema } from './schema.js';

/** Error code thrown by {@link validateBlueprint}. */
export const E_BLUEPRINT_INVALID = 'E_BLUEPRINT_INVALID';

/** One validation problem, path in dotted form (`resources.3.id`). */
export interface BlueprintIssue {
  readonly path: string;
  readonly code: string;
  readonly message: string;
}

export type BlueprintValidation = { readonly ok: true; readonly blueprint: Blueprint } | { readonly ok: false; readonly issues: readonly BlueprintIssue[] };

const toIssue = (issue: z.core.$ZodIssue): BlueprintIssue => ({
  path: issue.path.map(String).join('.'),
  code: issue.code,
  message: issue.message,
});

const issue = (path: string, message: string): BlueprintIssue => ({ path, code: 'custom', message });

const duplicateIssues = (doc: Blueprint): readonly BlueprintIssue[] => {
  const seen = new Set<string>();
  const duplicates = doc.resources.filter((r) => (seen.has(r.id) ? true : (seen.add(r.id), false)));
  return duplicates.map((r) => issue('resources', `duplicate resource id ${r.id}`));
};

const geometryIssues = (doc: Blueprint, ids: ReadonlySet<string>): readonly BlueprintIssue[] => {
  const missing = doc.resources.filter((r) => doc.geometry[r.id] === undefined);
  const orphans = Object.keys(doc.geometry).filter((id) => !ids.has(id));
  return [
    ...missing.map((r) => issue(`geometry.${r.id}`, `geometry is total: resource ${r.id} has no box, and an authored document has no layout pass to compute one`)),
    ...orphans.map((id) => issue(`geometry.${id}`, `geometry is total: box ${id} belongs to no resource of this document`)),
  ];
};

const referenceIssues = (doc: Blueprint, ids: ReadonlySet<string>): readonly BlueprintIssue[] => [
  ...doc.resources
    .filter((r) => r.parentId !== null && !ids.has(r.parentId))
    .map((r) => issue(`resources.${r.id}.parentId`, `parent ${String(r.parentId)} is not in this document`)),
  ...doc.relationships
    .flatMap((rel) => [
      ...(ids.has(rel.from) ? [] : [issue(`relationships.${rel.key}.from`, `endpoint ${rel.from} is not in this document`)]),
      ...(ids.has(rel.to) ? [] : [issue(`relationships.${rel.key}.to`, `endpoint ${rel.to} is not in this document`)]),
    ]),
];

const annotationIssues = (doc: Blueprint): readonly BlueprintIssue[] => {
  const seen = new Set<string>();
  return doc.annotations
    .filter((a) => (seen.has(a.id) ? true : (seen.add(a.id), false)))
    .map((a) => issue('annotations', `duplicate annotation id ${a.id}`));
};

/** Validates without throwing. Lists the first {@link MAX_LISTED_ISSUES} issues at most. */
export const safeValidateBlueprint = (input: unknown): BlueprintValidation => {
  const parsed = boundedSafeParse(BlueprintSchema, input);
  if (!parsed.success) return { ok: false, issues: Object.freeze(parsed.error.issues.map(toIssue)) };
  const doc = parsed.data;
  const ids = new Set(doc.resources.map((r) => r.id));
  const issues = [...duplicateIssues(doc), ...geometryIssues(doc, ids), ...referenceIssues(doc, ids), ...annotationIssues(doc)];
  return issues.length === 0 ? { ok: true, blueprint: doc } : { ok: false, issues: Object.freeze(issues.slice(0, MAX_LISTED_ISSUES)) };
};

const MAX_ISSUES_IN_MESSAGE = 5;

/** Validates a parsed JSON document; throws `CloudmapError` (`E_BLUEPRINT_INVALID`) listing the first issues. */
export const validateBlueprint = (input: unknown): Blueprint => {
  const result = safeValidateBlueprint(input);
  if (result.ok) return result.blueprint;
  const shown = result.issues.slice(0, MAX_ISSUES_IN_MESSAGE).map((i) => `${i.path || '<root>'}: ${i.message}`);
  const more = issuesLeft(result.issues.length, MAX_ISSUES_IN_MESSAGE);
  throw new CloudmapError(E_BLUEPRINT_INVALID, `Invalid cloudmap.blueprint/v1 document: ${shown.join('; ')}${more}`, { cause: result.issues });
};
