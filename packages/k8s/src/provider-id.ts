// SPDX-License-Identifier: MIT

/**
 * `node.spec.providerID` — the join between a Kubernetes node and the cloud
 * instance it runs on, and therefore between a cluster and a cloud account.
 *
 * The three documented forms (05-TECH-DOC.md §7.4) are
 * `aws:///<zone>/<instance-id>` (and its zone-less `aws:////<instance-id>`
 * variant), `gce://<project>/<zone>/<name>` and the Azure ARM path
 * `azure:///subscriptions/…`. Azure ids are compared lower-cased, as Azure
 * Resource Graph returns them, so the parsed instance reference is lower-cased
 * here too. Parsing never throws: an unrecognised scheme yields
 * `cloud: 'unknown'` with the raw value kept as an aka, and an empty string
 * yields `undefined`.
 */
import { addAkas } from '@mihari/cloudmap';

import { compact } from './json.js';

/** Clouds a `providerID` can name; `unknown` for a scheme this build does not model. */
export type ProviderCloud = 'aws' | 'gcp' | 'azure' | 'unknown';

/** A parsed `spec.providerID`. */
export interface ProviderRef {
  readonly cloud: ProviderCloud;
  /** The `providerID` exactly as the API returned it. */
  readonly value: string;
  /** Cloud-native instance reference: EC2 instance id, GCE instance name, lower-cased ARM id. */
  readonly instanceId?: string;
  readonly zone?: string;
  readonly region?: string;
  /** GCP project id. */
  readonly project?: string;
  /** Azure subscription id. */
  readonly subscription?: string;
  /** Cross-system aliases to merge into the node's `akas`, most specific first. */
  readonly akas: readonly string[];
}

const AWS_ZONE = /^([a-z]{2}(?:-gov)?-[a-z]+-\d)[a-z]$/;
const GCP_ZONE = /^([a-z]+-[a-z]+\d)-[a-z]$/;

/** The region a zone belongs to (`eu-west-1a` → `eu-west-1`, `europe-west1-b` → `europe-west1`), or `undefined`. */
export const regionOfZone = (zone: string): string | undefined =>
  AWS_ZONE.exec(zone)?.[1] ?? GCP_ZONE.exec(zone)?.[1];

const AZURE_SUBSCRIPTION = /\/subscriptions\/([^/]+)/;

/** Segments after the scheme, with the empty ones the `///` forms produce removed from the front. */
const tail = (value: string, scheme: string): readonly string[] => {
  const segments = value.slice(scheme.length).split('/');
  const start = segments.findIndex((segment) => segment !== '');
  return start < 0 ? [] : segments.slice(start);
};

const aws = (value: string): ProviderRef | undefined => {
  const segments = tail(value, 'aws://');
  const instanceId = segments.at(-1);
  if (instanceId === undefined || instanceId === '') return undefined;
  const zone = segments.length > 1 ? segments.at(-2) : undefined;
  const region = zone === undefined ? undefined : regionOfZone(zone);
  return compact<ProviderRef>({ cloud: 'aws', value, instanceId, zone, region, akas: addAkas([value], instanceId) });
};

const gcp = (value: string): ProviderRef | undefined => {
  const [project, zone, name] = tail(value, 'gce://');
  if (project === undefined || zone === undefined || name === undefined || name === '') return undefined;
  return compact<ProviderRef>({
    cloud: 'gcp',
    value,
    instanceId: name,
    zone,
    region: regionOfZone(zone),
    project,
    akas: addAkas([value], name),
  });
};

const azure = (value: string): ProviderRef | undefined => {
  const path = value.slice('azure://'.length).toLowerCase();
  if (!path.startsWith('/subscriptions/')) return undefined;
  const subscription = AZURE_SUBSCRIPTION.exec(path)?.[1];
  return compact<ProviderRef>({ cloud: 'azure', value, instanceId: path, subscription, akas: addAkas([value], path) });
};

/**
 * Parses a `spec.providerID`.
 *
 * @param value - the raw `spec.providerID` of a node.
 * @returns the parsed reference, or `undefined` when `value` is empty or carries no instance.
 */
export const parseProviderId = (value: string): ProviderRef | undefined => {
  if (value === '') return undefined;
  if (value.startsWith('aws://')) return aws(value);
  if (value.startsWith('gce://')) return gcp(value);
  if (value.startsWith('azure://')) return azure(value);
  return { cloud: 'unknown', value, akas: [value] };
};
