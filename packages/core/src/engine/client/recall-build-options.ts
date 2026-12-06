/**
 * The one build option the engine's wire carries beyond the signed contract.
 *
 * Why this is a module of its own
 *   Two build actions in this package map the same request option onto the same
 *   wire field: the lifecycle action in `recall-settings.ts` and the data-plane
 *   action in `recall-actions.ts`. One reader and one body builder keep the two
 *   from disagreeing about when the field travels, and the larger of the two
 *   modules has no line budget for a second copy.
 *
 * Why the field is typed here rather than imported
 *   The contract's `settings.buildRecall` input declares `mode` alone, while the
 *   engine command behind the capability has always declared an optional
 *   `keep_after_exit`. The protocol package is the frozen side of that
 *   disagreement, so the extra field is stated explicitly at the one place that
 *   writes it instead of widening a shared type.
 *
 * What "strict" means for this option
 *   Only an explicit `true` writes the field. `undefined`, `null` and `false` all
 *   keep the engine's own default and write nothing, because restating a default
 *   is a claim this client cannot support. Any other value is a refusal before
 *   the send, named as a request error and never echoed back.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

/** The body one build sends: the contract's fields plus the detach opt-in. */
export type RecallBuildBody = CapabilityInput<"settings.buildRecall"> & {
  readonly keep_after_exit?: true;
};

/** What one request asked for, read strictly enough to place in a body. */
export type RecallKeepRead =
  | { readonly ok: true; readonly value: true | null }
  | { readonly ok: false; readonly detail: string };

/** The request shape this reader accepts, in product rather than wire terms. */
export interface RecallKeepRequest {
  /** The caller's opt-in, unvalidated: this is the boundary that judges it. */
  readonly keepAfterExit?: unknown;
}

/**
 * Read one request's detach option.
 *
 * @param request the caller's build request, possibly absent
 * @returns the value to write, `null` for "write nothing", or a refusal
 */
export function readKeepAfterExit(request: RecallKeepRequest | undefined): RecallKeepRead {
  const raw = request?.keepAfterExit;

  if (raw === undefined || raw === null || raw === false) return { ok: true, value: null };
  if (raw === true) return { ok: true, value: true };

  return { ok: false, detail: "the keep-after-exit option takes a boolean" };
}

/** One build body, or the refusal that stops the send. */
export type RecallBuildBodyRead =
  | { readonly ok: true; readonly value: RecallBuildBody }
  | { readonly ok: false; readonly detail: string };

/**
 * Build the one body a recall build sends.
 *
 * @param mode the mode the request resolved to
 * @param request the caller's build request, possibly absent
 * @returns the body, or the refusal that stops the send
 */
export function recallBuildBody(
  mode: "incremental" | "full",
  request: RecallKeepRequest | undefined,
): RecallBuildBodyRead {
  const keep = readKeepAfterExit(request);
  if (!keep.ok) return keep;

  return {
    ok: true,
    value: { mode, ...(keep.value === true ? { keep_after_exit: true } : {}) },
  };
}
