// SPDX-License-Identifier: MIT

/**
 * Text that must never appear in a tracked file of the public repository:
 * absolute home-directory paths and the private campaign name of the sponsor.
 * Both patterns are assembled from fragments so this file passes its own check.
 */
const HOME_DIRECTORY_PREFIX = ['/', 'Users', '/'].join('');
const PRIVATE_CAMPAIGN_NAME = String.fromCharCode(86, 105, 103, 105, 101);

/** @type {readonly string[]} */
export const FORBIDDEN_PATTERNS = Object.freeze([HOME_DIRECTORY_PREFIX, PRIVATE_CAMPAIGN_NAME]);

/**
 * @typedef {object} ForbiddenHit
 * @property {string} file
 * @property {number} line 1-based line number
 * @property {string} pattern
 */

/**
 * Finds every line of `text` containing one of the forbidden patterns.
 * @param {string} file
 * @param {string} text
 * @param {readonly string[]} [patterns]
 * @returns {readonly ForbiddenHit[]}
 */
export const findForbiddenText = (file, text, patterns = FORBIDDEN_PATTERNS) =>
  text.split('\n').flatMap((line, index) =>
    patterns
      .filter((pattern) => line.includes(pattern))
      .map((pattern) => Object.freeze({ file, line: index + 1, pattern })),
  );
