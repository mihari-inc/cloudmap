// SPDX-License-Identifier: MIT

/**
 * Bounds on `=~` patterns. JavaScript has no regular-expression timeout, and the
 * filter grammar accepts arbitrary user text (a viewer search box, a saved view,
 * a query string), so a pattern such as `(a+)+$` matched against a long value
 * would backtrack catastrophically and block the thread it runs on.
 *
 * Two cheap, purely static bounds keep that out: a length cap and a scan for a
 * quantified group whose body itself repeats or alternates — the shape behind
 * exponential backtracking. The scan is deliberately conservative: it rejects a
 * few harmless patterns (`(a(b|c))+`) rather than reason about the whole
 * language. It never executes the pattern.
 */

/** Longest accepted `=~` pattern, in characters. */
export const MAX_FILTER_REGEX_LENGTH = 200;

interface Quantifier {
  /** `true` when the quantifier can repeat its atom two or more times. */
  readonly amplifying: boolean;
  /** Offset just after the quantifier. */
  readonly end: number;
}

const BRACES = /^\{(\d+)(,(\d*))?\}/;
/** `(`, optionally followed by a non-capturing, look-around or named-group prefix. */
const GROUP_PREFIX = /^\((\?(:|=|!|<=|<!|<[A-Za-z_$][\w$]*>))?/;

/** The quantifier at `i`, or `undefined` when no quantifier starts there. */
const readQuantifier = (pattern: string, i: number): Quantifier | undefined => {
  const ch = pattern.charAt(i);
  if (ch === '*' || ch === '+') return { amplifying: true, end: i + 1 };
  if (ch === '?') return { amplifying: false, end: i + 1 };
  if (ch !== '{') return undefined;
  const braces = BRACES.exec(pattern.slice(i));
  if (braces === null) return undefined;
  const min = Number(braces[1]);
  const max = braces[2] === undefined ? min : braces[3] === '' ? Number.POSITIVE_INFINITY : Number(braces[3]);
  return { amplifying: max >= 2, end: i + braces[0].length };
};

/** Offset just after the character class starting at `i` (`[` … `]`, escapes honoured). */
const skipCharacterClass = (pattern: string, i: number): number => {
  let j = i + 1;
  while (j < pattern.length) {
    const ch = pattern.charAt(j);
    if (ch === '\\') j += 2;
    else if (ch === ']') return j + 1;
    else j += 1;
  }
  return pattern.length;
};

const mark = (stack: boolean[]): void => {
  if (stack.length > 0) stack[stack.length - 1] = true;
};

/**
 * `true` when a group that repeats contains a repetition or an alternation —
 * the nested-quantifier shape that backtracks exponentially. Linear in the
 * pattern length, which is already capped.
 */
const hasNestedQuantifier = (pattern: string): boolean => {
  const marked: boolean[] = [false];
  let i = 0;
  while (i < pattern.length) {
    const ch = pattern.charAt(i);
    if (ch === '\\') {
      i += 2;
    } else if (ch === '[') {
      i = skipCharacterClass(pattern, i);
    } else if (ch === '(') {
      const prefix = GROUP_PREFIX.exec(pattern.slice(i));
      marked.push(false);
      i += prefix === null ? 1 : prefix[0].length;
    } else if (ch === ')') {
      const body = marked.pop() ?? false;
      const quantifier = readQuantifier(pattern, i + 1);
      if (body && quantifier?.amplifying === true) return true;
      if (body || quantifier !== undefined) mark(marked);
      i = quantifier === undefined ? i + 1 : quantifier.end;
    } else if (ch === '|') {
      mark(marked);
      i += 1;
    } else {
      const quantifier = readQuantifier(pattern, i);
      if (quantifier === undefined) i += 1;
      else {
        mark(marked);
        i = quantifier.end;
      }
    }
  }
  return false;
};

/**
 * Why `pattern` is not accepted as an `=~` value, or `undefined` when it is.
 *
 * @param pattern - The raw pattern text, unanchored and without flags.
 * @returns A human-readable reason, suitable for a parse error message.
 */
export const filterRegexRejection = (pattern: string): string | undefined => {
  if (pattern.length > MAX_FILTER_REGEX_LENGTH) {
    return `regular expression is too long (${String(pattern.length)} characters, maximum ${String(MAX_FILTER_REGEX_LENGTH)})`;
  }
  try {
    new RegExp(pattern);
  } catch (error) {
    return `invalid regular expression: ${error instanceof Error ? error.message : String(error)}`;
  }
  return hasNestedQuantifier(pattern)
    ? 'regular expression is too complex: a repeated group that itself repeats or alternates can backtrack exponentially'
    : undefined;
};

/**
 * Compiles an `=~` pattern case-insensitively once it passes
 * {@link filterRegexRejection}.
 *
 * @param pattern - The raw pattern text.
 * @returns The compiled expression, or `undefined` when the pattern is invalid,
 *   too long or too complex — the evaluator then treats `=~` as a non-match.
 */
export const compileFilterRegex = (pattern: string): RegExp | undefined =>
  filterRegexRejection(pattern) === undefined ? new RegExp(pattern, 'i') : undefined;
