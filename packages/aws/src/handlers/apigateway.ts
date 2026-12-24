// SPDX-License-Identifier: Apache-2.0
// Edge rules derived from Workload Discovery on AWS (Apache-2.0), changed by Mihari; see NOTICE.

/**
 * API Gateway: REST APIs (v1), HTTP and WebSocket APIs (v2) and custom domain
 * names.
 *
 * Every call maps to the single `apigateway:GET` action, which the shipped
 * policy scopes to `/apis*`, `/restapis*`, `/domainnames*` and `/tags/*`. That
 * scoping is the point: on `Resource: "*"` the same action would also authorise
 * `GET /apikeys?includeValues=true` and `GET /clientcertificates`, which return
 * plaintext key material.
 *
 * The `API GW → Lambda` rule of §7.1 reads an integration URI of the form
 * `arn:aws:apigateway:…:lambda:path/…/functions/<function arn>/invocations`; the
 * embedded ARN is extracted and resolved against the scan's index.
 */
import { buildNode } from '../normalize/node.js';
import { readString, readWrapped } from '../read.js';
import type { Json } from '../read.js';
import { apiArn, domainNameArn, restApiArn } from './refs.js';
import { listItems, okRow } from './runtime.js';
import type { PendingEdge, ScanContext, ServiceBatch, ServiceHandler } from './runtime.js';
import { displayName, tagsOf } from './tags.js';

const REST_API = 'AWS::ApiGateway::RestApi';
const HTTP_API = 'AWS::ApiGatewayV2::Api';
const DOMAIN_NAME = 'AWS::ApiGateway::DomainName';

/** `arn:…:lambda:path/2015-03-31/functions/<arn>/invocations` → `<arn>`. */
export const lambdaArnOfIntegration = (uri: string | undefined): string | undefined =>
  uri === undefined ? undefined : /\/functions\/(arn:[^/]+)\/invocations/.exec(uri)?.[1];

const restApiPiece = async (ctx: ScanContext, item: Json) => {
  const id = readString(item, 'id');
  if (id === undefined) return { coverage: [] };
  const name = readString(item, 'name') ?? id;
  const tags = tagsOf(item);
  const endpoint = `${id}.execute-api.${ctx.region}.amazonaws.com`;
  const resource = await buildNode(ctx.node, {
    type: REST_API,
    nativeId: restApiArn(ctx, id),
    name: displayName(tags, name),
    akas: [id, name, endpoint],
    region: ctx.region,
    state: 'available',
    tags,
    network: { dnsNames: [endpoint] },
    exposure: 'public',
    createdAt: readString(item, 'createdDate'),
    raw: item,
  });
  const resources = await listItems(ctx, 'apigateway', 'apigateway:GetResources', { restApiId: id, embed: ['integration'] }, 'items');
  const pending: readonly PendingEdge[] = resources.value.flatMap((entry) => {
    return Object.values(readWrapped(entry, 'resourceMethods')).flatMap((method) => {
      const target = lambdaArnOfIntegration(readString(method, 'methodIntegration.uri'));
      return target === undefined ? [] : [{ type: 'routes_to' as const, from: resource.id, toAka: target }];
    });
  });
  return { resource, pending, coverage: resources.coverage };
};

const httpApiPiece = async (ctx: ScanContext, item: Json) => {
  const id = readString(item, 'ApiId');
  if (id === undefined) return { coverage: [] };
  const name = readString(item, 'Name') ?? id;
  const tags = tagsOf({ tags: item['Tags'] });
  const endpoint = readString(item, 'ApiEndpoint');
  const resource = await buildNode(ctx.node, {
    type: HTTP_API,
    nativeId: apiArn(ctx, id),
    name: displayName(tags, name),
    akas: [id, name, ...(endpoint === undefined ? [] : [endpoint])],
    region: ctx.region,
    state: 'available',
    tags,
    network: { dnsNames: endpoint === undefined ? [] : [endpoint] },
    exposure: 'public',
    createdAt: readString(item, 'CreatedDate'),
    raw: item,
  });
  const integrations = await listItems(ctx, 'apigateway', 'apigateway:GetIntegrations', { ApiId: id }, 'Items');
  const pending: readonly PendingEdge[] = integrations.value.flatMap((integration) => {
    const uri = readString(integration, 'IntegrationUri');
    const target = lambdaArnOfIntegration(uri) ?? (uri?.startsWith('arn:') === true ? uri : undefined);
    return target === undefined ? [] : [{ type: 'routes_to' as const, from: resource.id, toAka: target }];
  });
  return { resource, pending, coverage: integrations.coverage };
};

const domainPiece = async (ctx: ScanContext, item: Json) => {
  const name = readString(item, 'domainName');
  if (name === undefined) return { coverage: [] };
  const distribution = readString(item, 'distributionDomainName');
  const regional = readString(item, 'regionalDomainName');
  const dnsNames = [name, ...(distribution === undefined ? [] : [distribution]), ...(regional === undefined ? [] : [regional])];
  const tags = tagsOf(item);
  const resource = await buildNode(ctx.node, {
    type: DOMAIN_NAME,
    nativeId: domainNameArn(ctx, name),
    name: displayName(tags, name),
    akas: dnsNames,
    region: ctx.region,
    stateRaw: readString(item, 'domainNameStatus'),
    tags,
    network: { dnsNames },
    exposure: 'public',
    raw: item,
  });
  return { resource, coverage: [] };
};

/** REST APIs, HTTP/WebSocket APIs and custom domains, once per region. */
export const apiGatewayHandler: ServiceHandler = Object.freeze({
  service: 'apigateway' as const,
  scope: 'regional' as const,
  run: async (ctx: ScanContext): Promise<ServiceBatch> => {
    const [rest, http, domains] = await Promise.all([
      listItems(ctx, 'apigateway', 'apigateway:GetRestApis', {}, 'items'),
      listItems(ctx, 'apigateway', 'apigateway:GetApis', {}, 'Items'),
      listItems(ctx, 'apigateway', 'apigateway:GetDomainNames', {}, 'items'),
    ]);
    const pieces = await Promise.all([
      ...rest.value.map((item) => restApiPiece(ctx, item)),
      ...http.value.map((item) => httpApiPiece(ctx, item)),
      ...domains.value.map((item) => domainPiece(ctx, item)),
    ]);
    const resources = pieces.flatMap((piece) => (piece.resource === undefined ? [] : [piece.resource]));
    return {
      resources,
      relationships: [],
      pending: pieces.flatMap((piece) => ('pending' in piece ? (piece.pending ?? []) : [])),
      coverage: [
        ...rest.coverage,
        ...http.coverage,
        ...domains.coverage,
        ...pieces.flatMap((piece) => piece.coverage),
        okRow(ctx, 'apigateway', resources.length),
      ],
    };
  },
});
