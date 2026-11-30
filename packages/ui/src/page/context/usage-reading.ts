/**
 * The usage reading as a shell receives it, narrowed for the page.
 *
 * ## Why this is shared
 *
 * A read crosses a process boundary as JSON and is narrowed at that boundary
 * before the page sees it. Both shells narrow the same payload: the desktop's
 * renderer receives the held state over its bridge, the editor panel receives it
 * from the extension host's action answer. The payload is the same three-state
 * union from the engine (nothing read, a failed read, a read), so the check
 * belongs here rather than twice in two shells -- a field one shell accepted and
 * the other refused would be two readings of one answer.
 *
 * ## Why a payload it cannot narrow is `null`
 *
 * The caller's only honest options are "no reading" and "a reading". This module
 * owns the first line and refuses to invent a second: a payload with a missing
 * counter is `null`, never a zeroed reading, because `read` is the only arm that
 * carries a number and every number in it came across. What a shell then draws
 * for that absence is the shell's decision, and the desktop's is documented
 * where its store lives.
 *
 * ## Why the cost split is flattened, and only when positive
 *
 * The engine omits the split when it has no price for the model, and a reading
 * it priced at nothing arrives as zero. Both mean "no cost row" rather than
 * "free": the page draws a row only from a figure it was given, and a `$ 0.00`
 * would be a stronger claim than the omission. The token figures are the reason
 * the section exists, so a split the transport mangled becomes `null` instead of
 * taking the whole reading down with it.
 */

import type { UsageCounterReading, UsageSnapshot } from "./usage-presentation.js";

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A reported counter, or `null`: zero is a measurement, a negative is not. */
function amountOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The money estimate a reading carried, or `null`.
 *
 * @param value the raw `totals.cost` member
 * @returns the total to draw, or `null`
 */
function costOf(value: unknown): number | null {
  const split = recordOf(value);

  if (split === null) return null;

  const total = amountOf(split["total"]);

  return total !== null && total > 0 ? total : null;
}

/**
 * Narrow one reading as a shell received it.
 *
 * The reading has already been decoded once on the side that asked the engine,
 * so this is a shape check at the process boundary rather than a second parse.
 *
 * @param value the untrusted state payload
 * @returns the snapshot, or `null` when the payload is not one
 */
export function readUsageSnapshot(value: unknown): UsageSnapshot | null {
  const state = recordOf(value);

  if (state === null) return null;

  const agentId = state["agentId"];

  if (typeof agentId !== "string" || agentId === "") return null;

  const status = state["status"];

  if (status === "never-read") return { status: "never-read", agentId };

  if (status === "failed") {
    const failure = recordOf(state["failure"]);
    const message = failure?.["message"];

    return typeof message === "string" && message !== ""
      ? { status: "failed", agentId, message }
      : null;
  }

  if (status !== "read") return null;

  const reading = recordOf(state["reading"]);
  const totals = reading === null ? null : recordOf(reading["totals"]);

  if (totals === null) return null;

  const prompt = amountOf(totals["prompt"]);
  const cachedInput = amountOf(totals["cachedInput"]);
  const cacheWrite = amountOf(totals["cacheWrite"]);
  const completion = amountOf(totals["completion"]);
  const reasoning = amountOf(totals["reasoning"]);

  if (
    prompt === null ||
    cachedInput === null ||
    cacheWrite === null ||
    completion === null ||
    reasoning === null
  ) {
    return null;
  }

  const counters: UsageCounterReading = {
    prompt,
    cachedInput,
    cacheWrite,
    completion,
    reasoning,
    // Cost is read but never required: see the module note.
    cost: costOf(totals["cost"]),
  };

  return { status: "read", agentId, totals: counters };
}

/**
 * Read one answer that wrapped a state.
 *
 * The desktop's bridge answers `{ ok, state }`, and the editor's action answer
 * carries that same shape as its value, so the reply reader is shared too.
 *
 * @param value the untrusted reply
 * @param agentId the agent the caller asked about
 * @returns the snapshot, or `null` when the reply is a refusal or names another agent
 */
export function readUsageReply(value: unknown, agentId: string): UsageSnapshot | null {
  const reply = recordOf(value);

  if (reply === null || reply["ok"] !== true) return null;

  const snapshot = readUsageSnapshot(reply["state"]);

  return snapshot !== null && snapshot.agentId === agentId ? snapshot : null;
}
