// SPDX-License-Identifier: MIT

/**
 * The Resource Groups Tagging index pass, and the honesty rule it enforces.
 *
 * `tag:GetResources` returns every tagged ARN of a region, including the
 * services this provider has no handler for. Those ARNs are emitted as nodes of
 * kind `unknown`: a resource nothing described is drawn as a box with the name
 * its ARN carries, and the services it belongs to are reported as `unsupported`
 * coverage rows. Silently dropping them would make a partial map look complete,
 * which is the one failure mode the coverage contract exists to prevent.
 *
 * The pass is also the preflight counter: its row count is what a `maxResources`
 * ceiling is compared against before any expensive listing runs.
 */
import type { Coverage, Resource } from '@mihari/cloudmap';

import { cfnTypeFromArn, parseArn } from '../arn.js';
import { buildNode } from '../normalize/node.js';
import { resolveAwsType } from '../normalize/registry.js';
import { readString } from '../read.js';
import { coverageRow } from '../runtime/coverage.js';
import { listItems, okRow } from './runtime.js';
import type { ScanContext } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

/** One tagged ARN as the tagging API reports it. */
export interface TaggedResource {
  readonly arn: string;
  readonly tags: Readonly<Record<string, string>>;
  readonly region: string;
}

/** Result of the index pass. */
export interface TagIndex {
  readonly tagged: readonly TaggedResource[];
  readonly coverage: readonly Coverage[];
}

/**
 * Lists every tagged ARN of the context's region.
 *
 * @param ctx - the scan context.
 * @returns the tagged ARNs and the coverage rows the listing produced.
 */
export const scanTagIndex = async (ctx: ScanContext): Promise<TagIndex> => {
  const listed = await listItems(ctx, 'tag', 'tag:GetResources', {}, 'ResourceTagMappingList');
  const tagged = listed.value.flatMap((item) => {
    const arn = readString(item, 'ResourceARN');
    return arn === undefined ? [] : [{ arn, tags: tagsOf(item), region: ctx.region }];
  });
  return { tagged, coverage: [...listed.coverage, okRow(ctx, 'tag', tagged.length)] };
};

/** The last segment of an ARN's resource field, which is the closest thing to a name. */
const nameOf = (arn: string): string => {
  const parts = parseArn(arn);
  if (parts === undefined) return arn;
  return parts.resourceId.split('/').at(-1) ?? parts.resourceId;
};

/** Type used when the ARN carries no resource type at all. */
const FALLBACK_TYPE = 'AWS::Unknown::Resource';

/**
 * Nodes for the tagged ARNs no handler produced.
 *
 * `kind` is forced to `unknown` rather than taken from the registry: nothing
 * described these resources, so claiming a kind would promise fields the node
 * does not have. `category` still comes from the registry, so the glyph and the
 * grouping stay useful.
 *
 * @param ctx - the scan context.
 * @param tagged - the tagged ARNs of the whole scan.
 * @param known - `nativeId`s already produced by the service handlers.
 * @returns the extra nodes and the `unsupported` coverage rows they imply.
 */
export const unknownTaggedNodes = async (
  ctx: ScanContext,
  tagged: readonly TaggedResource[],
  known: ReadonlySet<string>,
): Promise<{ readonly resources: readonly Resource[]; readonly coverage: readonly Coverage[] }> => {
  const missing = tagged.filter((item) => !known.has(item.arn));
  const resources = await Promise.all(
    missing.map(async (item) => {
      const type = cfnTypeFromArn(item.arn) ?? FALLBACK_TYPE;
      const resolved = resolveAwsType(type);
      return buildNode(ctx.node, {
        type,
        nativeId: item.arn,
        name: displayName(item.tags, nameOf(item.arn)),
        akas: [nameOf(item.arn)],
        region: resolved.global === true ? undefined : item.region,
        state: 'unknown',
        tags: item.tags,
        raw: {},
      });
    }),
  );
  const services = Array.from(new Set(missing.map((item) => parseArn(item.arn)?.service ?? 'unknown'))).sort();
  const coverage = services.map((service) =>
    coverageRow({
      service,
      status: 'unsupported',
      rows: missing.filter((item) => (parseArn(item.arn)?.service ?? 'unknown') === service).length,
      error: `${service}: no handler; the tagged resources are on the map as kind "unknown"`,
    }),
  );
  return { resources: resources.map((resource) => ({ ...resource, kind: 'unknown' })), coverage };
};
