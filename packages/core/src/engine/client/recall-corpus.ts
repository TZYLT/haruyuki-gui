/**
 * The transcript-index build: `/recall build` over the capability table.
 *
 * ## What this action runs
 *
 * `settings.buildRecallCorpus` rebuilds the lexical sidecars passive recall
 * searches. It is **not** the vector index's build: that one is
 * `settings.buildRecall` (the vector build), it writes an embedding space,
 * and this module never sends it. The two answer different questions, so a
 * caller that wants the transcript index has to name this action.
 *
 * ## Why the answer is the pass summary
 *
 * The engine answers one whole pass in one reply - the counts, the per
 * conversation failures, the elapsed time and whether the budget cut the walk
 * short - and it does not run this pass during an ordinary turn, so there is no
 * progress stream to follow and no receipt to settle. This module therefore
 * returns the summary itself and never re-reads a status the build does not
 * own: a summary that says `timedOut: true` is a fact about the visited slice,
 * not a failure, and the pass is not rolled back, so calling it again is safe.
 *
 * ## Why `success: false` keeps the engine's sentence
 *
 * A refused pass (no local store, a read that threw) is not a decode failure.
 * Its own `error` text is the message, and dropping it would replace the one
 * thing the engine said with a generic sentence. A `true` reply whose summary
 * cannot be read is the opposite case: no value is assumed, and the answer is
 * `malformed-reply`.
 *
 * ## Why the transport pieces are shared with `./recall-settings`
 *
 * Scope binding and command classification are the vector index's too, and they
 * encode rules this capability must not re-decide (one port belongs to one
 * agent; a `not_configured` refusal is a runtime fact). Reusing the sibling's
 * kernel keeps one answer to "what does a refused command mean" across the
 * recall family; only the summary decoder is new here.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import { asRecord, readAmount, readCount, readText } from "./recall-evidence.js";
import type { RecallCommandPort, RecallScope, RecallSettingsResult } from "./recall-settings.js";
import {
  bindScope,
  failure,
  malformedReply,
  mutationRefusal,
  sendCommand,
} from "./recall-settings.js";

/* The pass summary --------------------------------------------------------- */

/** One conversation the pass could not index. */
export interface RecallCorpusBuildFailure {
  /** The conversation the engine keyed the failure on. */
  readonly conversationKey: string;
  /** The engine's own sentence for why this conversation failed. */
  readonly reason: string;
}

/**
 * What the engine reported for one whole pass.
 *
 * The counters are the engine's own and describe the visited slice: a pass that
 * timed out reports only the directories it reached, and one that indexed
 * nothing still answers `indexed: 0` because "nothing to index yet" is a
 * result. `failures` is not collapsed into a failed pass - a partial pass is a
 * partial pass, and each row names the conversation and the reason.
 */
export interface RecallCorpusSummary {
  /** Conversations with a transcript in scope. */
  readonly conversations: number;
  /** Sidecars written or rewritten. */
  readonly indexed: number;
  /** Index records written across those sidecars. */
  readonly records: number;
  /** Conversations skipped because they have no transcript to index. */
  readonly skipped: number;
  /** Conversations whose sidecar could not be written. */
  readonly failures: readonly RecallCorpusBuildFailure[];
  /** Wall-clock duration of the pass, in milliseconds. */
  readonly elapsedMs: number;
  /** The budget ran out before every directory in scope was visited. */
  readonly timedOut: boolean;
}

/** Options for one pass. */
export interface RecallCorpusBuildRequest {
  /**
   * Wall-clock budget for the whole pass, in ms. Omitted (and `0`) means no
   * budget. The budget stops between conversations, so a timed-out pass has
   * always finished the conversation it was on.
   */
  readonly timeoutMs?: number;
}

/** The one action this module carries. */
export interface RecallCorpusActions {
  /** Run one whole-store pass for `scope`. Never rejects. */
  readonly build: (
    scope: RecallScope,
    request?: RecallCorpusBuildRequest,
  ) => Promise<RecallSettingsResult<RecallCorpusSummary>>;
}

/* Decoding ---------------------------------------------------------------- */

/** Decode the failure rows, or `null` when one of them cannot be read. */
function decodeFailures(value: unknown): readonly RecallCorpusBuildFailure[] | null {
  if (!Array.isArray(value)) return null;

  const failures: RecallCorpusBuildFailure[] = [];

  for (const row of value) {
    const record = asRecord(row);
    if (record === null) return null;

    const conversationKey = readText(record["conversationKey"]);
    const reason = readText(record["reason"]);
    if (conversationKey === null || reason === null) return null;

    failures.push({ conversationKey, reason });
  }

  return failures;
}

/**
 * Decode one summary object.
 *
 * Every field is required by the contract, so a missing or malformed one
 * refuses the whole summary instead of producing half a receipt.
 *
 * @param value the raw `summary`
 * @returns the summary, or the refusal
 */
function decodeSummary(value: unknown): RecallSettingsResult<RecallCorpusSummary> {
  const record = asRecord(value);
  if (record === null) return malformedReply("payload");

  const conversations = readCount(record["conversations"]);
  const indexed = readCount(record["indexed"]);
  const records = readCount(record["records"]);
  const skipped = readCount(record["skipped"]);
  const elapsedMs = readAmount(record["elapsedMs"]);
  const timedOut = record["timedOut"];
  const failures = decodeFailures(record["failures"]);

  if (
    conversations === null ||
    indexed === null ||
    records === null ||
    skipped === null ||
    elapsedMs === null ||
    typeof timedOut !== "boolean" ||
    failures === null
  ) {
    return malformedReply("payload");
  }

  return {
    ok: true,
    value: { conversations, indexed, records, skipped, failures, elapsedMs, timedOut },
  };
}

/**
 * Decode the answer to one build request.
 *
 * A `success: false` reply keeps the engine's own sentence; a `true` reply whose
 * summary cannot be read is `malformed-reply`, with no value assumed.
 *
 * @param data the command answer body
 * @returns the summary, or the failure
 */
export function decodeRecallCorpusBuildReply(
  data: unknown,
): RecallSettingsResult<RecallCorpusSummary> {
  const record = asRecord(data);
  if (record === null) return malformedReply("payload");

  const success = record["success"];
  if (typeof success !== "boolean") return malformedReply("payload");

  if (!success) {
    return {
      ok: false,
      error: mutationRefusal(
        readText(record["error"]),
        "the engine declined to build the transcript index",
      ),
    };
  }

  return decodeSummary(record["summary"]);
}

/* Caller values ----------------------------------------------------------- */

/**
 * Resolve the caller's budget.
 *
 * An omitted budget is sent as an omitted field, never as the engine's default
 * spelled out here; a value that is not a non-negative whole number of
 * milliseconds is refused before the send.
 *
 * @param request the caller's request
 * @returns the budget to send (or `undefined` to omit), or the refusal
 */
function resolveTimeout(request: unknown): RecallSettingsResult<number | undefined> {
  if (request === undefined || request === null) return { ok: true, value: undefined };

  const record = asRecord(request);
  if (record === null) {
    return {
      ok: false,
      error: failure("invalid-input", "the transcript index build request must be an object"),
    };
  }

  const raw = record["timeoutMs"];
  if (raw === undefined || raw === null) return { ok: true, value: undefined };

  if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 0) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        "the transcript index build budget must be a non-negative whole number of milliseconds",
      ),
    };
  }

  return { ok: true, value: raw };
}

/* The factory ------------------------------------------------------------- */

/**
 * Build the transcript-index action over one scoped channel.
 *
 * The returned object keeps no state: the port is the only thing it captures,
 * so a second call is a second pass and nothing is cached between them.
 *
 * @param port the engine client surface (or a shell adapter) for one agent
 * @returns the action covering `settings.buildRecallCorpus`
 */
export function createRecallCorpus(port: RecallCommandPort): RecallCorpusActions {
  return {
    async build(scope, request) {
      const timeout = resolveTimeout(request);
      if (!timeout.ok) return timeout;

      const bound = bindScope(port, scope);
      if (!bound.ok) return { ok: false, error: bound.error };

      const body: CapabilityInput<"settings.buildRecallCorpus"> =
        timeout.value === undefined ? {} : { timeout_ms: timeout.value };
      const outcome = await sendCommand(port, {
        capability: "settings.buildRecallCorpus",
        body,
        runtime: bound.runtime,
      });

      return outcome.ok
        ? decodeRecallCorpusBuildReply(outcome.data)
        : { ok: false, error: outcome.error };
    },
  };
}
