// SPDX-License-Identifier: MIT

/**
 * The vendor icon sets `cloudmap icons fetch` knows about, and the attribution
 * lines an About panel displays for them.
 *
 * None of this artwork ships. The AWS, Azure and Google Cloud architecture icon
 * sets are published under each vendor's own terms — `NOASSERTION`, not an open
 * source licence — so the open-source distribution carries none of it, and a user
 * who wants vendor icons fetches them onto their own machine after acknowledging
 * those terms. What lives here is metadata only: what a set is called, whose it
 * is, and where its terms are published. cloudmap never restates, summarises or
 * interprets a vendor's terms; it names them and points at the page that carries
 * them, because paraphrasing someone else's licence is how a user ends up
 * believing a permission they were never granted.
 */

/** Icon sets this build can fetch, in the order every listing prints them. */
export const ICON_SET_IDS = Object.freeze(['aws', 'azure', 'gcp'] as const);

/** One of the sets this build can fetch. */
export type IconSetId = (typeof ICON_SET_IDS)[number];

/** `true` when `value` names a set this build can fetch. */
export const isIconSetId = (value: string): value is IconSetId => (ICON_SET_IDS as readonly string[]).includes(value);

/** One vendor set: what it is, whose it is, and where its terms are published. */
export interface VendorIconSetSpec {
  readonly id: IconSetId;
  /** Display name, as the vendor writes it. */
  readonly name: string;
  /** Rights holder, as the vendor writes it. */
  readonly vendor: string;
  /** Always `NOASSERTION`: vendor artwork terms are not an SPDX licence. */
  readonly spdx: 'NOASSERTION';
  /** Title of the terms the user accepts by fetching the set. */
  readonly license: string;
  /** Page the set is published on. */
  readonly source: string;
  /** Page the terms are published on — the one `--accept-terms` points at. */
  readonly termsUrl: string;
  /** Basename the archive is cached under, when the manifest pins no other. */
  readonly archive: string;
  /** Optional peer that packages the same artwork for npm, when one exists. */
  readonly package?: string;
  /** Exact version of that optional peer. */
  readonly packageVersion?: string;
  /** Anything a user must know before accepting, in cloudmap's own words. */
  readonly notes?: string;
}

/**
 * The three sets, as data.
 *
 * The AWS entry names `@aws-icons/svg`: an **optional peer** of this CLI, never a
 * dependency and never bundled. Its packaging is MIT; the artwork inside it is
 * not, which is exactly why installing it is the user's decision and not ours.
 */
export const VENDOR_ICON_SETS: readonly VendorIconSetSpec[] = Object.freeze([
  Object.freeze({
    id: 'aws',
    name: 'AWS Architecture Icons',
    vendor: 'Amazon Web Services, Inc. or its affiliates',
    spdx: 'NOASSERTION',
    license: 'AWS Architecture Icons Terms of Use',
    source: 'https://aws.amazon.com/architecture/icons/',
    termsUrl: 'https://aws.amazon.com/architecture/icons/',
    archive: 'aws-architecture-icons.zip',
    package: '@aws-icons/svg',
    packageVersion: '4.1.1',
    notes: 'cloudmap is not affiliated with, or endorsed by, Amazon Web Services.',
  }),
  Object.freeze({
    id: 'azure',
    name: 'Azure architecture icons',
    vendor: 'Microsoft Corporation',
    spdx: 'NOASSERTION',
    license: 'Microsoft Azure architecture icons terms of use',
    source: 'https://learn.microsoft.com/azure/architecture/icons/',
    termsUrl: 'https://learn.microsoft.com/azure/architecture/icons/',
    archive: 'azure-architecture-icons.zip',
    notes: 'cloudmap is not affiliated with, or endorsed by, Microsoft.',
  }),
  Object.freeze({
    id: 'gcp',
    name: 'Google Cloud architecture icons',
    vendor: 'Google LLC',
    spdx: 'NOASSERTION',
    license: 'Google Cloud architecture icons terms of use',
    source: 'https://cloud.google.com/icons',
    termsUrl: 'https://cloud.google.com/icons',
    archive: 'google-cloud-architecture-icons.zip',
    notes: 'cloudmap is not affiliated with, or endorsed by, Google.',
  }),
]);

/** The spec of one set; `undefined` for a name this build does not have. */
export const iconSet = (id: string): VendorIconSetSpec | undefined => VENDOR_ICON_SETS.find((set) => set.id === id);

/**
 * One attribution line, shaped like the engine's `IconAttribution` minus the
 * symbol count: nothing is loaded, so nothing can be counted here.
 */
export interface VendorIconAttribution {
  readonly id: IconSetId;
  readonly name: string;
  readonly vendor: string;
  readonly spdx: string;
  readonly license: string;
  readonly source: string;
  readonly termsUrl: string;
  readonly notes?: string;
}

const attributionOf = (set: VendorIconSetSpec): VendorIconAttribution =>
  Object.freeze({
    id: set.id,
    name: set.name,
    vendor: set.vendor,
    spdx: set.spdx,
    license: set.license,
    source: set.source,
    termsUrl: set.termsUrl,
    ...(set.notes === undefined ? {} : { notes: set.notes }),
  });

const VENDOR_ICON_ATTRIBUTIONS: readonly VendorIconAttribution[] = Object.freeze(VENDOR_ICON_SETS.map(attributionOf));

/**
 * Attribution lines for every vendor set, for an About panel to display verbatim.
 * Exported so the app never has to restate a vendor's terms in its own template.
 */
export const vendorIconAttributions = (): readonly VendorIconAttribution[] => VENDOR_ICON_ATTRIBUTIONS;

/** The one-paragraph refusal text: what accepting means, and where to read it. */
export const termsNotice = (set: VendorIconSetSpec): readonly string[] =>
  Object.freeze([
    `${set.name} is vendor artwork owned by ${set.vendor}, not open source.`,
    `Fetching it means you accept the ${set.license}, published at ${set.termsUrl}.`,
    'cloudmap neither restates nor interprets those terms: read them there before you accept.',
    `Re-run with --accept-terms once you have: cloudmap icons fetch ${set.id} --accept-terms`,
  ]);
