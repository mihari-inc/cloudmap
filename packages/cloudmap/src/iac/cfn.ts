// SPDX-License-Identifier: MIT

/**
 * CloudFormation and SAM template reader.
 *
 * A template is not a state file: nothing is deployed, so no physical id, ARN
 * or address exists. What it does carry is the wiring — `Ref`, `Fn::GetAtt`,
 * `Fn::Sub` and `DependsOn` — and that is read as {@link DeclaredReference}s,
 * exactly the way the plan reader reads `configuration.*.expressions`. The
 * instances then go through the same {@link buildSnapshot}, so a CloudFormation
 * import is scrubbed by the same passes as a `terraform.tfstate` and returns
 * the same {@link TerraformImport} shape.
 *
 * CloudFormation YAML uses short-form intrinsics (`!Ref`, `!GetAtt`) that a
 * stock YAML parser rejects as unknown local tags, which is why the schema
 * below is inline rather than a second dependency.
 */
import { CORE_SCHEMA, defineMappingTag, defineScalarTag, defineSequenceTag, load } from 'js-yaml';
import type { Schema, TagDefinition } from 'js-yaml';

import { CloudmapError } from '../errors.js';
import { isRecord } from './attributes.js';
import { buildSnapshot } from './build.js';
import type { BuildInput, DeclaredReference, ImportOptions, TerraformImport, TfAttributes, TfInstance } from './types.js';
import { E_CFN_INVALID } from './types.js';

/** Intrinsics with a `!Short` spelling. `Ref` and `Condition` keep their bare long name; the rest gain `Fn::`. */
const SHORT_FORMS: readonly string[] = Object.freeze([
  'Ref', 'Condition', 'And', 'Base64', 'Cidr', 'Equals', 'FindInMap', 'GetAtt', 'GetAZs', 'If',
  'ImportValue', 'Join', 'Length', 'Not', 'Or', 'Select', 'Split', 'Sub', 'ToJsonString', 'Transform',
]);

const BARE_INTRINSICS: ReadonlySet<string> = new Set(['Ref', 'Condition']);

/** `GetAtt` → `Fn::GetAtt`, `Ref` → `Ref`: the long form the JSON spelling of a template uses. */
const longForm = (name: string): string => (BARE_INTRINSICS.has(name) ? name : `Fn::${name}`);

/** `!GetAtt A.B` is the one short form whose scalar means a list; every other one keeps its text. */
const scalarBody = (name: string, source: string): unknown => (name === 'GetAtt' ? source.split('.') : source);

const tagsOf = (name: string): readonly TagDefinition[] => {
  const tagName = `!${name}`;
  const wrap = (body: unknown): Record<string, unknown> => ({ [longForm(name)]: body });
  return [
    defineScalarTag<Record<string, unknown>>(tagName, { resolve: (source) => wrap(scalarBody(name, source)), identify: () => false }),
    defineSequenceTag<unknown[], Record<string, unknown>>(tagName, {
      create: () => [],
      addItem: (carrier, item) => {
        carrier.push(item);
      },
      finalize: wrap,
      identify: () => false,
    }),
    defineMappingTag<Record<string, unknown>>(tagName, {
      create: () => ({}),
      addPair: (carrier, key, value) => {
        carrier[String(key)] = value;
        return '';
      },
      has: (carrier, key) => Object.prototype.hasOwnProperty.call(carrier, String(key)),
      keys: (result) => Object.keys(result),
      get: (result, key) => result[String(key)],
      finalize: wrap,
      identify: () => false,
    }),
  ];
};

/** YAML 1.2 core plus the CloudFormation short-form intrinsics, each rewritten to its long form. */
export const CFN_SCHEMA: Schema = CORE_SCHEMA.withTags(SHORT_FORMS.flatMap(tagsOf));

/**
 * SAM types and the CloudFormation type each one synthesises into. A SAM
 * template is never transformed here — the map is what lets an untransformed
 * `AWS::Serverless::Function` land on the Lambda row of the registry.
 */
export const SAM_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'AWS::Serverless::Api': 'AWS::ApiGateway::RestApi',
  'AWS::Serverless::Application': 'AWS::CloudFormation::Stack',
  'AWS::Serverless::Function': 'AWS::Lambda::Function',
  'AWS::Serverless::GraphQLApi': 'AWS::AppSync::GraphQLApi',
  'AWS::Serverless::HttpApi': 'AWS::ApiGatewayV2::Api',
  'AWS::Serverless::LayerVersion': 'AWS::Lambda::LayerVersion',
  'AWS::Serverless::SimpleTable': 'AWS::DynamoDB::Table',
  'AWS::Serverless::StateMachine': 'AWS::StepFunctions::StateMachine',
});

const invalid = (message: string): CloudmapError => new CloudmapError(E_CFN_INVALID, message);

/** Parses a template written as YAML (short forms included) or as JSON. */
export const parseCfnTemplate = (text: string): Record<string, unknown> => {
  const parsed = ((): unknown => {
    try {
      return load(text, { schema: CFN_SCHEMA });
    } catch (cause) {
      throw new CloudmapError(E_CFN_INVALID, `Not a CloudFormation template: ${(cause as Error).message}`, { cause });
    }
  })();
  if (!isRecord(parsed)) throw invalid('Not a CloudFormation template: expected a mapping at the top level');
  return parsed;
};

/** The `Resources` block of a validated template, keyed by logical id. */
const resourcesOf = (template: Record<string, unknown>): Record<string, unknown> => {
  const resources = template['Resources'];
  if (!isRecord(resources)) throw invalid('Not a CloudFormation template: missing a "Resources" mapping');
  return resources;
};

const SNAKE = /([A-Z]+)([A-Z][a-z])|([a-z\d])([A-Z])/g;

/**
 * `DBInstanceClass` → `db_instance_class`. Only the *top level* of a property
 * bag is renamed: the path tables the builder reads (`vpc_id`, `subnet_id`,
 * `availability_zone` …) are all top-level, while a nested bag is free-form
 * user data — an IAM policy document, a Lambda environment — that renaming
 * would corrupt.
 */
export const snakeCase = (key: string): string => key.replace(SNAKE, '$1$3_$2$4').toLowerCase();

/**
 * Properties CloudFormation spells differently from the attribute the
 * relationship tables are keyed by. `Role: !GetAtt R.Arn` is the same fact
 * Terraform writes as `role_arn`, and without the translation the reference
 * would degrade to a generic `depends_on`. Only genuine spelling differences
 * belong here — a property that already snake_cases onto a known attribute
 * (`VpcId`, `SubnetId`, `SecurityGroupIds`) must not be listed.
 */
export const CFN_REFERENCE_ATTRIBUTES: Readonly<Record<string, string>> = Object.freeze({
  ExecutionRole: 'execution_role_arn',
  Role: 'role_arn',
  Roles: 'role_arn',
  ServiceRole: 'role_arn',
  TargetGroupARNs: 'target_group_arns',
  TaskRole: 'task_role_arn',
  VPCSecurityGroups: 'vpc_security_group_ids',
});

/** The attribute name a reference written in `property` is read under. */
const referenceAttribute = (property: string): string => CFN_REFERENCE_ATTRIBUTES[property] ?? snakeCase(property);

const SUB_REFERENCE = /\$\{([A-Za-z0-9:.]+)\}/g;

/** `${Vpc}` / `${Sg.GroupId}` — how a rendered intrinsic and an `Fn::Sub` placeholder both read. */
const placeholder = (body: string): string => `\${${body}}`;

const getAttBody = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (!Array.isArray(value)) return undefined;
  const parts = value.filter((part): part is string => typeof part === 'string');
  return parts.length === 0 ? undefined : parts.join('.');
};

/**
 * Renders the three intrinsics that name a resource down to the `${...}`
 * placeholder CloudFormation itself writes, so `raw` stays legible instead of
 * carrying a nested `{"Ref": …}` node. Every other intrinsic is left verbatim.
 */
const renderIntrinsics = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(renderIntrinsics);
  if (!isRecord(value)) return value;
  const keys = Object.keys(value);
  const only = keys.length === 1 ? keys[0] : undefined;
  if (only === 'Ref' && typeof value['Ref'] === 'string') return placeholder(value['Ref']);
  if (only === 'Fn::GetAtt') {
    const body = getAttBody(value['Fn::GetAtt']);
    if (body !== undefined) return placeholder(body);
  }
  if (only === 'Fn::Sub') {
    const body = value['Fn::Sub'];
    if (typeof body === 'string') return body;
    if (Array.isArray(body) && typeof body[0] === 'string') return body[0];
  }
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, renderIntrinsics(child)]));
};

/** `Tags: [{Key, Value}]` (and the SAM `{k: v}` spelling) → the string map the model carries. */
const tagMap = (value: unknown): Readonly<Record<string, string>> => {
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).flatMap(([k, v]) => (typeof v === 'string' ? [[k, v] as const] : [])));
  }
  if (!Array.isArray(value)) return {};
  return Object.fromEntries(
    value.flatMap((entry) => {
      if (!isRecord(entry)) return [];
      const key = entry['Key'];
      const tagValue = entry['Value'];
      return typeof key === 'string' && typeof tagValue === 'string' ? [[key, tagValue] as const] : [];
    }),
  );
};

/** Properties as the builder reads them: top-level keys in snake_case, intrinsics rendered, `Tags` as a map. */
export const normaliseProperties = (properties: unknown): TfAttributes => {
  if (!isRecord(properties)) return {};
  return Object.fromEntries(
    Object.entries(properties).map(([key, value]) =>
      key === 'Tags' ? ['tags', tagMap(value)] : [snakeCase(key), renderIntrinsics(value)],
    ),
  );
};

/** Logical ids a value names, through `Ref`, `Fn::GetAtt` or an `Fn::Sub` placeholder. */
const referencedIds = (value: unknown): readonly string[] => {
  if (Array.isArray(value)) return value.flatMap(referencedIds);
  if (typeof value === 'string') return Array.from(value.matchAll(SUB_REFERENCE), (match) => (match[1] ?? '').split('.')[0] ?? '');
  if (!isRecord(value)) return [];
  return Object.entries(value).flatMap(([key, child]) => {
    if (key === 'Ref' && typeof child === 'string') return [child];
    if (key === 'Fn::GetAtt') {
      const body = getAttBody(child);
      return body === undefined ? [] : [body.split('.')[0] ?? ''];
    }
    return referencedIds(child);
  });
};

/** `DependsOn` accepts a single logical id or a list of them. */
const dependsOn = (value: unknown): readonly string[] =>
  typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];

/** What {@link readCfnTemplate} produces: the instances of one template and the wiring between them. */
export interface CfnRead {
  readonly instances: readonly TfInstance[];
  readonly references: readonly DeclaredReference[];
}

/** Options of {@link readCfnTemplate}. */
export interface CfnReadOptions {
  /** Address prefix, so a CDK assembly can hold the same logical id in two stacks. */
  readonly prefix?: string;
}

/**
 * Every resource of one template, as instances the shared builder understands.
 * A template declares nothing that identifies a deployed object, so the address
 * — the logical id — is the identity, and `nativeId` falls back to `tf:<address>`.
 */
export const readCfnTemplate = (template: Record<string, unknown>, options: CfnReadOptions = {}): CfnRead => {
  const resources = resourcesOf(template);
  const module = options.prefix ?? '';
  const addressOf = (logicalId: string): string => (module === '' ? logicalId : `${module}.${logicalId}`);
  const known = new Set(Object.keys(resources));

  const entries = Object.entries(resources).flatMap(([logicalId, entry]) => {
    if (!isRecord(entry) || typeof entry['Type'] !== 'string') return [];
    const declared = entry['Type'];
    const address = addressOf(logicalId);
    const properties = isRecord(entry['Properties']) ? entry['Properties'] : {};
    const instance: TfInstance = {
      address,
      configAddress: address,
      module,
      type: SAM_ALIASES[declared] ?? declared,
      name: logicalId,
      indexKey: null,
      attributes: normaliseProperties(properties),
      // A template marks nothing sensitive: `NoEcho` guards a parameter, never a
      // property value, so pass 0 of the scrub has nothing to strip here and the
      // allowlist, key rules and secret patterns do all the work.
      sensitivePaths: [],
      dependencies: dependsOn(entry['DependsOn']).filter((id) => known.has(id)).map(addressOf),
    };
    const references = Object.entries(properties).flatMap((property) =>
      Array.from(new Set(referencedIds(property[1])))
        .filter((id) => known.has(id) && id !== logicalId)
        .map((id) => ({ from: address, to: addressOf(id), attribute: referenceAttribute(property[0]) })),
    );
    return [{ instance, references }];
  });

  return {
    instances: entries.map((entry) => entry.instance),
    references: entries.flatMap((entry) => entry.references),
  };
};

/** `BuildInput` of one or more templates read together (a CDK assembly is several). */
export const cfnBuildInput = (reads: readonly CfnRead[]): BuildInput => ({
  instances: reads.flatMap((read) => read.instances),
  references: reads.flatMap((read) => read.references),
  source: 'cloudformation',
  format: 'cloudformation',
});

/** Parses a CloudFormation / SAM template — YAML text, JSON text or an already-parsed object. */
export const importCfn = async (input: unknown, options: ImportOptions = {}): Promise<TerraformImport> => {
  const template = typeof input === 'string' ? parseCfnTemplate(input) : input;
  if (!isRecord(template)) throw invalid('Not a CloudFormation template: expected a mapping at the top level');
  return buildSnapshot(cfnBuildInput([readCfnTemplate(template)]), options);
};
