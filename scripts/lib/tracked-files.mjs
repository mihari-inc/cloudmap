// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const WALK_SKIP = new Set(['.git', 'node_modules', 'dist', 'coverage', '.pack-smoke']);

/**
 * @param {string} rootDir
 * @returns {readonly string[] | undefined} tracked paths, or undefined outside a git checkout
 */
const gitTrackedFiles = (rootDir) => {
  try {
    const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
      cwd: rootDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return output.split('\0').filter((entry) => entry.length > 0);
  } catch {
    return undefined;
  }
};

/**
 * @param {string} rootDir
 * @param {string} dir
 * @returns {readonly string[]}
 */
const walk = (rootDir, dir) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (WALK_SKIP.has(entry.name)) return [];
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(rootDir, full);
    return [relative(rootDir, full).split('\\').join('/')];
  });

/**
 * A link to a directory (an installed `node_modules`) and a deleted tracked file are
 * both listed by git, and neither can be read as a file.
 * @param {string} path
 * @returns {boolean}
 */
const isReadableFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/**
 * Lists the files of the repository: git-tracked and untracked-but-not-ignored files
 * inside a checkout, a plain directory walk otherwise. Paths are posix and root-relative.
 * @param {string} rootDir
 * @returns {readonly string[]}
 */
export const listRepositoryFiles = (rootDir) =>
  (gitTrackedFiles(rootDir) ?? walk(rootDir, rootDir)).filter((file) => isReadableFile(join(rootDir, file)));
