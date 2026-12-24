// SPDX-License-Identifier: MIT

/**
 * Shapes shared by the `./otel` builders: attribute maps, the signals of the
 * coverage overlay, one metrics sample, and the record shapes a host hands over.
 *
 * The record shapes are the OpenTelemetry data model reduced to what the
 * builders read: a log record's resource and log attributes, a span's
 * attributes and kind, a metric sample's name, attributes and value — plus the
 * service / host name a host may know out of band (a stream label, a
 * denormalised column). Every field is optional and an empty string is treated
 * as absent, so a host passes its records through unchanged whatever store
 * they come from; naming that store is the host's adapter, never this package.
 */

/** A flat attribute map (OTel resource / span / log attributes, metric labels). */
export type AttrMap = Readonly<Record<string, string>>;

/** The signals the coverage overlay reports presence for. */
export const SIGNAL_KINDS = Object.freeze(['logs', 'traces', 'metrics', 'errors'] as const);
export type SignalKind = (typeof SIGNAL_KINDS)[number];

/** One last-value sample of a metrics store (kube-state-metrics names are one documented input). */
export interface KsmSample {
  readonly metricName: string;
  readonly labels: AttrMap;
  readonly value: number;
}

/** The subset of an OTel log record the entity builder reads. */
export interface LogRecordLike {
  readonly service?: string;
  readonly host?: string;
  readonly attributes?: AttrMap;
  readonly resource?: AttrMap;
}

/** The subset of an OTel span the entity and services-map builders read. */
export interface SpanLike {
  readonly service?: string;
  /** OTel span kind (`client`, `server`, …); informative only. */
  readonly kind?: string;
  readonly httpMethod?: string;
  readonly attributes?: AttrMap;
}

/** The subset of an OTel metric sample {@link ksmSampleFromMetric} adapts. */
export interface MetricSampleLike {
  readonly metricName: string;
  readonly attributes?: AttrMap;
  readonly value: number;
}

/** `undefined` for an absent or empty string (a store's empty column default). */
export const nonEmpty = (value: string | undefined): string | undefined => (value === undefined || value === '' ? undefined : value);

type WithUndefined<T> = { readonly [K in keyof T]: T[K] | undefined };

/** Drops `undefined` members so optional properties stay absent under `exactOptionalPropertyTypes`. */
export const compact = <T extends object>(value: WithUndefined<T>): T =>
  Object.fromEntries(Object.entries(value).filter((entry) => entry[1] !== undefined)) as T;

/** Merges attribute maps left to right (later wins), dropping empty values and `undefined` maps. */
export const mergeAttrs = (...maps: readonly (AttrMap | undefined)[]): AttrMap =>
  Object.freeze(
    Object.fromEntries(
      maps.flatMap((map) => (map === undefined ? [] : Object.entries(map))).filter((entry): entry is [string, string] => entry[1] !== ''),
    ),
  );
