// SPDX-License-Identifier: MIT

/** Tag and display-name helpers shared by the handlers. */
import { readTagsAt } from '../read.js';
import type { Json } from '../read.js';

/** Every spelling of a tag collection an AWS response uses, in lookup order. */
const TAG_PATHS = Object.freeze(['Tags', 'TagList', 'TagSet', 'tags', 'TagSpecifications']);

/** Tags of an API object, whatever shape the service returns them in. */
export const tagsOf = (item: Json): Readonly<Record<string, string>> => readTagsAt(item, TAG_PATHS);

/**
 * Display name of a node: the `Name` tag, else the identifier the API gave.
 *
 * @param tags - the object's tags.
 * @param fallback - the identifier to use when there is no `Name` tag.
 */
export const displayName = (tags: Readonly<Record<string, string>>, fallback: string): string =>
  tags['Name'] ?? tags['name'] ?? fallback;
