// SPDX-License-Identifier: MIT

/**
 * Evaluation of a filter AST against a {@link Resource}. Semantics mirror the
 * Live Tail query engine: `=`/`!=`/`:` compare case-insensitively, `=~` is a
 * case-insensitive regular expression bounded by `./regex-safety.js`, `> >= < <=`
 * compare numerically when both sides are numbers and lexicographically
 * otherwise; a missing field only satisfies `!=`; multi-valued fields (ips,
 * akas, ports, tags) match when any value matches.
 */
import type { Resource } from '../model/resource.js';
import { type FilterNode, type FilterOp, TAG_FIELD_PREFIX } from './grammar.js';
import { parseFilterOrThrow } from './parse.js';
import { compileFilterRegex } from './regex-safety.js';

/** A documented filter field: canonical key, accepted aliases and what it reads. */
export interface FilterFieldDef {
  readonly key: string;
  readonly aliases: readonly string[];
  readonly description: string;
}

/** Host hooks: `resolveField` runs first and may answer for fields the resource does not carry. */
export interface FilterContext {
  readonly resolveField?: (field: string, resource: Resource) => readonly string[] | undefined;
}

export type FilterPredicate = (resource: Resource) => boolean;

type Reader = (resource: Resource) => readonly string[] | undefined;

const one = (value: string | number | null | undefined): readonly string[] | undefined =>
  value === undefined || value === null ? undefined : [String(value)];
const many = (values: readonly (string | number)[] | undefined): readonly string[] | undefined => values?.map(String);
const tagEntries = (resource: Resource): readonly string[] => Object.entries(resource.tags).map(([k, v]) => `${k}=${v}`);

const READERS: Readonly<Record<string, Reader>> = Object.freeze({
  id: (r) => [r.id],
  urn: (r) => [r.urn],
  native_id: (r) => [r.nativeId],
  aka: (r) => r.akas,
  provider: (r) => [r.provider],
  type: (r) => [r.type, r.service, r.kind],
  kind: (r) => [r.kind],
  category: (r) => [r.category],
  service: (r) => [r.service],
  name: (r) => [r.name],
  account: (r) => [r.scope.account],
  region: (r) => one(r.scope.region),
  zone: (r) => one(r.placement?.zone ?? r.scope.zone),
  parent: (r) => one(r.parentId),
  state: (r) => [r.state],
  exposure: (r) => [r.exposure],
  ip: (r) => (r.network ? [...r.network.privateIps, ...r.network.publicIps] : undefined),
  private_ip: (r) => r.network?.privateIps,
  public_ip: (r) => r.network?.publicIps,
  dns: (r) => r.network?.dnsNames,
  port: (r) => many(r.network?.ports),
  vpc: (r) => one(r.placement?.networkId),
  subnet: (r) => one(r.placement?.subnetId),
  cpu: (r) => one(r.size?.cpu),
  memory: (r) => one(r.size?.memoryMb),
  storage: (r) => one(r.size?.storageGb),
  cost: (r) => one(r.cost?.monthlyEstimate),
  created: (r) => one(r.createdAt),
  source: (r) => [r.provenance.source],
  tags: tagEntries,
});

/** Every documented field with its aliases; unknown fields fall back to a tag lookup. */
export const FILTER_FIELDS: readonly FilterFieldDef[] = Object.freeze([
  { key: 'id', aliases: ['id'], description: 'Engine id (26 characters)' },
  { key: 'urn', aliases: ['urn'], description: 'cm:<provider>:<account>:<region>:<type>:<local>' },
  { key: 'native_id', aliases: ['native_id', 'nativeid', 'arn'], description: 'ARN, ARM id, GCP resource name, Kubernetes uid or tf:<address>' },
  { key: 'aka', aliases: ['aka', 'akas', 'alias'], description: 'Any alias: instance id, ENI id, IPs, DNS names, providerID …' },
  { key: 'provider', aliases: ['provider'], description: 'aws | azure | gcp | kubernetes | terraform' },
  { key: 'type', aliases: ['type'], description: 'Provider-native type, service short name or kind (`type=ec2`, `type=AWS::EC2::Instance`, `type=instance`)' },
  { key: 'kind', aliases: ['kind'], description: 'Normalised kind (instance, database, subnet …)' },
  { key: 'category', aliases: ['category'], description: 'Normalised category (compute, networking …)' },
  { key: 'service', aliases: ['service'], description: 'Provider service short name (ec2, rds, apps …)' },
  { key: 'name', aliases: ['name'], description: 'Display name' },
  { key: 'account', aliases: ['account'], description: 'Account, subscription, project or cluster uid' },
  { key: 'region', aliases: ['region'], description: 'Region' },
  { key: 'zone', aliases: ['zone', 'az'], description: 'Availability zone (placement first, then scope)' },
  { key: 'parent', aliases: ['parent', 'parentid', 'parent_id'], description: 'Id of the containing resource' },
  { key: 'state', aliases: ['state'], description: 'Normalised lifecycle state' },
  { key: 'exposure', aliases: ['exposure'], description: 'public | internal | none | unknown' },
  { key: 'ip', aliases: ['ip', 'ips'], description: 'Any private or public IP' },
  { key: 'private_ip', aliases: ['private_ip', 'privateip', 'private_ips'], description: 'Private IPs' },
  { key: 'public_ip', aliases: ['public_ip', 'publicip', 'public_ips'], description: 'Public IPs' },
  { key: 'dns', aliases: ['dns', 'dnsname', 'dns_name', 'hostname'], description: 'DNS names' },
  { key: 'port', aliases: ['port', 'ports'], description: 'Listening ports (numeric comparisons allowed)' },
  { key: 'vpc', aliases: ['vpc', 'network', 'vnet'], description: 'Id of the network the resource is placed in' },
  { key: 'subnet', aliases: ['subnet'], description: 'Id of the subnet the resource is placed in' },
  { key: 'cpu', aliases: ['cpu', 'vcpu'], description: 'vCPUs (numeric)' },
  { key: 'memory', aliases: ['memory', 'mem', 'memory_mb'], description: 'Memory in MB (numeric)' },
  { key: 'storage', aliases: ['storage', 'disk', 'storage_gb'], description: 'Storage in GB (numeric)' },
  { key: 'cost', aliases: ['cost', 'monthly', 'price'], description: 'Monthly estimate (numeric)' },
  { key: 'created', aliases: ['created', 'createdat', 'created_at'], description: 'Creation timestamp (ISO-8601, lexicographic comparison)' },
  { key: 'source', aliases: ['source'], description: 'Provenance source (aws-sdk, k8s-api, terraform-state …)' },
  { key: 'tags', aliases: ['tags', 'tag'], description: 'Every tag as `key=value`; use `tag:<key>` to address one tag' },
]);

const ALIAS_INDEX: ReadonlyMap<string, string> = new Map(FILTER_FIELDS.flatMap((f) => f.aliases.map((alias) => [alias, f.key] as const)));

const isTagField = (field: string): boolean => field.toLowerCase().startsWith(TAG_FIELD_PREFIX);

/** Canonical key of a field: alias resolution for documented fields, verbatim otherwise. */
export const canonicalFilterField = (field: string): string =>
  isTagField(field) ? field : (ALIAS_INDEX.get(field.toLowerCase()) ?? field);

/** Exact key first; otherwise every key equal ignoring case. */
const lookupTag = (tags: Readonly<Record<string, string>>, key: string): readonly string[] | undefined => {
  if (Object.prototype.hasOwnProperty.call(tags, key)) return [tags[key] as string];
  const lower = key.toLowerCase();
  const values = Object.entries(tags)
    .filter(([k]) => k.toLowerCase() === lower)
    .map(([, v]) => v);
  return values.length > 0 ? values : undefined;
};

/**
 * Values of `field` on `resource`: the host hook first, then the documented
 * fields, then a tag lookup (`tag:<key>` or an unknown field name).
 */
export const resolveFilterField = (resource: Resource, field: string, ctx?: FilterContext): readonly string[] | undefined => {
  const fromHost = ctx?.resolveField?.(field, resource);
  if (fromHost !== undefined) return fromHost;
  if (isTagField(field)) return lookupTag(resource.tags, field.slice(TAG_FIELD_PREFIX.length));
  const reader = READERS[canonicalFilterField(field)];
  return reader === undefined ? lookupTag(resource.tags, field) : reader(resource);
};

const asNumber = (text: string): number | undefined => {
  const n = Number(text);
  return text.trim() !== '' && Number.isFinite(n) ? n : undefined;
};

const compare = (left: string, right: string, op: FilterOp): boolean => {
  const l = asNumber(left);
  const r = asNumber(right);
  const [a, b]: [number | string, number | string] = l !== undefined && r !== undefined ? [l, r] : [left, right];
  switch (op) {
    case '>':
      return a > b;
    case '>=':
      return a >= b;
    case '<':
      return a < b;
    default:
      return a <= b;
  }
};

const applyOp = (values: readonly string[] | undefined, op: FilterOp, value: string, regex: RegExp | undefined): boolean => {
  if (values === undefined) return op === '!=';
  const lower = value.toLowerCase();
  switch (op) {
    case '=':
      return values.some((v) => v.toLowerCase() === lower);
    case '!=':
      return !values.some((v) => v.toLowerCase() === lower);
    case ':':
      return values.some((v) => v.toLowerCase().includes(lower));
    case '=~':
      return regex !== undefined && values.some((v) => regex.test(v));
    default:
      return values.some((v) => compare(v, value, op));
  }
};

const haystack = (resource: Resource): string =>
  [
    resource.id,
    resource.urn,
    resource.nativeId,
    ...resource.akas,
    resource.provider,
    resource.type,
    resource.kind,
    resource.category,
    resource.service,
    resource.name,
    resource.scope.account,
    resource.scope.region ?? '',
    resource.placement?.zone ?? resource.scope.zone ?? '',
    resource.state,
    resource.exposure,
    ...(resource.network?.privateIps ?? []),
    ...(resource.network?.publicIps ?? []),
    ...(resource.network?.dnsNames ?? []),
    ...tagEntries(resource),
  ]
    .join(' ')
    .toLowerCase();

const compileNode = (node: FilterNode, ctx: FilterContext | undefined): FilterPredicate => {
  switch (node.type) {
    case 'all':
      return () => true;
    case 'text': {
      const needle = node.value.toLowerCase();
      return (resource) => haystack(resource).includes(needle);
    }
    case 'term': {
      const regex = node.op === '=~' ? compileFilterRegex(node.value) : undefined;
      return (resource) => applyOp(resolveFilterField(resource, node.field, ctx), node.op, node.value, regex);
    }
    case 'not': {
      const inner = compileNode(node.operand, ctx);
      return (resource) => !inner(resource);
    }
    case 'and': {
      const parts = node.operands.map((operand) => compileNode(operand, ctx));
      return (resource) => parts.every((part) => part(resource));
    }
    case 'or': {
      const parts = node.operands.map((operand) => compileNode(operand, ctx));
      return (resource) => parts.some((part) => part(resource));
    }
  }
};

/**
 * Compile a filter (text or AST) into a reusable predicate; text is parsed with
 * {@link parseFilterOrThrow}.
 *
 * An `=~` value is bounded by {@link compileFilterRegex} (length cap and a
 * nested-quantifier check) so an untrusted pattern cannot backtrack
 * catastrophically in the thread running the predicate; a pattern that fails
 * those bounds — like one that does not compile — never matches.
 */
export const compileFilter = (filter: string | FilterNode, ctx?: FilterContext): FilterPredicate =>
  compileNode(typeof filter === 'string' ? parseFilterOrThrow(filter) : filter, ctx);

/** Evaluate an AST against one resource. */
export const evalFilter = (ast: FilterNode, resource: Resource, ctx?: FilterContext): boolean => compileNode(ast, ctx)(resource);

/** Match one resource against a filter given as text or AST (throws `E_FILTER_SYNTAX` on bad text). */
export const matchFilter = (filter: string | FilterNode, resource: Resource, ctx?: FilterContext): boolean =>
  compileFilter(filter, ctx)(resource);
