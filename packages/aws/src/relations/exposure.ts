// SPDX-License-Identifier: MIT

/**
 * The last exposure rule of 05-TECH-DOC.md §7.1.
 *
 * A handler can already tell that a resource is public from its own data — a
 * public IP, an `internet-facing` scheme, a CloudFront distribution. The rule it
 * cannot apply alone is the topological one: *an IGW route from its subnet's
 * route table*. That needs the route tables, their subnet associations and the
 * resources placed in those subnets, which only exist together once the scan is
 * assembled.
 *
 * The pass is pure: it returns new resource objects and never modifies the ones
 * it is given.
 */
import type { Relationship, Resource } from '@mihari/cloudmap';

/** Ids of the subnets whose route table has a route to an internet gateway. */
export const publicSubnetIds = (resources: readonly Resource[], relationships: readonly Relationship[]): ReadonlySet<string> => {
  const kindById = new Map(resources.map((resource) => [resource.id, resource.kind] as const));
  const routeTablesToInternet = new Set(
    relationships
      .filter((edge) => edge.type === 'routes_to' && kindById.get(edge.to) === 'internet_gateway')
      .map((edge) => edge.from),
  );
  return new Set(
    relationships
      .filter(
        (edge) =>
          edge.type === 'attached_to' && routeTablesToInternet.has(edge.from) && kindById.get(edge.to) === 'subnet',
      )
      .map((edge) => edge.to),
  );
};

/** Exposures a topological rule may raise; `none` and `public` are already settled. */
const UPGRADABLE: ReadonlySet<string> = new Set(['internal', 'unknown']);

/**
 * Raises `exposure` to `public` for the public subnets and everything placed in
 * one.
 *
 * @param resources - the assembled resources.
 * @param relationships - the assembled edges.
 * @returns a new resource list, same order, with the upgraded exposures.
 */
export const applyExposure = (resources: readonly Resource[], relationships: readonly Relationship[]): readonly Resource[] => {
  const publicSubnets = publicSubnetIds(resources, relationships);
  if (publicSubnets.size === 0) return resources;
  return resources.map((resource) => {
    const inPublicSubnet = resource.placement?.subnetId !== undefined && publicSubnets.has(resource.placement.subnetId);
    const isPublicSubnet = publicSubnets.has(resource.id);
    if (!(inPublicSubnet || isPublicSubnet) || !UPGRADABLE.has(resource.exposure)) return resource;
    return { ...resource, exposure: 'public' as const };
  });
};
