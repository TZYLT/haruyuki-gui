/**
 * The plan-quota section's channel, and the shape both of its directions answer
 * with.
 *
 * ## Why the read is one channel
 *
 * The section asks one question - what does the connected account's plan usage
 * look like - and the answer is either a snapshot, a classified refusal or the
 * news that this build has no route at all. There is nothing to write and
 * nothing to hold: a second read is a second question, so a verb channel would
 * only add a name without adding a distinction.
 *
 * ## Why the reading crosses as the reader's own shape
 *
 * The main process owns the engine call, so it is the one process that can hold
 * a snapshot. It hands the reading over unchanged instead of pre-rendering the
 * page's state: the classification of a refusal is the page's own rule
 * (`quotaStateOfFailure`), and a main process that made that call would be a
 * second place the four states are decided. The renderer narrows the reading
 * again through the shared boundary reader, because a payload that crossed a
 * process boundary is untrusted even when this build produced it.
 *
 * ## Why "no route" is its own arm
 *
 * A shell that has no command client yet cannot answer anything about the
 * account, and that is not a failure of a read: nothing was read. The page's
 * treatment for a capability a host cannot reach is to draw nothing, so this
 * arm exists to let the renderer keep the section hidden instead of inventing a
 * "not connected" sentence from a route that was never taken.
 */

import type { ChatGPTUsageFailure, ChatGPTUsageReading } from "@haruyuki/core";

/**
 * The quota section's one channel.
 *
 * The name is a request channel rather than a frame channel: the answer is one
 * reading, read on demand, and nothing about the account is pushed at a page
 * that has not asked.
 */
export const QUOTA_CHANNELS = {
  read: "bridge:control.quota.read",
} as const;

/**
 * What the page asks for.
 *
 * `forceRefresh` is the retry's only argument: the reader's cache usually saves
 * an engine round trip, but a reader who pressed the page's retry is asking for
 * a new answer rather than a held one. It is optional and strictly boolean, so
 * a request that says nothing is a cached read.
 */
export interface QuotaReadRequest {
  /** Ask the engine to skip its short-lived cache. */
  readonly forceRefresh?: boolean;
}

/**
 * What the main process answers.
 *
 * `reading` is the decoded snapshot - absent figures stay absent, exactly as the
 * engine reported them - and a refusal is the reader's own classified failure,
 * so the page can branch on `code` instead of matching prose. The engine's
 * sentence travels with it for a reader who wants the reason.
 */
export type QuotaReadReply =
  | { readonly ok: true; readonly reading: ChatGPTUsageReading }
  | {
      readonly ok: false;
      readonly kind: "failure";
      readonly failure: ChatGPTUsageFailure;
    }
  | { readonly ok: false; readonly kind: "no-route" };

/**
 * Narrow one request off the wire.
 *
 * A body that is not an object, or a `forceRefresh` that is not a boolean, is
 * refused rather than defaulted: the caller's intent is the whole payload, and
 * guessing it would let a malformed request spend an engine round trip.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the request, or `null` when it is not one this channel accepts
 */
export function readQuotaReadRequest(raw: unknown): QuotaReadRequest | null {
  if (raw === undefined || raw === null) return {};

  if (typeof raw !== "object" || Array.isArray(raw)) return null;

  const forceRefresh = (raw as Record<string, unknown>)["forceRefresh"];

  if (forceRefresh === undefined) return {};
  if (typeof forceRefresh !== "boolean") return null;

  return { forceRefresh };
}
