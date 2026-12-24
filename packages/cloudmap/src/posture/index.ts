// SPDX-License-Identifier: MIT

/**
 * `@mihari/cloudmap/posture` — mapping a posture scanner's output onto the findings the
 * product already has.
 *
 * The subpath carries NO scanner and NO process: Prowler and Kubescape run in the
 * customer's estate, driven by `cloudmap posture`, and what arrives here is the document
 * they wrote. Nothing in this module reaches the network.
 */
export { OCSF_DETECTION_CLASS_UID, eventCodeOf, parseOcsfDocument, readOcsfEvents, statusCodeOf, subjectOf } from './ocsf.js';
export type { OcsfEvent, OcsfResource, OcsfStatusCode } from './ocsf.js';
export { POSTURE_ASSET_KIND, categoryOf, locationOf, mapOcsfToFindings, postureCheckId, postureFingerprint, severityOf } from './ocsf-to-findings.js';
export type { MapOcsfOptions, PostureCategory, PostureFinding, PostureRemediation, PostureReport, PostureSeverity, PostureSource } from './ocsf-to-findings.js';
export { candidateKeys, compositeKey, fallbackResourceKey, resolveResourceKey, resourceKeyIndex } from './resource-key.js';
export type { IndexableSnapshot, ResourceKeyIndex } from './resource-key.js';
export { kubescapeToOcsf } from './kubescape.js';
