// SPDX-License-Identifier: MIT

/**
 * Kubescape (Apache-2.0) as the OPTIONAL second posture source.
 *
 * KUBESCAPE DOES NOT WRITE OCSF. Its `--format json` report is its own: a list of
 * `results`, each a resource and the controls evaluated against it, plus the objects those
 * resources are. So it is ADAPTED here into the same detection findings Prowler emits and
 * meets the ONE mapper — because the alternative, a second mapper, is how two sources drift
 * into two different ideas of what a finding is, two fingerprint recipes, and two ways for
 * the same misconfiguration to open twice.
 *
 * The control id (`C-0016`) is the event code: it is Kubescape's stable identity for a rule
 * and survives a rename of the control's title, which the fingerprint must too.
 *
 * Reading is defensive on purpose — this parses the output of a binary this code does not
 * control, so an unrecognised shape yields no events rather than an exception in the middle
 * of a customer's scan. Nothing here runs Kubescape: `cloudmap posture` does, in the
 * customer's cluster, never in Mihari's worker.
 */
import type { OcsfEvent } from './ocsf.js';
import { OCSF_DETECTION_CLASS_UID } from './ocsf.js';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Kubescape's `scoreFactor` is a 0-10 risk weight; these are the bands the product's severities use. */
const SEVERITY_BANDS: readonly (readonly [number, string, number])[] = Object.freeze([
  [9, 'Critical', 5],
  [7, 'High', 4],
  [4, 'Medium', 3],
  [0, 'Low', 2],
]);

const severityFor = (scoreFactor: number): { readonly name: string; readonly id: number } => {
  const band = SEVERITY_BANDS.find(([floor]) => scoreFactor >= floor) ?? SEVERITY_BANDS[SEVERITY_BANDS.length - 1];
  const [, name = 'Medium', id = 3] = band ?? [];
  return { name, id };
};

/** What the report says about one resource, keyed by `resourceID`. */
interface KubescapeObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string;
}

const objectsById = (report: Record<string, unknown>): ReadonlyMap<string, KubescapeObject> => {
  const rows = Array.isArray(report['resources']) ? report['resources'] : [];
  const map = new Map<string, KubescapeObject>();
  for (const row of rows.filter(isRecord)) {
    const object = isRecord(row['object']) ? row['object'] : {};
    const metadata = isRecord(object['metadata']) ? object['metadata'] : {};
    map.set(text(row['resourceID']), {
      apiVersion: text(object['apiVersion']),
      kind: text(object['kind']),
      name: text(metadata['name']),
      namespace: text(metadata['namespace']),
    });
  }
  return map;
};

/** `scoreFactor` of a control, from the summary the report carries for every control it ran. */
const scoreFactors = (report: Record<string, unknown>): ReadonlyMap<string, number> => {
  const summary = isRecord(report['summaryDetails']) ? report['summaryDetails'] : {};
  const controls = isRecord(summary['controls']) ? summary['controls'] : {};
  const entries = Object.entries(controls).flatMap(([id, value]) => {
    const score = isRecord(value) ? value['scoreFactor'] : undefined;
    return typeof score === 'number' ? [[id, score] as const] : [];
  });
  return new Map(entries);
};

/** The paths Kubescape flagged inside the manifest — the `spec.…` an operator has to edit. */
const failedPaths = (control: Record<string, unknown>): readonly string[] => {
  const rules = Array.isArray(control['rules']) ? control['rules'] : [];
  return rules
    .filter(isRecord)
    .flatMap((rule) => (Array.isArray(rule['paths']) ? rule['paths'] : []))
    .filter(isRecord)
    .map((path) => text(path['failedPath']))
    .filter((path) => path !== '');
};

const statusOf = (control: Record<string, unknown>): string => {
  const status = control['status'];
  const raw = isRecord(status) ? text(status['status']) : text(status);
  return raw.toLowerCase() === 'failed' ? 'FAIL' : raw.toLowerCase() === 'passed' ? 'PASS' : 'SKIPPED';
};

/**
 * One Kubescape report → OCSF detection findings, one per (resource, control).
 *
 * `uid` is `namespace/name`, which is how the Kubernetes discovery names a workload in the
 * map, so the resource key resolves without a second lookup table.
 */
export const kubescapeToOcsf = (document: unknown): readonly OcsfEvent[] => {
  if (!isRecord(document)) return [];
  const results = Array.isArray(document['results']) ? document['results'] : [];
  const objects = objectsById(document);
  const scores = scoreFactors(document);
  return results.filter(isRecord).flatMap((result) => {
    const resourceId = text(result['resourceID']);
    const object = objects.get(resourceId);
    const controls = Array.isArray(result['controls']) ? result['controls'] : [];
    return controls.filter(isRecord).flatMap((control): readonly OcsfEvent[] => {
      const controlId = text(control['controlID']);
      if (controlId === '' || object === undefined) return [];
      const severity = severityFor(scores.get(controlId) ?? 0);
      const paths = failedPaths(control);
      const name = text(control['name']);
      return [
        {
          metadata: { event_code: controlId, product: { name: 'Kubescape', vendor_name: 'ARMO', version: text(document['version']) } },
          class_uid: OCSF_DETECTION_CLASS_UID,
          severity: severity.name,
          severity_id: severity.id,
          status_code: statusOf(control),
          status_detail:
            paths.length === 0
              ? `${name} failed on ${object.kind} ${object.namespace}/${object.name}.`
              : `${name} failed on ${object.kind} ${object.namespace}/${object.name} at ${paths.join(', ')}.`,
          finding_info: { uid: `kubescape-${controlId}-${resourceId}`, title: name },
          resources: [
            {
              uid: `${object.namespace}/${object.name}`,
              name: object.name,
              namespace: object.namespace,
              type: `${object.apiVersion}/${object.kind}`,
              group: { name: object.kind.toLowerCase() },
            },
          ],
          remediation: { desc: '', references: paths },
          cloud: { provider: 'kubernetes' },
        },
      ];
    });
  });
};
