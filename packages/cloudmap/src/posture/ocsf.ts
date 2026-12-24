// SPDX-License-Identifier: MIT

/**
 * OCSF Detection Findings, as a posture scanner writes them.
 *
 * WHY A READER AND NOT A SCHEMA. This file reads a document a THIRD-PARTY BINARY produced
 * on a machine this code does not control, so every field is optional and every unknown
 * one is ignored: a scanner that adds a key, renames a nested object or writes a number
 * where a string was must degrade into "that event says less", never into a crash in the
 * middle of a customer's scan. What the mapper truly needs is small — an event code, an
 * outcome, a severity, a title and one resource — and that is what is narrowed here.
 *
 * Nothing in this module runs, spawns or downloads a scanner. It reads bytes that already
 * exist; `cloudmap posture` is the only place a binary is executed, and Prowler runs in the
 * customer's estate under the customer's identity, never in Mihari's own worker.
 */

/** `class_uid` of an OCSF Detection Finding — the class Prowler writes. */
export const OCSF_DETECTION_CLASS_UID = 2004;

/** The outcome of one check, as OCSF spells it. Anything else is treated as `UNKNOWN`. */
export type OcsfStatusCode = 'PASS' | 'FAIL' | 'MANUAL' | 'ERROR' | 'SKIPPED' | 'UNKNOWN';

/** The subject of a finding: one cloud resource, named the way its own API names it. */
export interface OcsfResource {
  /** Provider-native identifier — an ARN, a resource id, `namespace/name`. */
  readonly uid?: string;
  readonly name?: string;
  /** Scanner-side type (`AwsRdsDbInstance`, `apps/v1/Deployment`). */
  readonly type?: string;
  readonly region?: string;
  readonly namespace?: string;
  /** Service or family the resource belongs to (`rds`, `ec2`, `iam`). */
  readonly group?: { readonly name?: string };
  readonly labels?: readonly string[];
}

/** One OCSF event, narrowed to the fields this build reads. */
export interface OcsfEvent {
  readonly metadata?: {
    readonly event_code?: string;
    readonly product?: { readonly name?: string; readonly vendor_name?: string; readonly version?: string };
  };
  readonly class_uid?: number;
  readonly severity?: string;
  readonly severity_id?: number;
  readonly status?: string;
  readonly status_code?: string;
  readonly status_detail?: string;
  readonly finding_info?: { readonly uid?: string; readonly title?: string; readonly desc?: string };
  readonly resources?: readonly OcsfResource[];
  readonly remediation?: { readonly desc?: string; readonly references?: readonly string[] };
  readonly risk_details?: string;
  readonly cloud?: {
    readonly provider?: string;
    readonly region?: string;
    readonly account?: { readonly uid?: string; readonly name?: string };
  };
  readonly unmapped?: { readonly categories?: readonly string[] };
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * The events of a parsed document.
 *
 * Three containers are accepted because three are in the wild: the bare array Prowler
 * writes, a `{ findings: [...] }` wrapper, and a single event on its own. Anything that is
 * not an object is dropped; an event of another OCSF class (an inventory row, an activity)
 * is dropped too — this build maps detection findings, and silently mapping something else
 * would put rows on a customer's screen that no check ever failed.
 */
export const readOcsfEvents = (document: unknown): readonly OcsfEvent[] => {
  const container = isRecord(document) && Array.isArray(document['findings']) ? document['findings'] : document;
  const list = Array.isArray(container) ? container : [container];
  return list.filter(isRecord).filter((event) => {
    const classUid = event['class_uid'];
    return classUid === undefined || classUid === OCSF_DETECTION_CLASS_UID;
  }) as readonly OcsfEvent[];
};

/**
 * Text in, events out — JSON array, JSON object, or newline-delimited JSON (`ocsf.ndjson`).
 * An unreadable line is skipped rather than failing the whole scan: a truncated last line
 * is what a killed scanner leaves behind, and the events before it are still true.
 */
export const parseOcsfDocument = (text: string): readonly OcsfEvent[] => {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      return readOcsfEvents(JSON.parse(trimmed) as unknown);
    } catch {
      // Not one JSON document: fall through and try it as NDJSON.
    }
  }
  const lines = trimmed.split('\n').flatMap((line) => {
    const candidate = line.trim();
    if (candidate === '') return [];
    try {
      return [JSON.parse(candidate) as unknown];
    } catch {
      return [];
    }
  });
  return readOcsfEvents(lines);
};

/** The outcome of an event, upper-cased; `UNKNOWN` when the scanner wrote something else. */
export const statusCodeOf = (event: OcsfEvent): OcsfStatusCode => {
  const raw = (event.status_code ?? event.status ?? '').toUpperCase();
  switch (raw) {
    case 'PASS':
    case 'FAIL':
    case 'MANUAL':
    case 'ERROR':
    case 'SKIPPED':
      return raw;
    default:
      return 'UNKNOWN';
  }
};

/**
 * The check identity inside the scanner: Prowler's `metadata.event_code`
 * (`rds_instance_no_public_access`), Kubescape's control id (`C-0016`).
 *
 * This is HALF THE FINGERPRINT, so it may only ever be a value that is stable across runs.
 * `finding_info.uid` looks tempting and is not: Prowler stamps a timestamp into it, so a
 * fingerprint built on it would open a new finding on every scan.
 */
export const eventCodeOf = (event: OcsfEvent): string => event.metadata?.event_code ?? '';

/** The first resource of an event — a detection finding is about one thing. */
export const subjectOf = (event: OcsfEvent): OcsfResource | undefined => (event.resources ?? []).find(isRecord);
