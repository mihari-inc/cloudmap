// SPDX-License-Identifier: MIT

/**
 * The four tags every priced figure in cloudmap carries.
 *
 * A cloud bill depends on usage no inventory can observe: the gigabytes that left
 * a NAT gateway, the requests an ALB served, the GB-seconds a function burned. So
 * cloudmap does not estimate a bill — it estimates the LIST PRICE of the parts that
 * are knowable, and every figure says which kind of knowledge it rests on:
 *
 *   live   fetched from the vendor's own price list
 *   static a committed fallback price, possibly stale
 *   usage  the component depends on usage: the estimator returns "depends on usage"
 *          and an editable default, never a guess dressed as a fact
 *   free   genuinely no charge
 *
 * The tag is not decoration. A roll-up that silently dropped its usage-dependent
 * components would read as a bill and could be wrong by any factor at all, which is
 * why `usage` contributes nothing to a total and is counted separately instead.
 */

/** The four tags, weakest last in the order a reader meets them. */
export const CONFIDENCES = Object.freeze(['live', 'static', 'usage', 'free'] as const);

/** One of the four tags. */
export type Confidence = (typeof CONFIDENCES)[number];

/** What a `usage` component renders instead of a number. One sentence, everywhere. */
export const USAGE_DEPENDS_TEXT = 'depends on usage';

/** Short human labels, so a UI never invents its own wording for a tag. */
export const CONFIDENCE_LABELS: Readonly<Record<Confidence, string>> = Object.freeze({
  live: 'From the vendor price list',
  static: 'Committed fallback price, may be stale',
  usage: 'Depends on usage — edit the assumed quantity',
  free: 'No charge',
});

/**
 * How certain the NUMBER is, not how good the news is: `free` is the most certain
 * (it is exactly zero), then `live`, then `static` (possibly stale), and `usage`
 * last because there is no number at all.
 */
const RANK: Readonly<Record<Confidence, number>> = Object.freeze({ free: 3, live: 2, static: 1, usage: 0 });

/** Whether the tag denotes a price that was actually looked up. */
export const isPriced = (confidence: Confidence): boolean => confidence === 'live' || confidence === 'static';

/**
 * Whether the component may be added to a total. `free` contributes a real zero;
 * `usage` contributes nothing at all and is reported as its own count.
 */
export const contributesToTotal = (confidence: Confidence): boolean => isPriced(confidence) || confidence === 'free';

/**
 * The tag a roll-up carries: the least certain of its parts, because a total is
 * only as trustworthy as its worst line. An empty roll-up is `free` — nothing is
 * charged for nothing.
 */
export const weakest = (confidences: Iterable<Confidence>): Confidence => {
  let worst: Confidence = 'free';
  for (const confidence of confidences) if (RANK[confidence] < RANK[worst]) worst = confidence;
  return worst;
};
