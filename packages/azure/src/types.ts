// SPDX-License-Identifier: MIT

/**
 * Wire shapes of the Azure Resource Graph REST API, and the two ports this
 * package talks to the customer's Azure through.
 *
 * The package depends on **no Azure SDK**. It speaks the ARG REST contract
 * directly for one reason: the throttling budget of `quota.ts` lives in
 * response *headers*, and every SDK layer between the client and the socket is
 * a layer that can swallow them. A `TokenCredential` from `@azure/identity` —
 * or anything else with a `getToken` of the same shape — satisfies
 * {@link AzureCredential} structurally, so an operator still authenticates the
 * ordinary way.
 */

/** One row as ARG projects it; `properties` is whatever the resource provider returned. */
export interface ArgRow {
  /** ARM id, as ARG spells it. */
  readonly id: string;
  readonly name: string;
  /** ARM type, lower-cased by ARG. */
  readonly type: string;
  readonly location?: string;
  readonly zones?: readonly string[] | null;
  readonly subscriptionId?: string;
  readonly resourceGroup?: string | null;
  readonly managedBy?: string | null;
  readonly kind?: string | null;
  readonly sku?: Readonly<Record<string, unknown>> | null;
  readonly tags?: Readonly<Record<string, string>> | null;
  readonly properties?: Readonly<Record<string, unknown>> | null;
  readonly identity?: Readonly<Record<string, unknown>> | null;
}

/** Body of one ARG response page. */
export interface ArgPage {
  /** Rows of this page. */
  readonly data: readonly ArgRow[];
  /** Rows matched by the whole query, across every page. */
  readonly totalRecords?: number;
  /** Rows on this page. */
  readonly count?: number;
  /** `true` when ARG itself cut the result short. */
  readonly resultTruncated?: string;
  /** Opaque cursor of the next page; absent on the last one. */
  readonly $skipToken?: string;
}

/** A request this package makes to ARG. */
export interface ArgRequest {
  /** The KQL text. */
  readonly query: string;
  /** Subscriptions to scope the query to; never more than {@link SUBSCRIPTION_BATCH}. */
  readonly subscriptions: readonly string[];
  /** Page size; always the ARG maximum. */
  readonly top: number;
  /** Cursor of the page being asked for, when continuing. */
  readonly skipToken?: string;
}

/** A response as the transport observed it, headers included. */
export interface ArgResponse {
  readonly status: number;
  /** Response headers — the throttling budget lives here, not in the body. */
  readonly headers: Headers;
  /** Parsed JSON body; `undefined` for an error with no body. */
  readonly body?: unknown;
}

/**
 * The port the client makes its calls through.
 *
 * It exists so every test in this package runs against recorded fixtures: there
 * is no code path in which a test can reach Azure.
 */
export type ArgTransport = (request: ArgRequest) => Promise<ArgResponse>;

/** An OAuth token as `@azure/identity` returns one. */
export interface AzureAccessToken {
  readonly token: string;
  /** Expiry, milliseconds since the epoch. */
  readonly expiresOnTimestamp: number;
}

/** Structural subset of `@azure/identity`'s `TokenCredential` this package needs. */
export interface AzureCredential {
  getToken(scopes: string | string[]): Promise<AzureAccessToken | null>;
}

/** Pause used between pages; injected so tests never actually sleep. */
export type Sleep = (ms: number) => Promise<void>;
