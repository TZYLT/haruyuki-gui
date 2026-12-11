/**
 * The panel's plan-quota family, in the one place the extension host states it.
 *
 * ## Why the host states the wire
 *
 * The document and the extension host are two bundles, and this shell's other
 * page channels each declare the family they answer rather than importing the
 * document's module. The shapes below are therefore the host's statement of the
 * same wire, and the webview's reader is the panel's; a change to one without the
 * other is caught by the tests on both sides, which carry the same messages.
 *
 * ## Why an answer names its request
 *
 * A document can have a second read in flight before the host owes it the first
 * answer - a reader who pressed reload, a tab that was reopened. An answer for
 * any id but the one now being waited for is not news about the account, so the
 * document drops it rather than painting it.
 *
 * ## Why the answer is the reader's shape
 *
 * The four states the page draws are decided by the page's own rule
 * (`quotaStateOfFailure`), which lives in the renderer package. The host
 * therefore forwards the reading or the classified failure and states nothing
 * about the account itself; a host that pre-rendered "not connected" would be a
 * second place that decision is made.
 */

import type { ChatGPTUsageFailure, ChatGPTUsageReading } from "@haruyuki/core";

/** The kind a document posts to ask for the account's plan usage. */
export const QUOTA_REQUEST_KIND = "context.quota.request" as const;

/** The kind the host posts back, under the request's own id. */
export const QUOTA_RESULT_KIND = "context.quota.result" as const;

/** Webview to host: one plan-usage read, named so its answer can be matched. */
export interface QuotaPanelRequest {
  readonly kind: typeof QUOTA_REQUEST_KIND;
  /** The document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** Ask the engine to skip its short-lived cache; absent means a cached read. */
  readonly forceRefresh?: boolean;
}

/** What one read produced: a snapshot, a classified failure, or no route at all. */
export type QuotaPanelAnswer =
  | { readonly ok: true; readonly reading: ChatGPTUsageReading }
  | {
      readonly ok: false;
      readonly kind: "failure";
      readonly failure: ChatGPTUsageFailure;
    }
  | { readonly ok: false; readonly kind: "no-route" };

/** Host to webview: the answer to one named read. */
export interface QuotaResultMessage {
  readonly kind: typeof QUOTA_RESULT_KIND;
  readonly requestId: string;
  readonly answer: QuotaPanelAnswer;
}

/**
 * Read one request off the document's message.
 *
 * A message of another family is ignored, and one that names no usable request id
 * is dropped: there would be nobody to answer, and guessing an id would settle a
 * question the page is no longer asking.
 *
 * @param raw whatever reached the panel's inbound subscription
 * @returns the request, or `null` when this direction does not own the message
 */
export function readQuotaPanelRequest(raw: unknown): QuotaPanelRequest | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== QUOTA_REQUEST_KIND) return null;

  const requestId = record["requestId"];
  const forceRefresh = record["forceRefresh"];

  if (typeof requestId !== "string" || requestId === "") return null;
  if (forceRefresh !== undefined && typeof forceRefresh !== "boolean") return null;

  return {
    kind: QUOTA_REQUEST_KIND,
    requestId,
    ...(forceRefresh === undefined ? {} : { forceRefresh }),
  };
}

/**
 * The answer to one request, in the envelope the document correlates by.
 *
 * @param requestId the id the ask named
 * @param answer what the read produced
 * @returns the message to post
 */
export function quotaResultMessage(
  requestId: string,
  answer: QuotaPanelAnswer,
): QuotaResultMessage {
  return { kind: QUOTA_RESULT_KIND, requestId, answer };
}
