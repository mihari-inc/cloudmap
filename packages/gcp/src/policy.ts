// SPDX-License-Identifier: MIT

/**
 * The least-privilege grant, re-exported.
 *
 * The text belongs to the engine (`@mihari/cloudmap/policy`), so `cloudmap
 * policy gcp` prints it with no provider package installed and there is exactly
 * one copy of the document in the repository. This module restates nothing; it
 * only gives a collector a local name for it.
 */
import { gcpRoles, policies } from '@mihari/cloudmap/policy';
import type { PolicyEntry } from '@mihari/cloudmap/policy';

/** The two roles the agent is granted, and the only two it is ever granted. */
export const GCP_ROLE_NAMES: readonly string[] = Object.freeze(['roles/cloudasset.viewer', 'roles/browser']);

/**
 * The shipped grant entry.
 *
 * @returns the engine's `policies.gcp`: its format, its suggested file name and its text.
 */
export const policy = (): PolicyEntry => policies.gcp;

/**
 * The shipped grant text.
 *
 * @returns the document `cloudmap policy gcp` prints, newline-terminated.
 */
export const policyText = (): string => policies.gcp.text;

/**
 * The roles the shipped grant contains.
 *
 * @returns the role names, in document order.
 */
export const roles = (): readonly string[] => gcpRoles();
