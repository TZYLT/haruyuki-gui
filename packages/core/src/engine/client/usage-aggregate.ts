/**
 * The usage aggregate read: one ledger roll-up, per hour and per run.
 *
 * ## What the receipt carries, and what it does not
 *
 * `usage.aggregate` answers with three members and nothing else:
 *
 * - `totals` - one roll-up over every ledger row the filters matched;
 * - `runs` - one entry per selected run; empty when no run is selected (a read
 *   narrowed by `run_id` answers exactly one, and that run may be all zeros);
 * - `buckets` - one entry per **hour**, keyed by the engine's own `tsHour`
 *   (`YYYY-MM-DDTHH`, no minutes, no zone).
 *
 * The two breakdowns are different cuts of the same rows and neither is a
 * fallback for the other, so the reading keeps them apart. A response may carry
 * both, either, or neither: an empty `buckets` is what a range with no recorded
 * turns looks like, and it is a successful read rather than a failure.
 *
 * ## Zero is a number, not a missing value
 *
 * A read taken before anything was recorded - or after a run that spent nothing -
 * comes back with zeros throughout: `turns` and `prompt` at `0`, every cost
 * bucket at `0`, `wallMs` and `apiMs` at whatever the turn spent. Every one of
 * those is a reported value, so this module passes them through unchanged and
 * never treats an all-zero receipt as "no data". What it will not do is invent a
 * number for a counter the receipt did not carry: an absent counter is `null`
 * here (see {@link UsageAggregateTotalsReading}), which is a different statement
 * from `0`.
 *
 * ## The counters the contract declares beyond the receipt
 *
 * The contract's transcribed `UsageAggregateTotals` also lists `cachedInput`,
 * `cacheWrite`, `completion`, `reasoning` and `steps`. Every receipt recorded so
 * far carries the per-token counters and the cost split, and none of those five,
 * so this surface reports them as nullable rather than filling zeros that would
 * read as measurements. When the engine does send one, it is read.
 *
 * ## Unscoped, and why the agent is in the body
 *
 * The capability is unscoped on the wire: the engine filters by the `agent_id`
 * the body names, not by the connection the request arrived on. So the request
 * here carries no `runtime`, and this module refuses a request without an agent
 * long before it sends one - a read with no agent would not be "all agents", it
 * would be a request the engine cannot answer.
 *
 * ## Bounded by construction
 *
 * Every request carries the capability family's ceiling from the timeout table
 * instead of inheriting the channel's default, the filters are length-bounded
 * before they are forwarded, and nothing is cached: two reads are two questions,
 * and a later read cannot be answered by an earlier one.
 *
 * No wire id appears below. The module names the capability and the send path
 * resolves the frame.
 */

import type { CapabilityInput, CapabilityName, CapabilityOutput } from "@haruyuki/protocol";

import type { EngineClientError, EngineClientErrorCode } from "./errors.js";
import { defaultTimeoutMs } from "./timeouts.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The one capability this module reads. */
const USAGE_AGGREGATE = "usage.aggregate" satisfies CapabilityName;

/**
 * Longest agent, run or session id this module forwards.
 *
 * Ids are opaque to this build; the bound exists so a truncated or hostile value
 * cannot ride along on a request, not because the engine publishes a length.
 */
export const USAGE_AGGREGATE_MAX_ID_CHARS = 256;

/**
 * Longest `from` / `to` bound this module forwards.
 *
 * The bound is opaque here - the engine defines its accepted forms - and 64
 * characters is room for an ISO 8601 instant with a zone and an offset. Parsing
 * it would invent a rule the contract never stated, so it is only bounded.
 */
export const USAGE_AGGREGATE_MAX_BOUND_CHARS = 64;

/**
 * Longest hour key accepted in a bucket.
 *
 * The recorded key is thirteen characters (`YYYY-MM-DDTHH`); the ceiling is
 * generous so a future key with seconds still decodes, while a runaway string
 * does not become a table cell.
 */
export const USAGE_AGGREGATE_MAX_HOUR_CHARS = 32;

/* ------------------------------------------------------------------------- */
/* What the caller reads                                                     */
/* ------------------------------------------------------------------------- */

/** The reply row this module decodes, taken from the contract rather than restated. */
type AggregateReply = CapabilityOutput<"usage.aggregate">;

/** The cost split, taken from the contract row. */
type CostSplit = AggregateReply["totals"]["cost"];

/** One hourly bucket, taken from the contract row. */
export type UsageAggregateHourBucket = AggregateReply["buckets"][number];

/**
 * One roll-up over ledger rows.
 *
 * The five counters the receipt carries are required: a reply missing one of them
 * is not an aggregate this module can show. The five the contract names but no
 * recorded receipt has sent are `null` unless the engine sends them, because
 * `null` says "not reported" and `0` would claim a measurement.
 */
export interface UsageAggregateTotalsReading {
  /** Turns counted in the rows that matched. */
  readonly turns: number;
  /** Prompt tokens those turns spent. */
  readonly prompt: number;
  /** Wall-clock milliseconds the turns took. */
  readonly wallMs: number;
  /** Milliseconds spent waiting on the model API. */
  readonly apiMs: number;
  /** The four billed buckets and their sum, as the engine reported them. */
  readonly cost: CostSplit;
  /** Declared by the contract, absent from every recorded receipt. */
  readonly cachedInput: number | null;
  /** Declared by the contract, absent from every recorded receipt. */
  readonly cacheWrite: number | null;
  /** Declared by the contract, absent from every recorded receipt. */
  readonly completion: number | null;
  /** Declared by the contract, absent from every recorded receipt. */
  readonly reasoning: number | null;
  /** Declared by the contract, absent from every recorded receipt. */
  readonly steps: number | null;
}

/**
 * One run's roll-up.
 *
 * The run element was only ever observed as an empty array or as a single
 * all-zero entry, so the members that were not seen are nullable instead of being
 * guessed: `runId` when the entry names no readable id, `totals` when it carries
 * no readable roll-up. `outcomes` is whatever tokens the entry listed, in the
 * engine's order; an entry that lists none gets an empty array.
 */
export interface UsageAggregateRunReading {
  /** The run's id, or `null` when the entry named none. */
  readonly runId: string | null;
  /** The run's own counters, or `null` when the entry carried no readable ones. */
  readonly totals: UsageAggregateTotalsReading | null;
  /** The outcome tokens the entry listed, verbatim. */
  readonly outcomes: readonly string[];
}

/** One decoded aggregate: the totals, per run and per hour. */
export interface UsageAggregateReading {
  /** The roll-up over every row the filters matched. */
  readonly totals: UsageAggregateTotalsReading;
  /** One entry per selected run; empty when no run was selected. */
  readonly runs: readonly UsageAggregateRunReading[];
  /** One entry per hour, oldest first; empty when no row matched. */
  readonly buckets: readonly UsageAggregateHourBucket[];
}

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * This module's own refusals, plus the engine client's codes unchanged.
 *
 * A read either has an aggregate or is told why not; the engine's own code is
 * already the most precise thing a caller can branch on, so it is passed through
 * rather than flattened into one.
 */
export const USAGE_AGGREGATE_FAILURE_CODES = [
  /** The request named no agent, or a filter that cannot be forwarded. */
  "invalid-request",
  /** The reply arrived but this build could not read it. */
  "unreadable-answer",
  /** The reply carried an explicit refusal from the engine's dispatcher. */
  "refused",
] as const;

/** One classification a caller can branch on. */
export type UsageAggregateFailureCode =
  (typeof USAGE_AGGREGATE_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed read.
 *
 * `code` is the only branch key. `message` is a sentence for a reader: the
 * engine's own when it wrote one - already redacted by the channel, which is
 * where tokens are scrubbed - and this module's account otherwise.
 */
export interface UsageAggregateFailure {
  readonly code: UsageAggregateFailureCode;
  readonly message: string;
}

/** Every read answers with this union; a failure is never a throw. */
export type UsageAggregateSettled =
  | { readonly ok: true; readonly value: UsageAggregateReading }
  | { readonly ok: false; readonly failure: UsageAggregateFailure };

/** Why a reply could not be decoded. */
export type UsageAggregateDecodeProblem = "payload" | "totals" | "runs" | "buckets";

/** A decode either produced a reading or names the member it could not read. */
export type UsageAggregateDecoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: UsageAggregateDecodeProblem };

/* ------------------------------------------------------------------------- */
/* Ports and requests                                                        */
/* ------------------------------------------------------------------------- */

/**
 * What this module needs from its owner.
 *
 * Structural on purpose: the frozen `Channel`'s `send` satisfies it, and so does
 * a test double that records what it was asked. The capability is unscoped, so
 * there is no agent to bind at construction time - the agent travels in the body.
 */
export interface UsageAggregatePorts {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** One read, in product terms rather than wire terms. */
export interface UsageAggregateReadRequest {
  /** The agent whose ledger rows are asked about. Never empty. */
  readonly agentId: string;
  /** Lower time bound, forwarded unparsed when given. */
  readonly from?: string;
  /** Narrow the read to one run. Forwarded as the engine's `run_id`. */
  readonly runId?: string;
  /** Narrow the read to one session. Forwarded as the engine's `session_id`. */
  readonly sessionId?: string;
  /** Upper time bound, forwarded unparsed when given. */
  readonly to?: string;
}

/** The one action a usage surface mounts. */
export interface UsageAggregateReader {
  /** Read the aggregate for one agent. Never rejects for a foreseeable refusal. */
  readonly read: (request: UsageAggregateReadRequest) => Promise<UsageAggregateSettled>;
}

/**
 * The one request this module builds.
 *
 * The body is typed by the capability row, so a field this build does not know
 * cannot be sent, and the budget is the family's own ceiling rather than the
 * channel default.
 *
 * @param body the typed request body
 * @returns the request to send
 */
function aggregateRequest(body: CapabilityInput<"usage.aggregate">): CommandRequest {
  return {
    capability: USAGE_AGGREGATE,
    body: { ...body },
    timeoutMs: defaultTimeoutMs(USAGE_AGGREGATE),
  };
}

/* ------------------------------------------------------------------------- */
/* Reading a reply                                                           */
/* ------------------------------------------------------------------------- */

/**
 * A plain record, or `null`.
 *
 * A reply is untrusted data: an array, a primitive or an object whose members are
 * not there is one unreadable answer, never a crash in the caller.
 *
 * @param value the value to narrow
 * @returns the record, or `null`
 */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A non-empty string of at most `max` characters, or `null`.
 *
 * Whitespace-only values are refused: an id made of spaces is a missing id with
 * a different spelling, and forwarding it would ask the engine about nothing.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * A reported counter, or `null`.
 *
 * Finiteness and sign are the whole rule: `0` is a measurement and is kept, while
 * a string, a negative number or `NaN` cannot be shown as one. Counts are not
 * forced to integers, because rounding a number the engine sent would report a
 * value it did not.
 *
 * @param value the value to read
 * @returns the number, or `null`
 */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * A counter the contract declares but a receipt may not carry.
 *
 * @param value the member as sent
 * @returns the number when readable, `null` when absent or unreadable
 */
function readOptionalAmount(value: unknown): number | null {
  return value === undefined ? null : readAmount(value);
}

/**
 * The four billed buckets and their total.
 *
 * All five are required: a cost split missing a member would let a caller draw a
 * total it cannot check, so an incomplete split refuses the roll-up it belongs
 * to rather than being filled in.
 *
 * @param value the raw `cost` member
 * @returns the split, or `null`
 */
function readCost(value: unknown): CostSplit | null {
  const cost = readRecord(value);

  if (cost === null) {
    return null;
  }

  const input = readAmount(cost["input"]);
  const cacheRead = readAmount(cost["cacheRead"]);
  const cacheWrite = readAmount(cost["cacheWrite"]);
  const output = readAmount(cost["output"]);
  const total = readAmount(cost["total"]);

  if (
    input === null ||
    cacheRead === null ||
    cacheWrite === null ||
    output === null ||
    total === null
  ) {
    return null;
  }

  return { input, cacheRead, cacheWrite, output, total };
}

/**
 * One roll-up.
 *
 * @param value the raw `totals` member, or a run's own `totals`
 * @returns the reading, or `null` when a required counter is unreadable
 */
function readTotals(value: unknown): UsageAggregateTotalsReading | null {
  const totals = readRecord(value);

  if (totals === null) {
    return null;
  }

  const turns = readAmount(totals["turns"]);
  const prompt = readAmount(totals["prompt"]);
  const wallMs = readAmount(totals["wallMs"]);
  const apiMs = readAmount(totals["apiMs"]);
  const cost = readCost(totals["cost"]);

  if (turns === null || prompt === null || wallMs === null || apiMs === null || cost === null) {
    return null;
  }

  return {
    turns,
    prompt,
    wallMs,
    apiMs,
    cost,
    cachedInput: readOptionalAmount(totals["cachedInput"]),
    cacheWrite: readOptionalAmount(totals["cacheWrite"]),
    completion: readOptionalAmount(totals["completion"]),
    reasoning: readOptionalAmount(totals["reasoning"]),
    steps: readOptionalAmount(totals["steps"]),
  };
}

/**
 * The outcome tokens one run listed.
 *
 * @param value the raw `outcomes` member
 * @returns the tokens in the engine's order; empty when the member is not a list
 */
function readOutcomes(value: unknown): readonly string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  return value.filter((outcome): outcome is string => typeof outcome === "string");
}

/**
 * One run entry.
 *
 * Both spellings of the run id are read: the contract's row calls it `runId`, and
 * a reply that carried the snake_case form is read rather than thrown away. A run
 * with no readable id is still a run - it carries counters the caller asked for -
 * so the id is `null` and the entry is kept.
 *
 * @param value the raw element
 * @returns the reading, or `null` when the element is not a record at all
 */
function readRun(value: unknown): UsageAggregateRunReading | null {
  const run = readRecord(value);

  if (run === null) {
    return null;
  }

  return {
    runId:
      readText(run["runId"], USAGE_AGGREGATE_MAX_ID_CHARS) ??
      readText(run["run_id"], USAGE_AGGREGATE_MAX_ID_CHARS),
    totals: readTotals(run["totals"]),
    outcomes: readOutcomes(run["outcomes"]),
  };
}

/**
 * One hourly bucket.
 *
 * @param value the raw element
 * @returns the bucket, or `null` when the hour key or a counter is unreadable
 */
function readBucket(value: unknown): UsageAggregateHourBucket | null {
  const bucket = readRecord(value);

  if (bucket === null) {
    return null;
  }

  const tsHour = readText(bucket["tsHour"], USAGE_AGGREGATE_MAX_HOUR_CHARS);
  const turns = readAmount(bucket["turns"]);
  const prompt = readAmount(bucket["prompt"]);
  const wallMs = readAmount(bucket["wallMs"]);
  const apiMs = readAmount(bucket["apiMs"]);
  const cost = readCost(bucket["cost"]);

  if (
    tsHour === null ||
    turns === null ||
    prompt === null ||
    wallMs === null ||
    apiMs === null ||
    cost === null
  ) {
    return null;
  }

  return { tsHour, turns, prompt, wallMs, apiMs, cost };
}

/**
 * Decode one aggregate reply.
 *
 * `data` is the payload the channel hands back - the frame minus its envelope
 * fields, so `{ totals, runs, buckets }`. A caller that passes the whole frame
 * still decodes: the members this module reads are the same either way.
 *
 * Each member is required and is checked as a whole. A partially readable answer
 * is refused instead of being trimmed down: an hourly bucket dropped from the
 * list would read as complete while being wrong for exactly the hours the caller
 * asked about.
 *
 * @param data the reply payload as sent
 * @returns the reading, or the member that could not be read
 */
export function decodeUsageAggregate(data: unknown): UsageAggregateDecoded<UsageAggregateReading> {
  try {
    const reply = readRecord(data);

    if (reply === null) {
      return { ok: false, problem: "payload" };
    }

    const totals = readTotals(reply["totals"]);

    if (totals === null) {
      return { ok: false, problem: "totals" };
    }

    const rawRuns = reply["runs"];

    if (!Array.isArray(rawRuns)) {
      return { ok: false, problem: "runs" };
    }

    const runs: UsageAggregateRunReading[] = [];

    for (const raw of rawRuns) {
      const run = readRun(raw);

      if (run === null) {
        return { ok: false, problem: "runs" };
      }

      runs.push(run);
    }

    const rawBuckets = reply["buckets"];

    if (!Array.isArray(rawBuckets)) {
      return { ok: false, problem: "buckets" };
    }

    const buckets: UsageAggregateHourBucket[] = [];

    for (const raw of rawBuckets) {
      const bucket = readBucket(raw);

      if (bucket === null) {
        return { ok: false, problem: "buckets" };
      }

      buckets.push(bucket);
    }

    return { ok: true, value: { totals, runs, buckets } };
  } catch {
    // A member behind a throwing accessor is unreadable data, not a crash here.
    return { ok: false, problem: "payload" };
  }
}

/* ------------------------------------------------------------------------- */
/* The reader                                                                */
/* ------------------------------------------------------------------------- */

/** A sentence for a request this module will not forward. */
const INVALID_REQUEST = "The read needs an agent id, and the filters cannot be empty.";

/** A sentence for a reply this build could not read. */
const UNREADABLE_ANSWER = "The engine's usage aggregate could not be read.";

/** A sentence for a reply that refused the read in its own payload. */
const REFUSED_ANSWER = "The engine refused the usage aggregate read.";

/** One failure, from an engine client error: the engine's own words when it wrote any. */
function engineFailure(error: EngineClientError): UsageAggregateFailure {
  return { code: error.code, message: error.engineText ?? error.detail };
}

/**
 * The engine's own refusal sentence in a payload, or `null` when it agreed.
 *
 * The channel already turns `success: false` into a classified error, so this
 * only matters for a request that was answered by a dispatcher which kept the
 * flag in the body.
 *
 * @param data the reply payload as sent
 * @returns the sentence to show, or `null`
 */
function refusalOf(data: unknown): string | null {
  const reply = readRecord(data);

  if (reply === null || reply["success"] !== false) {
    return null;
  }

  const text = reply["error"];

  return typeof text === "string" && text !== "" ? text : REFUSED_ANSWER;
}

/** The request body, or the news that nothing will be sent. */
type BuiltBody =
  { readonly ok: true; readonly body: CapabilityInput<"usage.aggregate"> } | { readonly ok: false };

/** One optional filter: forwarded, not given, or refused before sending. */
type FilterRead =
  { readonly ok: true; readonly value: string | undefined } | { readonly ok: false };

/**
 * Read one optional filter.
 *
 * @param value the caller's value
 * @param max the length ceiling
 * @returns the value, `undefined` when it was not given, or `{ok: false}` when it cannot be forwarded
 */
function readFilter(value: unknown, max: number): FilterRead {
  if (value === undefined) {
    return { ok: true, value: undefined };
  }

  const text = readText(value, max);

  return text === null ? { ok: false } : { ok: true, value: text };
}

/**
 * Turn one product-level request into the body the capability takes.
 *
 * Filters are omitted rather than sent empty: an empty bound is not "no bound",
 * it is a bound the engine would have to interpret.
 *
 * @param request the caller's request
 * @returns the body, or the reason nothing was sent
 */
function buildBody(request: unknown): BuiltBody {
  const record = readRecord(request);
  const agentId =
    record === null ? null : readText(record["agentId"], USAGE_AGGREGATE_MAX_ID_CHARS);

  if (record === null || agentId === null) {
    return { ok: false };
  }

  const from = readFilter(record["from"], USAGE_AGGREGATE_MAX_BOUND_CHARS);
  const runId = readFilter(record["runId"], USAGE_AGGREGATE_MAX_ID_CHARS);
  const sessionId = readFilter(record["sessionId"], USAGE_AGGREGATE_MAX_ID_CHARS);
  const to = readFilter(record["to"], USAGE_AGGREGATE_MAX_BOUND_CHARS);

  if (!from.ok || !runId.ok || !sessionId.ok || !to.ok) {
    return { ok: false };
  }

  return {
    ok: true,
    body: {
      agent_id: agentId,
      ...(from.value === undefined ? {} : { from: from.value }),
      ...(runId.value === undefined ? {} : { run_id: runId.value }),
      ...(sessionId.value === undefined ? {} : { session_id: sessionId.value }),
      ...(to.value === undefined ? {} : { to: to.value }),
    },
  };
}

/**
 * Build the one usage action over a host's sender.
 *
 * The reader keeps no state: the port is the only thing it captures, so a second
 * read is a second request and a reply for an earlier one cannot be reused. It
 * also does not widen a read on its own: a range and a run filter are the
 * caller's, and this module only forwards them.
 *
 * @param ports the host's sender
 * @returns the one action a usage surface mounts
 */
export function createUsageAggregateReader(ports: UsageAggregatePorts): UsageAggregateReader {
  return {
    read: async (request) => {
      const built = buildBody(request);

      if (!built.ok) {
        return { ok: false, failure: { code: "invalid-request", message: INVALID_REQUEST } };
      }

      const answer = await ports.send(aggregateRequest(built.body));

      if (!answer.ok) {
        return { ok: false, failure: engineFailure(answer.error) };
      }

      const refused = refusalOf(answer.data);

      if (refused !== null) {
        return { ok: false, failure: { code: "refused", message: refused } };
      }

      const decoded = decodeUsageAggregate(answer.data);

      return decoded.ok
        ? { ok: true, value: decoded.value }
        : { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER } };
    },
  };
}
