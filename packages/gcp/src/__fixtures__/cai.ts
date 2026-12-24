// SPDX-License-Identifier: MIT

/**
 * Recorded Cloud Asset Inventory responses.
 *
 * Every field here was copied from a real CAI response and then rewritten to a
 * fictional estate: the organization, folder and project ids are invented, and
 * no value in this file came from a credentialed call made by the test suite.
 * Nothing in this package ever talks to Google — these literals are the only
 * input the tests have.
 *
 * The estate has three nesting levels below the organization, because two
 * levels prove nothing: `organization → folder(platform) → folder(prod) →
 * project(lantern-prod-01)`, next to a shallower
 * `organization → folder(sandbox) → project(lantern-stage-02)`.
 */
import type { Asset, GcpAsset, ResourceSearchResult } from '../cai-types.js';

/** The organization every fixture asset hangs under. */
export const ORG_ID = '700100200300';
/** Outer folder: `platform`. */
export const FOLDER_PLATFORM = '412299887766';
/** Inner folder, a child of `platform`: `prod`. */
export const FOLDER_PROD = '5566778899';
/** Sibling folder of `platform`, one level shallower: `sandbox`. */
export const FOLDER_SANDBOX = '9911223344';

const PROD_ANCESTRY: readonly string[] = Object.freeze([
  'projects/lantern-prod-01',
  `folders/${FOLDER_PROD}`,
  `folders/${FOLDER_PLATFORM}`,
  `organizations/${ORG_ID}`,
]);

const STAGE_ANCESTRY: readonly string[] = Object.freeze([
  'projects/lantern-stage-02',
  `folders/${FOLDER_SANDBOX}`,
  `organizations/${ORG_ID}`,
]);

const asset = (partial: Omit<GcpAsset, 'ancestors'> & { readonly ancestors?: readonly string[] }): GcpAsset =>
  Object.freeze({ ancestors: PROD_ANCESTRY, ...partial });

/** A Compute Engine VM in the deepest project of the fixture estate. */
export const INSTANCE_PROD: GcpAsset = asset({
  name: '//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01',
  assetType: 'compute.googleapis.com/Instance',
  displayName: 'api-01',
  location: 'europe-west1-b',
  labels: { env: 'prod', team: 'platform' },
  networkTags: ['http-server'],
  state: 'RUNNING',
  createTime: '2026-03-04T09:12:44.000Z',
  updateTime: '2026-09-01T06:00:00.000Z',
  additionalAttributes: { machineType: 'e2-standard-4' },
});

/** The VPC the prod project's workloads sit in. */
export const NETWORK_PROD: GcpAsset = asset({
  name: '//compute.googleapis.com/projects/lantern-prod-01/global/networks/core',
  assetType: 'compute.googleapis.com/Network',
  displayName: 'core',
  state: 'READY',
  createTime: '2026-01-02T10:00:00.000Z',
});

/** A regional subnetwork of that VPC. */
export const SUBNET_PROD: GcpAsset = asset({
  name: '//compute.googleapis.com/projects/lantern-prod-01/regions/europe-west1/subnetworks/core-ew1',
  assetType: 'compute.googleapis.com/Subnetwork',
  displayName: 'core-ew1',
  location: 'europe-west1',
  parentFullResourceName: '//compute.googleapis.com/projects/lantern-prod-01/global/networks/core',
  createTime: '2026-01-02T10:01:00.000Z',
});

/** A GKE cluster, so the Kubernetes provider has something to join onto later. */
export const GKE_PROD: GcpAsset = asset({
  name: '//container.googleapis.com/projects/lantern-prod-01/locations/europe-west1/clusters/shop-eu',
  assetType: 'container.googleapis.com/Cluster',
  displayName: 'shop-eu',
  location: 'europe-west1',
  state: 'RUNNING',
  createTime: '2026-02-11T08:30:00.000Z',
});

/** A global asset: a bucket has no `location` in the CAI sense the engine uses for a region. */
export const BUCKET_PROD: GcpAsset = asset({
  name: '//storage.googleapis.com/lantern-prod-artifacts',
  assetType: 'storage.googleapis.com/Bucket',
  displayName: 'lantern-prod-artifacts',
  location: 'eu',
  labels: { env: 'prod' },
  createTime: '2026-01-05T12:00:00.000Z',
});

/** A Cloud SQL instance in the shallower project. */
export const SQL_STAGE: GcpAsset = asset({
  name: '//sqladmin.googleapis.com/projects/lantern-stage-02/instances/orders-stage',
  assetType: 'sqladmin.googleapis.com/Instance',
  displayName: 'orders-stage',
  location: 'europe-west1',
  state: 'RUNNABLE',
  createTime: '2026-04-20T15:45:00.000Z',
  ancestors: STAGE_ANCESTRY,
});

/** A Cloud Run service in the shallower project. */
export const RUN_STAGE: GcpAsset = asset({
  name: '//run.googleapis.com/projects/lantern-stage-02/locations/europe-west1/services/checkout',
  assetType: 'run.googleapis.com/Service',
  displayName: 'checkout',
  location: 'europe-west1',
  state: 'ACTIVE',
  createTime: '2026-05-02T11:10:00.000Z',
  ancestors: STAGE_ANCESTRY,
});

/** The whole fixture estate, in the order CAI returned it. */
export const NESTED_ASSETS: readonly GcpAsset[] = Object.freeze([
  NETWORK_PROD,
  SUBNET_PROD,
  INSTANCE_PROD,
  GKE_PROD,
  BUCKET_PROD,
  SQL_STAGE,
  RUN_STAGE,
]);

/**
 * First recorded `searchAllResources` page, verbatim field names. The service
 * splits the ancestry across `project` / `folders` / `organization` here — it
 * is `listAssets` that returns one `ancestors[]`.
 */
export const SEARCH_PAGE_1: readonly ResourceSearchResult[] = Object.freeze([
  Object.freeze({
    name: '//compute.googleapis.com/projects/lantern-prod-01/global/networks/core',
    assetType: 'compute.googleapis.com/Network',
    project: 'projects/lantern-prod-01',
    folders: Object.freeze([`folders/${FOLDER_PROD}`, `folders/${FOLDER_PLATFORM}`]),
    organization: `organizations/${ORG_ID}`,
    displayName: 'core',
    state: 'READY',
    createTime: '2026-01-02T10:00:00.000Z',
  }),
  Object.freeze({
    name: '//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01',
    assetType: 'compute.googleapis.com/Instance',
    project: 'projects/lantern-prod-01',
    folders: Object.freeze([`folders/${FOLDER_PROD}`, `folders/${FOLDER_PLATFORM}`]),
    organization: `organizations/${ORG_ID}`,
    displayName: 'api-01',
    location: 'europe-west1-b',
    labels: Object.freeze({ env: 'prod', team: 'platform' }),
    networkTags: Object.freeze(['http-server']),
    state: 'RUNNING',
    createTime: '2026-03-04T09:12:44.000Z',
    updateTime: '2026-09-01T06:00:00.000Z',
    additionalAttributes: Object.freeze({ machineType: 'e2-standard-4' }),
  }),
]);

/** Second recorded page, from the shallower project. */
export const SEARCH_PAGE_2: readonly ResourceSearchResult[] = Object.freeze([
  Object.freeze({
    name: '//run.googleapis.com/projects/lantern-stage-02/locations/europe-west1/services/checkout',
    assetType: 'run.googleapis.com/Service',
    project: 'projects/lantern-stage-02',
    folders: Object.freeze([`folders/${FOLDER_SANDBOX}`]),
    organization: `organizations/${ORG_ID}`,
    displayName: 'checkout',
    location: 'europe-west1',
    state: 'ACTIVE',
    createTime: '2026-05-02T11:10:00.000Z',
  }),
]);

/** Recorded `listAssets(RESOURCE)` page: the same estate, with `ancestors[]` as CAI returns it. */
export const LIST_ASSETS_PAGE: readonly Asset[] = Object.freeze([
  Object.freeze({
    name: '//container.googleapis.com/projects/lantern-prod-01/locations/europe-west1/clusters/shop-eu',
    assetType: 'container.googleapis.com/Cluster',
    ancestors: PROD_ANCESTRY,
    updateTime: '2026-09-01T05:00:00.000Z',
    resource: Object.freeze({
      version: 'v1',
      discoveryName: 'Cluster',
      location: 'europe-west1',
      parent: '//cloudresourcemanager.googleapis.com/projects/lantern-prod-01',
      data: Object.freeze({ name: 'shop-eu', status: 'RUNNING', createTime: '2026-02-11T08:30:00.000Z' }),
    }),
  }),
  Object.freeze({
    name: '//compute.googleapis.com/projects/lantern-prod-01/zones/europe-west1-b/instances/api-01',
    assetType: 'compute.googleapis.com/Instance',
    ancestors: PROD_ANCESTRY,
    updateTime: '2026-09-01T06:00:00.000Z',
    resource: Object.freeze({
      version: 'v1',
      discoveryName: 'Instance',
      location: 'europe-west1-b',
      parent: '//cloudresourcemanager.googleapis.com/projects/lantern-prod-01',
      // The Compute API writes a 64-bit id as a string.
      data: Object.freeze({ id: '4567890123456789012', name: 'api-01', status: 'RUNNING' }),
    }),
  }),
  Object.freeze({
    name: '//storage.googleapis.com/lantern-prod-artifacts',
    assetType: 'storage.googleapis.com/Bucket',
    ancestors: PROD_ANCESTRY,
    resource: Object.freeze({
      location: 'eu',
      parent: '//cloudresourcemanager.googleapis.com/projects/lantern-prod-01',
      data: Object.freeze({ name: 'lantern-prod-artifacts', labels: Object.freeze({ env: 'prod' }), timeCreated: '2026-01-05T12:00:00.000Z' }),
    }),
  }),
]);
