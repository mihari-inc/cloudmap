// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import { MAX_LISTED_ISSUES, boundedSafeParse } from './bounded-parse.js';

const EstateSchema = z.object({
  name: z.string(),
  boxes: z.record(z.string(), z.number()).optional(),
  resources: z.array(z.strictObject({ id: z.string().min(1), ports: z.array(z.number().min(0)) })),
  notes: z.array(z.string()).optional(),
  zones: z.array(z.string()).max(3).optional(),
});
const row = { id: 'a', ports: [443] };
const estate = (resources: unknown, rest: Readonly<Record<string, unknown>> = {}): unknown => ({ name: 'prod', ...rest, resources });

/** Entries of a document too large to be handed to zod whole. */
const LARGE = 20_000;
/** More refused values than a function call can take as arguments, which is how zod hands them up a level. */
const HUGE = 300_000;
const keyed = (count: number, value: unknown): Readonly<Record<string, unknown>> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, value]));

const problemsOf = (input: unknown): readonly string[] => {
  const result = boundedSafeParse(EstateSchema, input);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.map(String).join('.')}: ${issue.message}`);
};
const pathsOf = (input: unknown): readonly string[] => problemsOf(input).map((problem) => problem.split(':')[0] ?? '');

describe('boundedSafeParse', () => {
  it('returns the parsed document when it is valid, whatever its size', () => {
    const large = estate(Array.from({ length: LARGE }, () => row), { notes: Array(LARGE).fill('seen') });
    expect(boundedSafeParse(EstateSchema, estate([row]))).toEqual({ success: true, data: estate([row]) });
    expect(boundedSafeParse(EstateSchema, large)).toEqual({ success: true, data: large });
  });

  it('lists every problem of a document, small or large, at its path', () => {
    const bad = [0, row, { id: '', ports: [-1, 80, 'x'] }];
    const paths = ['name', 'resources.0', 'resources.2.id', 'resources.2.ports.0', 'resources.2.ports.2'];
    expect(pathsOf(estate(bad, { name: 1 }))).toEqual(paths);
    expect(pathsOf(estate([...bad, ...Array.from({ length: LARGE }, () => row)], { name: 1 }))).toEqual(paths);
  });

  it.each([
    ['of the wrong type', 0],
    ['refused by a rule', { id: '', ports: [] }],
    ['with a key too many', { ...row, extra: 1 }],
  ])('lists the first problems only of hundreds of thousands of entries %s', (_what, entry) => {
    const paths = pathsOf(estate(Array(HUGE).fill(entry)));
    expect(paths).toHaveLength(MAX_LISTED_ISSUES);
    expect(paths[0]).toMatch(/^resources\.0/);
  });

  it('lists as many of a small document, and of entries with several problems each', () => {
    expect(problemsOf(estate(Array(600).fill({})))).toHaveLength(MAX_LISTED_ISSUES);
    expect(problemsOf(estate(Array(HUGE).fill({ id: '', ports: [-1, -2] })))).toHaveLength(MAX_LISTED_ISSUES);
  });

  it.each([
    ['a list', (value: z.ZodType) => z.array(value), Array(5_000).fill(0)],
    ['an optional list', (value: z.ZodType) => z.array(value).optional(), Array(5_000).fill(0)],
    ['a list in a list', (value: z.ZodType) => z.array(z.array(value)), [Array(5_000).fill(0)]],
    ['a map', (value: z.ZodType) => z.record(z.string(), value), keyed(5_000, 0)],
  ])('reads no further of %s once it has them: an issue left out costs memory all the same', (_what, holding, rows) => {
    let read = 0;
    const refused = z.number().refine(() => {
      read += 1;
      return false;
    });
    expect(boundedSafeParse(z.object({ rows: holding(refused) }), { rows }).success).toBe(false);
    expect(read).toBeLessThanOrEqual(2 * MAX_LISTED_ISSUES);
  });

  it('lists what zod says of a large value as a whole beside the issues of its entries', () => {
    const rest = { name: 1, boxes: Array(HUGE).fill(0), zones: Array(HUGE).fill('a') };
    expect(pathsOf(estate([0, { ...row, ports: Array(LARGE).fill(1), extra: 1 }], rest))).toEqual(['name', 'boxes', 'resources.0', 'resources.1', 'zones']);
  });

  it('reads the lists and the maps of an entry the same way, whatever their size', () => {
    const ports = Array(LARGE).fill(443);
    expect(boundedSafeParse(EstateSchema, estate([row, { id: 'b', ports }])).success).toBe(true);
    const paths = pathsOf(estate([row, { id: 'b', ports: [...ports, ...Array(HUGE).fill(-1)] }]));
    expect(paths).toHaveLength(MAX_LISTED_ISSUES);
    expect(paths[0]).toBe(`resources.1.ports.${LARGE}`);
    expect(pathsOf(estate([row], { boxes: { ...keyed(LARGE, 1), last: 'x' } }))).toEqual(['boxes.last']);
    expect(pathsOf(estate([row], { boxes: keyed(LARGE, 'x') }))).toHaveLength(MAX_LISTED_ISSUES);
  });

  it('finds the refused key of a large map, and the bad entries on both sides of a large one', () => {
    const KeyedSchema = z.object({ boxes: z.record(z.string().max(6), z.number()), rows: z.array(z.array(z.number())) });
    const found = boundedSafeParse(KeyedSchema, { boxes: { ...keyed(LARGE, 1), 'too long': 1 }, rows: [['x'], Array(LARGE).fill(0), [0, 'x']] });
    expect(found.success ? [] : found.error.issues.map((issue) => issue.path)).toEqual([
      ['boxes', 'too long'],
      ['rows', 0, 0],
      ['rows', 2, 1],
    ]);
  });

  it('refuses a list longer than its schema allows', () => {
    expect(problemsOf(estate([row], { zones: Array(HUGE).fill('a') }))).toEqual(['zones: Too big: expected array to have <=3 items']);
  });

  it.each([
    ['a list', { unknown: Array(HUGE).fill(0) }],
    ['its own keys', keyed(HUGE, 0)],
  ])('ignores what the schema does not know, however large: %s', (_what, unknown) => {
    expect(boundedSafeParse(EstateSchema, estate([row], unknown))).toEqual({ success: true, data: estate([row]) });
  });

  it('ignores it at every level, and takes what the schema leaves open as it is', () => {
    const large = Array(HUGE).fill(0);
    const NodeSchema = z.object({ network: z.object({ ports: z.array(z.number()) }).optional(), raw: z.unknown() });
    const nodes = [{ network: { ports: [443], flows: large }, raw: large }, { raw: 0 }];
    expect(boundedSafeParse(z.object({ nodes: z.array(NodeSchema) }), { nodes })).toEqual({
      success: true,
      data: { nodes: [{ network: { ports: [443] }, raw: large }, { raw: 0 }] },
    });
  });

  it('checks the length of a list on the list itself', () => {
    const ListsSchema = z.object({ rows: z.array(z.number()).min(1), notes: z.array(z.number()).min(1) });
    const rows = Array(LARGE).fill(0);
    expect(boundedSafeParse(ListsSchema, { rows, notes: [0] }).success).toBe(true);
    expect(boundedSafeParse(ListsSchema, { rows, notes: [] })).toMatchObject({ success: false, error: { issues: [{ path: ['notes'] }] } });
  });

  it('reads a document nested deeper than the call stack', () => {
    const deep = JSON.parse(`${'['.repeat(50_000)}${']'.repeat(50_000)}`) as unknown;
    expect(problemsOf(estate([deep]))).toEqual(['resources.0: Invalid input: expected object, received array']);
  });

  it('refuses a body that is not an object as zod does', () => {
    expect(problemsOf(Array(HUGE).fill(0))).toEqual([': Invalid input: expected object, received array']);
  });
});
