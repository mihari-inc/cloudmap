// SPDX-License-Identifier: MIT

/**
 * `spec.providerID` of a node as kube-state-metrics reports it
 * (`kube_node_info{provider_id}`): the join between a node and the cloud
 * instance under it, and the only hint a metrics store gives about which cloud
 * a cluster runs on. The engine owns this parser because the `./otel` builders
 * cannot depend on the Kubernetes provider package; it mirrors the forms of
 * 05-TECH-DOC.md §7.4 (`aws:///<zone>/<id>`, `aws:////<id>`,
 * `gce://<project>/<zone>/<name>`, `azure:///subscriptions/…` lower-cased).
 * Parsing never throws: an unknown scheme yields `cloud: 'unknown'` with the
 * raw value as an aka; an empty or instance-less value yields `undefined`.
 */
import { addAkas } from '../model/ids.js';
import { compact } from './types.js';

/** Clouds a `providerID` can name; `unknown` for a scheme this build does not model. */
export type NodeProviderCloud = 'aws' | 'gcp' | 'azure' | 'unknown';

/** A parsed `provider_id`. */
export interface NodeProviderRef {
  readonly cloud: NodeProviderCloud;
  /** EC2 instance id, GCE instance name, lower-cased ARM id. */
  readonly instanceId?: string;
  readonly zone?: string;
  readonly region?: string;
  readonly project?: string;
  readonly subscription?: string;
  /** Aliases to merge into the node's `akas`, the raw value first. */
  readonly akas: readonly string[];
}

const AWS_ZONE = /^([a-z]{2}(?:-gov)?-[a-z]+-\d)[a-z]$/;
const GCP_ZONE = /^([a-z]+-[a-z]+\d)-[a-z]$/;
const AZURE_SUBSCRIPTION = /\/subscriptions\/([^/]+)/;
const AWS_SCHEME = 'aws://';
const GCE_SCHEME = 'gce://';
const AZURE_SCHEME = 'azure://';
const AZURE_ROOT = '/subscriptions/';

/** The region a zone belongs to (`eu-west-1a` → `eu-west-1`, `europe-west1-b` → `europe-west1`). */
export const regionOfZone = (zone: string): string | undefined => AWS_ZONE.exec(zone)?.[1] ?? GCP_ZONE.exec(zone)?.[1];

/** Segments after the scheme, the empty ones the `///` forms produce removed from the front. */
const tail = (value: string, scheme: string): readonly string[] => {
  const segments = value.slice(scheme.length).split('/');
  const start = segments.findIndex((segment) => segment !== '');
  return start < 0 ? [] : segments.slice(start);
};

const aws = (value: string): NodeProviderRef | undefined => {
  const segments = tail(value, AWS_SCHEME);
  const instanceId = segments.at(-1);
  if (instanceId === undefined || instanceId === '') return undefined;
  const zone = segments.length > 1 ? segments.at(-2) : undefined;
  return compact<NodeProviderRef>({
    cloud: 'aws',
    instanceId,
    zone,
    region: zone === undefined ? undefined : regionOfZone(zone),
    project: undefined,
    subscription: undefined,
    akas: addAkas([value], instanceId),
  });
};

const gcp = (value: string): NodeProviderRef | undefined => {
  const [project, zone, name] = tail(value, GCE_SCHEME);
  if (project === undefined || zone === undefined || name === undefined || name === '') return undefined;
  return compact<NodeProviderRef>({ cloud: 'gcp', instanceId: name, zone, region: regionOfZone(zone), project, subscription: undefined, akas: addAkas([value], name) });
};

const azure = (value: string): NodeProviderRef | undefined => {
  const path = value.slice(AZURE_SCHEME.length).toLowerCase();
  if (!path.startsWith(AZURE_ROOT)) return undefined;
  return compact<NodeProviderRef>({
    cloud: 'azure',
    instanceId: path,
    zone: undefined,
    region: undefined,
    project: undefined,
    subscription: AZURE_SUBSCRIPTION.exec(path)?.[1],
    akas: addAkas([value], path),
  });
};

/** Parses a node `provider_id`; `undefined` when empty or carrying no instance. */
export const parseNodeProviderId = (value: string): NodeProviderRef | undefined => {
  if (value === '') return undefined;
  if (value.startsWith(AWS_SCHEME)) return aws(value);
  if (value.startsWith(GCE_SCHEME)) return gcp(value);
  if (value.startsWith(AZURE_SCHEME)) return azure(value);
  return { cloud: 'unknown', akas: [value] };
};
