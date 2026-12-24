// SPDX-License-Identifier: MIT

/**
 * ECR repositories.
 *
 * Nothing here lists or pulls an image: `ecr:ListImages`, `ecr:BatchGetImage`
 * and `ecr:GetDownloadUrlForLayer` are absent from the catalogue, so the policy
 * cannot grant them. A repository is a node because a task definition and a
 * Lambda image reference it by URI — the URI is kept as an aka so those
 * references resolve to this node in the alias pass.
 *
 * Tags come from the `tag:GetResources` index pass rather than from
 * `ecr:ListTagsForResource`: the index already listed the repository ARNs for
 * the region, so the extra action would buy nothing.
 */
import { buildNode } from '../normalize/node.js';
import { readString } from '../read.js';
import type { Json } from '../read.js';
import { indexedTags, listItems, okRow } from './runtime.js';
import type { ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName } from './tags.js';

const REPOSITORY = 'AWS::ECR::Repository';

const repositoryPiece = async (ctx: ScanContext, item: Json) => {
  const arn = readString(item, 'repositoryArn');
  const name = readString(item, 'repositoryName');
  if (arn === undefined || name === undefined) return undefined;
  const uri = readString(item, 'repositoryUri');
  const tags = indexedTags(ctx, arn);
  return buildNode(ctx.node, {
    type: REPOSITORY,
    nativeId: arn,
    name: displayName(tags, name),
    akas: [name, ...(uri === undefined ? [] : [uri])],
    region: ctx.region,
    // The API has no lifecycle member: a repository that is listed exists.
    state: 'available',
    tags,
    exposure: 'internal',
    createdAt: readString(item, 'createdAt'),
    raw: item,
  });
};

/** ECR repositories, once per region. */
export const ecrHandler: ServiceHandler = Object.freeze({
  service: 'ecr' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const listed = await listItems(ctx, 'ecr', 'ecr:DescribeRepositories', {}, 'repositories');
    const resources = (await Promise.all(listed.value.map((item) => repositoryPiece(ctx, item)))).filter(
      (resource): resource is NonNullable<typeof resource> => resource !== undefined,
    );
    return {
      resources,
      relationships: [],
      coverage: [...listed.coverage, okRow(ctx, 'ecr', resources.length)],
    };
  },
});
