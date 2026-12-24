// SPDX-License-Identifier: MIT

/**
 * The narrow client the adapter drives.
 *
 * `collector.ts` owns the port an *adapter* implements ({@link KubeSource});
 * this is the port the adapter itself implements over a client library — list
 * one kind, watch one kind from a `resourceVersion`, and ask the API server
 * what the agent is allowed to do. Everything above it is testable against a
 * hand-written client, and the client library is confined to `sdk.ts`.
 *
 * The two predicates below carry a decision the reconnect loop cannot get
 * wrong: an **expired** `resourceVersion` means "re-list and carry on", while a
 * **refused** call means "report it and stop asking". Reading a 403 as an
 * expiry would turn a permanent RBAC gap into an endless list loop against a
 * customer's API server.
 */
import type { KubeObject } from './api-types.js';
import { isRecord } from './json.js';
import type { WatchedResource } from './resources.js';

/** Objects one list request asks for (05-TECH-DOC.md §11.4). */
export const LIST_PAGE_LIMIT = 500;

/**
 * Pages one initial list may walk, bounding a `continue` token the API server
 * keeps handing back.
 *
 * At the default page size it is deliberately one page *past* the store's own
 * per-kind ceiling (`DEFAULT_MAX_PER_TYPE` / {@link LIST_PAGE_LIMIT}), so a
 * cluster large enough to reach either bound trips the store's `truncated`
 * coverage row rather than being silently short by whatever the last page held.
 */
export const MAX_LIST_PAGES = 202;

/** What one list request asks for. */
export interface ListOptions {
  readonly limit: number;
  /** The `continue` token of the previous page; absent on the first one. */
  readonly continue?: string | undefined;
}

/** One page of a list. */
export interface ListPage {
  /** The items as the API server sends them: without `apiVersion` or `kind`, which `listAll` adds. */
  readonly items: readonly KubeObject[];
  /** `metadata.resourceVersion` of the list — where the watch starts. */
  readonly resourceVersion?: string | undefined;
  /** `metadata.continue`; absent or empty on the last page. */
  readonly continue?: string | undefined;
}

/** An open watch stream. */
export interface WatchStream {
  /** Closes the stream; never throws. */
  abort(): void;
}

/** A phase as the watch stream spells it; `BOOKMARK` and `ERROR` are not object events. */
export type WatchPhase = 'ADDED' | 'MODIFIED' | 'DELETED' | 'BOOKMARK' | 'ERROR';

/** Called for every frame of the watch stream. */
export type PhaseHandler = (phase: WatchPhase, object: KubeObject) => void;

/** Called once when the stream ends, with the error that ended it when there was one. */
export type CloseHandler = (error?: unknown) => void;

/** The client the adapter drives; `sdk.ts` binds it to `@kubernetes/client-node`. */
export interface KubeClient {
  /** One page of a cluster-wide list. */
  list(resource: WatchedResource, options: ListOptions): Promise<ListPage>;
  /** Opens a watch from `resourceVersion`; resolves once the stream is open. */
  watch(resource: WatchedResource, resourceVersion: string, onPhase: PhaseHandler, onClose: CloseHandler): Promise<WatchStream>;
  /** The `SelfSubjectRulesReview` the agent's start-up self-check reads; optional. */
  review?(): Promise<unknown>;
}

/** Where the connection settings come from. */
export type KubeConfigSource = 'file' | 'in-cluster' | 'default';

/** The connection settings a caller asked for. */
export interface KubeConfigChoice {
  /** Path of an explicit kubeconfig (`--kubeconfig`). */
  readonly kubeconfig?: string | undefined;
}

/**
 * Which configuration a source uses.
 *
 * @param choice - what the caller asked for.
 * @param inPod - whether the process is running with a mounted service account.
 * @returns `file` for an explicit kubeconfig, `in-cluster` inside a pod, `default` otherwise.
 */
export const kubeConfigSource = (choice: KubeConfigChoice, inPod: boolean): KubeConfigSource => {
  if (choice.kubeconfig !== undefined && choice.kubeconfig !== '') return 'file';
  return inPod ? 'in-cluster' : 'default';
};

/** Message-ish text of an error or of a `Status` object, for the two predicates below. */
const textOf = (value: unknown): string => {
  if (value === undefined || value === null) return '';
  if (value instanceof Error) return value.message;
  if (isRecord(value)) {
    return [value.reason, value.message, value.status, value.code]
      .filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')
      .join(' ');
  }
  return String(value);
};

const EXPIRED = /\bexpired\b|\bgone\b|too old resource version|\b410\b/i;
const FORBIDDEN = /\bforbidden\b|\bunauthorized\b|\b401\b|\b403\b/i;

/**
 * Whether a failure means the watch's `resourceVersion` aged out.
 *
 * @param value - the error the stream ended with, or the `Status` frame it sent.
 * @returns `true` when the answer is a fresh list rather than a retry.
 */
export const isExpired = (value: unknown): boolean => !FORBIDDEN.test(textOf(value)) && EXPIRED.test(textOf(value));

/**
 * Whether a failure means the agent is not allowed to read this kind.
 *
 * @param value - the error a list or a watch failed with.
 * @returns `true` when retrying cannot help.
 */
export const isForbidden = (value: unknown): boolean => FORBIDDEN.test(textOf(value));

/**
 * The `Status` frame of a watch stream, as an error the collector can report.
 *
 * @param object - the `Status` object the API server sent in place of an object.
 * @returns an error carrying its message, or its reason when it has no message.
 */
export const statusError = (object: KubeObject): Error => {
  const text = textOf(object);
  return new Error(text === '' ? 'the watch stream ended with a Status carrying no message' : text);
};
