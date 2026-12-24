// SPDX-License-Identifier: MIT

/**
 * THE COST FACTS AN IaC DOCUMENT ALREADY CONTAINS — the missing producer.
 *
 * `pricing/models/aws-*.json` prices a resource by asking the catalogue for a
 * PRODUCT, not for a kind: not "an EC2 instance" but `AmazonEC2 / Compute
 * Instance / eu-west-1 / Hrs / instanceType=t3.medium, operatingSystem=Linux,
 * tenancy=Shared, …`. The constants come from the model file; the variable part
 * comes from `Resource.cost.hints`, which those models describe as "filled by
 * the normalizers". NO NORMALIZER FILLED IT. `cost` was optional on
 * `ResourceSchema`, every importer omitted it, and the omission was invisible
 * because the estimator's answer to a missing hint — ask no query, report the
 * component unpriced — is also its answer to a resource nobody has a price for.
 *
 * So a Terraform state that spells out `instance_type = "t3.medium"` produced a
 * resource that could not be priced at all, and a cost page that priced 20 of
 * 178 resources looked exactly like a cost page that worked. This file closes
 * that gap for every IaC path (`tfstate`, `tf show`, plan, HCL, CDK, CFN,
 * Pulumi): one function, called once from `finishResource`.
 *
 * THE INVARIANT, AND IT IS THE WHOLE POINT: **a fact the document does not
 * carry is ABSENT, never defaulted.** An invented `instanceType` does not
 * produce a gap — it produces a real number, from a real catalogue row, for a
 * machine that does not exist, and nothing downstream can tell that apart from
 * a correct price. An honest gap is counted, named and rendered in words by the
 * roll-up; a confident wrong price is not detectable at all. That is why
 * `aws_ebs_volume` with no `type` yields no `volumeType` even though gp3 is the
 * Terraform default for new volumes: the default belongs to the provider that
 * would create it, not to the reader of a document that never said so.
 *
 * KEYED ON THE PROVIDER-NATIVE TYPE, NEVER ON `kind`. `costModelFor` selects by
 * `provider+kind`, and `kind` is the drawing vocabulary: `AWS::DynamoDB::Table`
 * is also `database` and `AWS::EFS::FileSystem` is also `volume`. Reading a
 * DynamoDB table's storage into `allocatedStorageGb` would make the RDS model's
 * storage component resolve and print an RDS GB-month rate for a DynamoDB
 * table — a wrong price produced by a right-looking mapping. Keying on
 * `AWS::RDS::DBInstance` is what stops that, and it is the same vocabulary the
 * app's own `costHintsOf` keys on, so the declared and derived halves of the
 * hint map cannot drift apart.
 *
 * `size` TRAVELS BESIDE THE HINTS because it is the same fact with a second
 * consumer: `SizeSchema.storageGb` is a typed column the whole engine reads,
 * and the app derives a storage hint from it for resources this importer never
 * touched (a live AWS collection). Filling both here means an imported volume
 * and a collected volume price identically.
 */
import type { Resource } from '../model/resource.js';
import { readBoolean, readPath, readString } from './attributes.js';

/** What one resource's document had to say about its price. Both members optional. */
export interface CostFacts {
  /** `Resource.cost.hints` — the flat scalar map the cost models name by key. */
  readonly hints?: Readonly<Record<string, string | number>>;
  /** `Resource.size` — typed facts that are also read outside pricing. */
  readonly size?: Resource['size'];
}

/**
 * A non-negative finite number at `path`.
 *
 * Terraform renders numbers as JSON numbers in state but as strings in some
 * plan and Pulumi documents, so a numeric string is accepted; anything else,
 * including a negative size (which would subtract from an estate total) and a
 * `NaN`, is refused rather than coerced.
 */
const readSizeGb = (attributes: unknown, path: string): number | undefined => {
  const value = readPath(attributes, path)[0];
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
};

/**
 * A boolean attribute as the STRING its model's map is keyed by.
 *
 * `aws-database.json` maps `deploymentOption` through `{ "false": "Single-AZ",
 * "true": "Multi-AZ" }` — a `Record<string, string>`, so a boolean hint would
 * miss every key and leave the component unpriced while looking populated.
 */
const readFlag = (attributes: unknown, path: string): string | undefined => {
  const value = readBoolean(attributes, path);
  return value === undefined ? undefined : String(value);
};

/** Drops the keys whose value could not be read, so `{}` never carries holes. */
const compact = (entries: Readonly<Record<string, string | number | undefined>>): Readonly<Record<string, string | number>> =>
  Object.entries(entries).reduce<Record<string, string | number>>((kept, [key, value]) => (value === undefined ? kept : { ...kept, [key]: value }), {});

/** Assembles `CostFacts`, omitting either member when it has nothing to say. */
const facts = (hints: Readonly<Record<string, string | number>>, storageGb?: number): CostFacts => ({
  ...(Object.keys(hints).length === 0 ? {} : { hints }),
  ...(storageGb === undefined ? {} : { size: { storageGb } }),
});

/**
 * One reader per provider-native type that a shipped cost model can price.
 *
 * A type absent from this table contributes nothing, which is the correct
 * answer and not an omission: `aws-load_balancer.json`, `aws-nat_gateway.json`
 * and `aws-function.json` ask for no hint at all (their attributes are
 * constants and their quantities are `hours` or `usage`), and a type with no
 * model has nothing to be asked.
 */
const READERS: Readonly<Record<string, (attributes: unknown) => CostFacts>> = Object.freeze({
  // aws-instance.json → `ec2.instance-hours`, attribute instanceType (no default).
  'AWS::EC2::Instance': (attributes) => facts(compact({ instanceType: readString(attributes, 'instance_type') })),

  // aws-volume.json → `ebs.storage`: quantity hint `sizeGb`, attribute `volumeApiName` ← hint `volumeType`.
  'AWS::EC2::Volume': (attributes) => facts(compact({ volumeType: readString(attributes, 'type') }), readSizeGb(attributes, 'size')),

  // aws-database.json → `rds.instance-hours` (instanceClass, engine, multiAz) + `rds.storage` (allocatedStorageGb, via size).
  'AWS::RDS::DBInstance': (attributes) =>
    facts(
      compact({
        instanceClass: readString(attributes, 'instance_class'),
        engine: readString(attributes, 'engine'),
        multiAz: readFlag(attributes, 'multi_az'),
      }),
      readSizeGb(attributes, 'allocated_storage'),
    ),
});

/**
 * What this document says about the price of one resource.
 *
 * @param type - the provider-native type, verbatim (`AWS::EC2::Instance`).
 * @param attributes - the instance's attributes, after the sensitive-path pass.
 * @returns the hints and size the document actually carried; `{}` when it
 *   carried none, so the resource is reported unpriced rather than guessed at.
 */
export const costFactsOf = (type: string, attributes: unknown): CostFacts => READERS[type]?.(attributes) ?? {};
