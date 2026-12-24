// SPDX-License-Identifier: MIT

/**
 * OCSF in, the rows `/v1/security/agent` already takes out.
 *
 * MIHARI DOES NOT WRITE A CLOUD POSTURE SCANNER. Prowler (Apache-2.0) is the scanner, it
 * runs in the CUSTOMER'S estate under the customer's identity like every other discovery in
 * this product, and this file only maps what it wrote. Two consequences are load-bearing:
 *
 *  - NO NEW FINDINGS TABLE. A mapped row is shaped like the rows the repository and image
 *    scanners already produce, so it flows through `SecurityFindingLifecycleService.applyScan`
 *    and inherits everything that already exists there — triage, ownership, resolution,
 *    history — instead of a second, parallel notion of a finding.
 *  - ONLY FAILURES BECOME FINDINGS, BUT EVERY OUTCOME PROVES THE CHECK RAN. The check id is
 *    reported in `ranCheckIds` whatever the outcome, which is what lets the lifecycle
 *    resolve a finding whose problem is fixed: the scan ran, the row did not come back.
 *    Drop that and a fixed misconfiguration stays open on the customer's screen for ever.
 *
 * THE FINGERPRINT IS THE CONTRACT. `sha1(event_code|resourceKey)` is deliberately built from
 * the two things that do not move between two scans of the same problem. Everything a
 * scanner re-stamps per run — `finding_info.uid`, `time`, the wording of `status_detail` —
 * is excluded, because a fingerprint that moves opens a second finding for a problem that
 * never changed and throws away its history.
 */
import type { ProviderId } from '../model/resource.js';
import { eventCodeOf, statusCodeOf, subjectOf } from './ocsf.js';
import type { OcsfEvent, OcsfResource } from './ocsf.js';
import { candidateKeys, fallbackResourceKey, resolveResourceKey } from './resource-key.js';
import type { ResourceKeyIndex } from './resource-key.js';

/** The asset kind a posture row carries; the estate itself is the asset, not a repository or an image. */
export const POSTURE_ASSET_KIND = 'cloud' as const;

/** Scanners this build maps. Both run in the customer's estate; neither ever runs in Mihari. */
export type PostureSource = 'prowler' | 'kubescape';

/** Severity vocabulary of the product's findings. */
export type PostureSeverity = 'critical' | 'high' | 'medium' | 'low' | 'info';

/** Finding categories of the product's catalogue this mapper may use. */
export type PostureCategory = 'config' | 'network' | 'tls' | 'secret' | 'iac';

/** Remediation block of a finding row, as the product stores it. */
export interface PostureRemediation {
  readonly summary: string;
  readonly snippet: string | null;
  /** Posture advice comes from the scanner, never from Sentinel; the app renders it verbatim. */
  readonly sentinel: false;
}

/** One mapped row, ready for `POST /v1/security/agent`. */
export interface PostureFinding {
  readonly assetKind: typeof POSTURE_ASSET_KIND;
  /** Engine resource id when the estate holds the resource, else the provider-native id. */
  readonly resourceKey: string;
  /** `true` when `resourceKey` is an engine id and the finding lands on a box of the map. */
  readonly resolved: boolean;
  /** `chk-cloud-aws`, `chk-cloud-kubernetes` — one catalogue check per provider. */
  readonly checkId: string;
  /** `sha1(event_code|resourceKey)`: stable across scans, unique per (problem, resource). */
  readonly fingerprintKey: string;
  readonly category: PostureCategory;
  readonly severity: PostureSeverity;
  readonly title: string;
  readonly detail: string;
  readonly location: string;
  /** Prowler estimates no effort and this build invents none. */
  readonly fixTime: string;
  readonly fixAvailable: boolean;
  readonly fixVersion: null;
  readonly tldr: string;
  readonly remediation: PostureRemediation;
  /** The scanner's own check identity, kept so a row can be traced back to its rule. */
  readonly eventCode: string;
  readonly source: PostureSource;
}

/** What one mapping pass produced. */
export interface PostureReport {
  readonly findings: readonly PostureFinding[];
  /** Catalogue checks that actually ran — what lets the lifecycle resolve what is fixed. */
  readonly ranCheckIds: readonly string[];
  /** Events that were not failures (passed, manual, errored): evidence, not findings. */
  readonly passed: number;
  /** Findings whose resource no snapshot resource matched. */
  readonly unresolved: number;
  /** Events dropped for want of an event code or a subject; a malformed scan is not silent. */
  readonly skipped: number;
}

/** Options of {@link mapOcsfToFindings}. */
export interface MapOcsfOptions {
  readonly provider: ProviderId;
  readonly source: PostureSource;
  /** Built from the snapshot of the same estate; without it every row is unresolved. */
  readonly index?: ResourceKeyIndex;
}

/** `chk-cloud-<provider>` — the catalogue check every posture row of a provider belongs to. */
export const postureCheckId = (provider: ProviderId): string => `chk-cloud-${provider}`;

const HEX = 16;
const BYTE = 2;

/**
 * `sha1(event_code|resourceKey)`, lower-case hex.
 *
 * WebCrypto, so the mapper runs unchanged in Node, a worker and a browser. SHA-1 is not a
 * security claim here and nothing is authenticated with it: this is a de-duplication key
 * over two values that are already public to whoever can see the finding.
 */
export const postureFingerprint = async (eventCode: string, resourceKey: string): Promise<string> => {
  const bytes = new TextEncoder().encode(`${eventCode}|${resourceKey}`);
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest('SHA-1', bytes));
  return Array.from(digest, (byte) => byte.toString(HEX).padStart(BYTE, '0')).join('');
};

const SEVERITY_BY_ID: Readonly<Record<number, PostureSeverity>> = Object.freeze({
  1: 'info',
  2: 'low',
  3: 'medium',
  4: 'high',
  5: 'critical',
  6: 'critical',
});

const SEVERITY_BY_NAME: Readonly<Record<string, PostureSeverity>> = Object.freeze({
  critical: 'critical',
  fatal: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
  informational: 'info',
  info: 'info',
});

/** OCSF severity, by id first (it is the normative field) then by name. Unknown reads `medium`. */
export const severityOf = (event: OcsfEvent): PostureSeverity => {
  const byId = event.severity_id === undefined ? undefined : SEVERITY_BY_ID[event.severity_id];
  if (byId !== undefined) return byId;
  return SEVERITY_BY_NAME[(event.severity ?? '').toLowerCase()] ?? 'medium';
};

/** Service families whose failures are network problems rather than configuration ones. */
const NETWORK_GROUPS: ReadonlySet<string> = new Set(['ec2', 'vpc', 'elb', 'elbv2', 'networking', 'network', 'apigateway', 'cloudfront', 'route53']);
const TLS_MARKERS: readonly string[] = ['ssl', 'tls', 'https', 'certificate'];
const SECRET_MARKERS: readonly string[] = ['secret', 'credential', 'password', 'access_key'];

/**
 * The catalogue category of a row.
 *
 * Deliberately coarse: a posture failure is a configuration problem unless it is plainly
 * about the network or about transport security, and guessing more finely from a check name
 * would be a heuristic dressed up as a fact. `config` is the honest default.
 */
export const categoryOf = (event: OcsfEvent, resource: OcsfResource | undefined): PostureCategory => {
  const code = eventCodeOf(event).toLowerCase();
  if (SECRET_MARKERS.some((marker) => code.includes(marker))) return 'secret';
  if (TLS_MARKERS.some((marker) => code.includes(marker))) return 'tls';
  if (NETWORK_GROUPS.has((resource?.group?.name ?? '').toLowerCase())) return 'network';
  return 'config';
};

/** Human location of the finding: where in the estate an operator has to go and look. */
export const locationOf = (event: OcsfEvent, resource: OcsfResource | undefined): string => {
  const account = event.cloud?.account?.uid ?? '';
  const region = resource?.region ?? event.cloud?.region ?? '';
  const name = resource?.name ?? resource?.uid ?? '';
  return [account, region, name].filter((part) => part !== '').join('/');
};

/** Longest a one-line summary may be before it stops being one. */
const TLDR_MAX = 200;

/**
 * The first sentence of the first paragraph: what an operator reads in a list row.
 *
 * `detail` holds the scanner's observation, its description and its risk paragraph, which
 * is the right thing to read on the finding's page and far too much for a row.
 */
const firstSentence = (text: string): string => {
  const paragraph = text.trim().split('\n')[0]?.trim() ?? '';
  const stop = paragraph.search(/\.(\s|$)/u);
  const sentence = stop === -1 ? paragraph : paragraph.slice(0, stop + 1);
  return sentence.length <= TLDR_MAX ? sentence : `${sentence.slice(0, TLDR_MAX - 1).trimEnd()}\u2026`;
};

/** The title a scanner gave the check, falling back to its code so a row is never nameless. */
const titleOf = (event: OcsfEvent): string => {
  const title = (event.finding_info?.title ?? '').trim();
  return title === '' ? eventCodeOf(event) : title;
};

/** What the scanner observed, then why it matters; empty parts are dropped, never padded. */
const detailOf = (event: OcsfEvent): string =>
  [event.status_detail ?? '', event.finding_info?.desc ?? '', event.risk_details ?? '']
    .map((part) => part.trim())
    .filter((part) => part !== '')
    .filter((part, position, parts) => parts.indexOf(part) === position)
    .join('\n\n');

const remediationOf = (event: OcsfEvent): PostureRemediation => {
  const summary = (event.remediation?.desc ?? '').trim();
  const references = (event.remediation?.references ?? []).map((reference) => reference.trim()).filter((reference) => reference !== '');
  return {
    summary,
    snippet: references.length === 0 ? null : references.join('\n'),
    sentinel: false,
  };
};

/**
 * Maps the events of one scan.
 *
 * Order is preserved (a scanner reports in its own order and an operator reads diffs), and
 * an event that names no check or no resource is counted in `skipped` rather than mapped to
 * a row nobody could act on.
 */
export const mapOcsfToFindings = async (events: readonly OcsfEvent[], options: MapOcsfOptions): Promise<PostureReport> => {
  const checkId = postureCheckId(options.provider);
  const findings: PostureFinding[] = [];
  let passed = 0;
  let skipped = 0;
  let unresolved = 0;
  let ran = false;

  for (const event of events) {
    const eventCode = eventCodeOf(event);
    const resource = subjectOf(event);
    if (eventCode === '' || resource === undefined) {
      skipped += 1;
      continue;
    }
    // The check ran whatever it concluded, and that is what the lifecycle needs to know.
    ran = true;
    if (statusCodeOf(event) !== 'FAIL') {
      passed += 1;
      continue;
    }
    const resolvedKey = options.index === undefined ? undefined : resolveResourceKey(options.index, candidateKeys(resource, options.provider));
    const resourceKey = resolvedKey ?? fallbackResourceKey(resource);
    if (resolvedKey === undefined) unresolved += 1;
    const detail = detailOf(event);
    findings.push({
      assetKind: POSTURE_ASSET_KIND,
      resourceKey,
      resolved: resolvedKey !== undefined,
      checkId,
      fingerprintKey: await postureFingerprint(eventCode, resourceKey),
      category: categoryOf(event, resource),
      severity: severityOf(event),
      title: titleOf(event),
      detail,
      location: locationOf(event, resource),
      fixTime: '—',
      fixAvailable: (event.remediation?.desc ?? '').trim() !== '',
      fixVersion: null,
      tldr: firstSentence(detail === '' ? titleOf(event) : detail),
      remediation: remediationOf(event),
      eventCode,
      source: options.source,
    });
  }

  return { findings, ranCheckIds: ran ? [checkId] : [], passed, unresolved, skipped };
};
