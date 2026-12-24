// SPDX-License-Identifier: MIT

/**
 * The cost-model catalogue: what a kind of resource is charged for.
 *
 * One declarative JSON file per kind maps the resource's `cost.hints` (filled by the
 * normalizers) onto COMPONENTS — the separately-priced lines of a bill. A t3.medium
 * is not "a price"; it is instance-hours plus the data that left it, and only the
 * first of those two is knowable from an inventory.
 *
 * REFERENCES, READ AND NOT COPIED. The component decomposition follows the shape
 * Infracost gives its cost components (Apache-2.0, studied for which lines a
 * resource really has) and the TOML resource files of c3x (Apache-2.0, studied for
 * how to keep that mapping declarative rather than in code). No code, no rule table
 * and no price data was taken from either project, and neither is a dependency.
 *
 * The catalogue is deliberately small and honest: a kind with no file here is
 * reported as having no model, never as costing zero.
 */
import { z } from 'zod';

import awsBucket from './models/aws-bucket.json' with { type: 'json' };
import awsDatabase from './models/aws-database.json' with { type: 'json' };
import awsFunction from './models/aws-function.json' with { type: 'json' };
import awsInstance from './models/aws-instance.json' with { type: 'json' };
import awsLoadBalancer from './models/aws-load_balancer.json' with { type: 'json' };
import awsNatGateway from './models/aws-nat_gateway.json' with { type: 'json' };
import awsVolume from './models/aws-volume.json' with { type: 'json' };
import { PRICE_VENDORS } from './price-source.js';

/**
 * The hours in a priced month. 730 = 8760/12, the vendors' own convention; a
 * 28-day February and a 31-day March are billed differently in reality, and this
 * single constant is why every figure in the subpath says "730 hours per month".
 */
export const HOURS_PER_MONTH = 730;

/**
 * An attribute of a price lookup: a constant, or a value read from `cost.hints`.
 *
 * A hinted attribute may carry a `map`, because a vendor spells the same fact twice:
 * the RDS API reports `engine: "postgres"` while the price list sells
 * `databaseEngine: "PostgreSQL"`. A value the map does not know leaves the component
 * UNPRICED rather than priced as its nearest neighbour. `default` applies only when
 * the hint is absent altogether, never to rescue an unmapped value.
 */
const AttributeSpecSchema = z.union([
  z.string(),
  z.object({
    hint: z.string().min(1),
    map: z.record(z.string(), z.string()).optional(),
    default: z.string().optional(),
  }),
]);
export type AttributeSpec = z.infer<typeof AttributeSpecSchema>;

const QuantitySpecSchema = z.discriminatedUnion('kind', [
  /** A whole month of the resource existing: {@link HOURS_PER_MONTH}. */
  z.object({ kind: z.literal('hours') }),
  /** A fixed quantity the model knows, such as gp3's included IOPS. */
  z.object({ kind: z.literal('constant'), value: z.number().nonnegative() }),
  /**
   * A quantity an inventory CAN see, read from a hint. When the hint is absent the
   * component degrades to a usage default rather than being invented.
   */
  z.object({ kind: z.literal('hint'), hint: z.string().min(1), usageDefault: z.number().nonnegative().optional() }),
  /** A quantity no inventory can ever see. `default` is the editable starting point. */
  z.object({ kind: z.literal('usage'), default: z.number().nonnegative() }),
]);
export type QuantitySpec = z.infer<typeof QuantitySpecSchema>;

const PriceSpecSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('lookup'),
    service: z.string().min(1),
    productFamily: z.string().min(1),
    unit: z.string().min(1),
    attributes: z.record(z.string(), AttributeSpecSchema).default({}),
  }),
  /** Genuinely no charge — a real zero, not an unpriced gap. */
  z.object({ kind: z.literal('free') }),
]);
export type PriceSpec = z.infer<typeof PriceSpecSchema>;

const CostComponentModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  unit: z.string().min(1),
  note: z.string().optional(),
  quantity: QuantitySpecSchema,
  price: PriceSpecSchema,
});
export type CostComponentModel = z.infer<typeof CostComponentModelSchema>;

/** One kind's cost model. Exported so a host can validate a model it wrote itself. */
export const CostModelSchema = z.object({
  $comment: z.string().optional(),
  id: z.string().min(1),
  vendor: z.enum(PRICE_VENDORS),
  provider: z.string().min(1),
  kind: z.string().min(1),
  service: z.string().min(1),
  components: z.array(CostComponentModelSchema).min(1),
});
export type CostModel = z.infer<typeof CostModelSchema>;

/**
 * The shipped models, in a stable order.
 *
 * Parsed through the schema at module load: these files are committed data, but they
 * are also the one place a typo would turn into a silently wrong bill line, and
 * seven small documents cost nothing to check.
 */
export const COST_MODELS: readonly CostModel[] = Object.freeze(
  [awsInstance, awsDatabase, awsVolume, awsLoadBalancer, awsNatGateway, awsBucket, awsFunction].map((file) =>
    Object.freeze(CostModelSchema.parse(file)),
  ),
);

/** Parses a cost model supplied by a host, which is untrusted input. */
export const parseCostModel = (input: unknown): CostModel => CostModelSchema.parse(input);

/**
 * The model for a resource, or `undefined` when this build cannot price that kind.
 *
 * @param resource - anything carrying a provider and a kind.
 * @returns the model, or `undefined` — which the estimator reports as "no model",
 *   never as a zero.
 */
export const costModelFor = (resource: { readonly provider: string; readonly kind: string }): CostModel | undefined =>
  COST_MODELS.find((model) => model.provider === resource.provider && model.kind === resource.kind);
