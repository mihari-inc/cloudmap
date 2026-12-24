// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { isExpired, isForbidden, kubeConfigSource, statusError } from './client.js';

/** The `Status` an API server sends on the watch stream when the resourceVersion aged out. */
const expiredStatus = {
  kind: 'Status',
  apiVersion: 'v1',
  status: 'Failure',
  message: 'too old resource version: 1042 (2100)',
  reason: 'Expired',
  code: 410,
};

const forbidden = new Error('pods is forbidden: User "system:serviceaccount:mihari:cloudmap" cannot list resource "pods" in API group "" at the cluster scope');

describe('isExpired', () => {
  it('recognises the 410 Status a watch sends when its resourceVersion aged out', () => {
    expect(isExpired(expiredStatus)).toBe(true);
  });

  it('recognises the same failure delivered as an error', () => {
    expect(isExpired(new Error('HTTP request failed: 410 Gone'))).toBe(true);
  });

  it('does not read a refusal or a reset as an expiry', () => {
    // An expiry means "re-list"; a refusal means "report and stop". Confusing
    // the two turns a permanent 403 into an endless list loop.
    expect(isExpired(forbidden)).toBe(false);
    expect(isExpired(new Error('socket hang up'))).toBe(false);
    expect(isExpired(undefined)).toBe(false);
  });
});

describe('isForbidden', () => {
  it('recognises a refused list and a refused watch', () => {
    expect(isForbidden(forbidden)).toBe(true);
    expect(isForbidden({ kind: 'Status', reason: 'Unauthorized', code: 401 })).toBe(true);
  });

  it('leaves a transient failure retryable', () => {
    expect(isForbidden(new Error('connect ETIMEDOUT 10.0.0.1:443'))).toBe(false);
    expect(isForbidden(expiredStatus)).toBe(false);
  });
});

describe('statusError', () => {
  it('carries the message of the Status the server sent', () => {
    expect(statusError(expiredStatus).message).toContain('too old resource version');
  });

  it('says something rather than "[object Object]" for a Status with no message', () => {
    expect(statusError({ kind: 'Status', reason: 'Expired' }).message).toContain('Expired');
  });
});

describe('kubeConfigSource', () => {
  it('prefers an explicit kubeconfig over everything else', () => {
    expect(kubeConfigSource({ kubeconfig: '/etc/cloudmap/kubeconfig' }, true)).toBe('file');
  });

  it('uses the service account when it is running in a pod', () => {
    expect(kubeConfigSource({}, true)).toBe('in-cluster');
  });

  it('falls back to the operator kubeconfig outside a pod', () => {
    expect(kubeConfigSource({}, false)).toBe('default');
  });
});
