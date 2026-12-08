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

import type {
  UsageCostBreakdown,
  UsageCounterReading,
  UsageHourlyBucket,
  UsageSnapshot,
} from "./usage-presentation.js";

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

/** An optional counter, returning `undefined` when absent or invalid. */
function optionalAmountOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

/**
 * The per-bucket USD breakdown a reading carried, or `null` when unpriced/malformed.
 */
function costSplitOf(value: unknown): UsageCostBreakdown | null {
  const split = recordOf(value);

  if (split === null) return null;

  const total = amountOf(split["total"]);
  if (total === null || total <= 0) return null;

  return {
    input: amountOf(split["input"]) ?? 0,
    cacheRead: amountOf(split["cacheRead"]) ?? 0,
    cacheWrite: amountOf(split["cacheWrite"]) ?? 0,
    output: amountOf(split["output"]) ?? 0,
    total,
  };
}

/**
 * Parse the sparse per-hour buckets emitted by `usage.aggregate`.
 */
function readHourlyBuckets(rawBuckets: unknown): readonly UsageHourlyBucket[] {
  if (!Array.isArray(rawBuckets)) return [];

  const buckets: UsageHourlyBucket[] = [];
  for (const item of rawBuckets) {
    const entry = recordOf(item);
    if (entry === null) continue;

    const tsHour = entry["tsHour"];
    if (typeof tsHour !== "string" || tsHour.length < 10) continue;

    const prompt = amountOf(entry["prompt"]);
    const cachedInput = amountOf(entry["cachedInput"]);
    const cacheWrite = amountOf(entry["cacheWrite"]);
    const completion = amountOf(entry["completion"]);
    if (prompt === null || cachedInput === null || cacheWrite === null || completion === null) {
      continue;
    }

    buckets.push({
      tsHour,
      turns: amountOf(entry["turns"]) ?? 0,
      steps: amountOf(entry["steps"]) ?? 0,
      prompt,
      cachedInput,
      cacheWrite,
      completion,
      reasoning: amountOf(entry["reasoning"]) ?? 0,
      wallMs: amountOf(entry["wallMs"]) ?? 0,
      apiMs: amountOf(entry["apiMs"]) ?? 0,
      cost: costSplitOf(entry["cost"]),
    });
  }

  return buckets;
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

  if (reading === null || totals === null) return null;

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

  const costSplit = costSplitOf(totals["cost"]);
  const turns = optionalAmountOf(totals["turns"]);
  const steps = optionalAmountOf(totals["steps"]);
  const wallMs = optionalAmountOf(totals["wallMs"]);
  const apiMs = optionalAmountOf(totals["apiMs"]);

  const counters: UsageCounterReading = {
    prompt,
    cachedInput,
    cacheWrite,
    completion,
    reasoning,
    // Cost is read but never required: see the module note.
    cost: costSplit === null ? null : costSplit.total,
    ...(turns !== undefined ? { turns } : {}),
    ...(steps !== undefined ? { steps } : {}),
    ...(wallMs !== undefined ? { wallMs } : {}),
    ...(apiMs !== undefined ? { apiMs } : {}),
    ...(costSplit !== null ? { costBreakdown: costSplit } : {}),
  };

  const hourlyBuckets = readHourlyBuckets(reading["buckets"]);

  return hourlyBuckets.length > 0
    ? { status: "read", agentId, totals: counters, hourlyBuckets }
    : { status: "read", agentId, totals: counters };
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
