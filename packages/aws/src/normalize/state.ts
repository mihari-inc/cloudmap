// SPDX-License-Identifier: MIT

/**
 * AWS lifecycle strings → the nine normalised {@link State} values.
 *
 * Comparison is case- and separator-insensitive because the same lifecycle is
 * spelled `available`, `AVAILABLE`, `ACTIVE` and `in-use` across the services.
 * An unrecognised string maps to `unknown` and is preserved verbatim in
 * `stateRaw`, so nothing is lost by not knowing it.
 */
import type { State } from '@mihari/cloudmap';

const normalise = (value: string): string => value.toLowerCase().replaceAll(/[\s_-]/g, '');

const STATE_MAP: Readonly<Record<string, State>> = Object.freeze({
  active: 'running',
  available: 'available',
  associated: 'available',
  attached: 'available',
  attaching: 'creating',
  backingup: 'available',
  configuring: 'pending',
  creating: 'creating',
  create: 'creating',
  createinprogress: 'creating',
  deleted: 'terminated',
  deleting: 'deleting',
  deleteinprogress: 'deleting',
  deregistering: 'deleting',
  detached: 'available',
  detaching: 'deleting',
  degraded: 'error',
  disabled: 'stopped',
  draining: 'deleting',
  enabled: 'running',
  failed: 'error',
  impaired: 'error',
  inactive: 'stopped',
  incompatiblenetwork: 'error',
  inuse: 'running',
  inservice: 'running',
  insufficientdata: 'unknown',
  modifying: 'pending',
  offline: 'stopped',
  pending: 'pending',
  provisioning: 'creating',
  rebooting: 'pending',
  running: 'running',
  shuttingdown: 'deleting',
  snapshotting: 'available',
  starting: 'pending',
  stopped: 'stopped',
  stopping: 'pending',
  storagefull: 'error',
  terminated: 'terminated',
  terminating: 'deleting',
  unhealthy: 'error',
  updating: 'pending',
  upgrading: 'pending',
});

/**
 * Maps an AWS lifecycle string onto a normalised state.
 *
 * @param value - the API's status string; `undefined` when the API has none.
 * @returns the normalised state, `unknown` when the string is not recognised.
 */
export const toState = (value: string | undefined): State =>
  value === undefined ? 'unknown' : (STATE_MAP[normalise(value)] ?? 'unknown');
