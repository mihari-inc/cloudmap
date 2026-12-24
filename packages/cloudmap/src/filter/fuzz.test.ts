// SPDX-License-Identifier: MIT
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Resource, Snapshot } from '../model/index.js';
import { evalFilter } from './eval.js';
import { FILTER_KEYWORDS, FILTER_OPS, type FilterNode, type FilterOp, printFilter } from './grammar.js';
import { parseFilter } from './parse.js';

const fixturesDir = fileURLToPath(new URL('../../../../fixtures/snapshots/', import.meta.url));
const snapshot = JSON.parse(readFileSync(`${fixturesDir}aws-small.json`, 'utf8')) as Snapshot;
const resource = snapshot.resources[0] as Resource;

const isKeyword = (word: string): boolean => FILTER_KEYWORDS.includes(word.toLowerCase());
const WORD_START = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ_';
const WORD_REST = `${WORD_START}0123456789.-/`;
const charFrom = (alphabet: string): fc.Arbitrary<string> => fc.constantFrom(...alphabet.split(''));

/** A bare word the scanner reads as one field/value token and never as a keyword. */
const word: fc.Arbitrary<string> = fc
  .tuple(charFrom(WORD_START), fc.array(charFrom(WORD_REST), { maxLength: 7 }))
  .map(([first, rest]) => `${first}${rest.join('')}`)
  .filter((w) => !isKeyword(w) && w.toLowerCase() !== 'tag');

const field: fc.Arbitrary<string> = fc.oneof(word, word.map((key) => `tag:${key}`), fc.constant('tag'));
const op: fc.Arbitrary<FilterOp> = fc.constantFrom(...FILTER_OPS);
const anyValue: fc.Arbitrary<string> = fc.oneof(fc.string(), fc.string({ unit: 'grapheme' }), word);

const term: fc.Arbitrary<FilterNode> = fc
  .tuple(field, op, anyValue, word)
  .map(([f, o, value, safe]) => ({ type: 'term', field: f, op: o, value: o === '=~' ? safe : value }));
const text: fc.Arbitrary<FilterNode> = anyValue.map((value) => ({ type: 'text', value }));

const { node } = fc.letrec<{ node: FilterNode; leaf: FilterNode; notNode: FilterNode; andNode: FilterNode; orNode: FilterNode }>(
  (tie) => ({
    leaf: fc.oneof(term, text),
    notNode: tie('node').map((operand) => ({ type: 'not', operand })),
    andNode: fc
      .array(fc.oneof(tie('leaf'), tie('notNode'), tie('orNode')), { minLength: 2, maxLength: 4 })
      .map((operands) => ({ type: 'and', operands })),
    orNode: fc
      .array(fc.oneof(tie('leaf'), tie('notNode'), tie('andNode')), { minLength: 2, maxLength: 4 })
      .map((operands) => ({ type: 'or', operands })),
    node: fc.oneof({ depthSize: 'small', withCrossShrink: true }, tie('leaf'), tie('notNode'), tie('andNode'), tie('orNode')),
  }),
);
const ast: fc.Arbitrary<FilterNode> = fc.oneof({ arbitrary: node, weight: 20 }, { arbitrary: fc.constant<FilterNode>({ type: 'all' }), weight: 1 });

describe('filter grammar — property tests', () => {
  it('parse(print(ast)) round-trips every generated AST', () => {
    fc.assert(
      fc.property(ast, (tree) => {
        const printed = printFilter(tree);
        const result = parseFilter(printed);
        expect(result, printed).toEqual({ ok: true, ast: tree });
      }),
      { numRuns: 500 },
    );
  });

  it('parseFilter never throws on arbitrary strings and reports in-range positions', () => {
    fc.assert(
      fc.property(fc.oneof(fc.string(), fc.string({ unit: 'binary' }), fc.string({ unit: 'grapheme' })), (input) => {
        const result = parseFilter(input);
        if (!result.ok) {
          expect(result.error.position).toBeGreaterThanOrEqual(0);
          expect(result.error.position).toBeLessThanOrEqual(input.length);
          expect(result.error.message.length).toBeGreaterThan(0);
        }
      }),
      { numRuns: 1000 },
    );
  });

  it('print is a fixed point: parse(print(parse(s))) === parse(s) for every accepted string', () => {
    const grammarish = fc.array(
      fc.oneof(
        word,
        fc.constantFrom('AND', 'OR', 'NOT', '(', ')', ' ', '"', "'", '=', ':', '!=', '=~', '>', '<', 'tag:', 'tag:env=prod', '"a b"'),
      ),
      { maxLength: 12 },
    ).map((parts) => parts.join(fc.sample(fc.constantFrom('', ' '), 1)[0]));
    fc.assert(
      fc.property(fc.oneof(grammarish, fc.string()), (input) => {
        const first = parseFilter(input);
        if (!first.ok) return;
        const second = parseFilter(printFilter(first.ast));
        expect(second).toEqual(first);
      }),
      { numRuns: 1000 },
    );
  });

  it('evalFilter never throws for any generated AST', () => {
    fc.assert(
      fc.property(ast, (tree) => {
        expect(typeof evalFilter(tree, resource)).toBe('boolean');
      }),
      { numRuns: 300 },
    );
  });
});
