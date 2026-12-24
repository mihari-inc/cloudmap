// SPDX-License-Identifier: MIT

/**
 * Document identity: `blueprintId(doc) = sha256Hex(canonicalJson(doc))`, computed with
 * the engine's OWN helpers from `../model/ids.js` — the same canonical JSON and the same
 * WebCrypto digest a snapshot's `contentHash` uses, so the two live in one hash space
 * and a host needs no second hashing rule.
 *
 * `id` ITSELF IS LEFT OUT OF THE HASH, because a field cannot contain its own digest.
 * That is the same trick `contentHash` plays on a snapshot (it hashes a projection, not
 * the envelope), and it is the only difference from the literal recipe.
 *
 * WHY THIS HASH IS NOT A SNAPSHOT'S. `contentHash` deliberately drops provenance,
 * timestamps and geometry so that two pushes of an unchanged estate collide and ADR-5's
 * "an identical push bumps lastSeenAt and never inserts" holds. A blueprint hash has the
 * opposite job: moving one box by one pixel IS a new revision of the design, so geometry,
 * annotations and the author's name are all inside the digest. Two documents that hash
 * alike are the same drawing.
 *
 * The ops in `ops.ts` are synchronous and hashing is not, so an op bumps `version` and
 * leaves `id` alone; a host stamps the new id with {@link stampBlueprintId} when it
 * saves, and {@link verifyBlueprintId} is how it tells a saved revision from a draft.
 */
import { canonicalJson, sha256Hex } from '../model/ids.js';
import type { Blueprint, BlueprintContent } from './schema.js';

/** sha256 hex of the canonical JSON of the document, `id` excluded. */
export const blueprintId = async (doc: BlueprintContent): Promise<string> => {
  const { id: _self, ...content } = doc;
  return sha256Hex(canonicalJson(content));
};

/** The same document carrying its content hash. */
export const stampBlueprintId = async (doc: BlueprintContent): Promise<Blueprint> => ({ ...doc, id: await blueprintId(doc) }) as Blueprint;

/** `true` when `doc.id` is the hash of its content — i.e. the document is a saved revision, not a draft. */
export const verifyBlueprintId = async (doc: Blueprint): Promise<boolean> => (await blueprintId(doc)) === doc.id;
