/**
 * The concurrent-work page's message family, as the panel document states it.
 *
 * ## Why the document has its own copy
 *
 * The extension host is a separate bundle and this shell's other page channels
 * each declare the wire they speak on both sides (`./schedule-page-state.ts` and
 * `./schedule-page-transport.ts` are the same arrangement). The shapes here are
 * the document's reader of what the host posts; the host's statement is
 * `../host/concurrency-page-messages.ts`, and the two are pinned by tests so a
 * change to one half fails instead of drifting.
 *
 * ## Why an answer names its request and its pair
 *
 * A page can have a removal and a transcript read in flight while the readings
 * it draws are replaced underneath both. Only the answer to the request now
 * being waited for is news about the action on screen, so every answer carries
 * the document's own request id and the pair it was produced for. An answer for
 * another pair belongs to the conversation the reader has left.
 *
 * ## Why the readings arrive twice
 *
 * The host answers one read on the request id the page minted, and afterwards
 * posts an update for each movement of the engine's queue or run list. The
 * document applies an update only when it names the pair it is drawing, which is
 * what lets a queue that arrives after the page opened be drawn instead of
 * leaving the page on "reading the queue" for the rest of the session.
 */

import type { Block } from "@haruyuki/protocol";
import type {
  ConcurrencyFailure,
  QueueDisposition,
  QueueReading,
  SubagentReading,
  TranscriptReading,
  TranscriptRun,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The kinds this document speaks                                            */
/* ------------------------------------------------------------------------- */

/** Document to host: one request in this page's family. */
export const CONCURRENCY_PAGE_REQUEST_KIND = "concurrency.page.request" as const;

/** Host to document: the answer to one named request. */
export const CONCURRENCY_PAGE_ANSWER_KIND = "concurrency.page.answer" as const;

/** Host to document: the two readings, replaced by a frame nobody asked for. */
export const CONCURRENCY_PAGE_UPDATE_KIND = "concurrency.page.update" as const;

/** Host to document: the pair this document draws, or that there is none. */
export const CONCURRENCY_PAGE_BINDING_KIND = "concurrency.page.binding" as const;

/** Host to document: the reason one or more queued rows left. */
export const CONCURRENCY_PAGE_DEPARTURES_KIND = "concurrency.page.departures" as const;

/** The three requests this page may send. */
export const CONCURRENCY_PAGE_ACTIONS = ["read", "remove", "transcript"] as const;

/** One request this page may send. */
export type ConcurrencyPageAction = (typeof CONCURRENCY_PAGE_ACTIONS)[number];

/** The pair an answer was produced for. */
export interface ConcurrencyPageBindingStamp {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One request, as this document mints it. */
export interface ConcurrencyPageRequestMessage {
  readonly kind: typeof CONCURRENCY_PAGE_REQUEST_KIND;
  readonly requestId: string;
  readonly action: ConcurrencyPageAction;
  /** The engine's queue row id, for a removal. */
  readonly itemId?: string;
  /** The run whose transcript is read. */
  readonly subagentId?: string;
}

/** Everything this document posts. */
export type ConcurrencyPageOutboundMessage = ConcurrencyPageRequestMessage;

/** The two readings this page draws. */
export interface ConcurrencyPageReadings {
  readonly queue: QueueReading;
  readonly subagents: SubagentReading;
}

/** What a successful answer carries, per action. */
export type ConcurrencyPageAnswerValue =
  | { readonly state: "readings"; readonly readings: ConcurrencyPageReadings }
  | { readonly state: "removal"; readonly removed: boolean }
  | { readonly state: "transcript"; readonly transcript: TranscriptReading };

/** One answer: a value, or the failure that replaced it. */
export type ConcurrencyPageResult =
  | { readonly ok: true; readonly value: ConcurrencyPageAnswerValue }
  | { readonly ok: false; readonly failure: ConcurrencyFailure };

/** One row's departure, as the host forwards it. */
export interface ConcurrencyPageDeparture {
  readonly itemId: string;
  readonly disposition: QueueDisposition | null;
}

/**
 * Everything the host may post, as one closed union of parsed messages.
 *
 * The reader below turns unreadable text into `null` rather than into an empty
 * message: a page that drew a truncated reading as a measured one would be
 * claiming the engine said something it did not.
 */
export type ConcurrencyPageInbound =
  | {
      readonly kind: "answer";
      readonly requestId: string;
      readonly binding: ConcurrencyPageBindingStamp | null;
      readonly result: ConcurrencyPageResult;
    }
  | {
      readonly kind: "update";
      readonly binding: ConcurrencyPageBindingStamp;
      readonly readings: ConcurrencyPageReadings;
    }
  | {
      readonly kind: "binding";
      readonly binding: ConcurrencyPageBindingStamp | null;
      readonly reason: string | null;
    }
  | {
      readonly kind: "departures";
      readonly conversationId: string;
      readonly departures: readonly ConcurrencyPageDeparture[];
    };

/* ------------------------------------------------------------------------- */
/* Builders and readers                                                      */
/* ------------------------------------------------------------------------- */

/**
 * Build the request for one action.
 *
 * Only the member the action names travels, so a removal cannot carry a
 * transcript id and the host's reader never has to decide which of two fields
 * the frame meant.
 *
 * @param requestId this document's id for the request
 * @param action which verb is being asked
 * @param subject the row or run the action addresses, when it addresses one
 * @returns the message this page posts
 */
export function concurrencyPageRequest(
  requestId: string,
  action: ConcurrencyPageAction,
  subject?: string,
): ConcurrencyPageRequestMessage {
  if (action === "remove") {
    return { kind: CONCURRENCY_PAGE_REQUEST_KIND, requestId, action, itemId: subject ?? "" };
  }

  if (action === "transcript") {
    return { kind: CONCURRENCY_PAGE_REQUEST_KIND, requestId, action, subagentId: subject ?? "" };
  }

  return { kind: CONCURRENCY_PAGE_REQUEST_KIND, requestId, action };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is non-empty, else `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the stamp when it names one pair, else `null` */
function stampOf(value: unknown): ConcurrencyPageBindingStamp | null {
  if (!isRecord(value)) return null;

  const agentId = textOf(value["agentId"]);
  const conversationId = textOf(value["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/**
 * Whether one value is a list of blocks.
 *
 * @param value any value
 * @returns whether every element is an object naming a block type
 */
function isBlockList(value: unknown): value is readonly unknown[] {
  if (!Array.isArray(value)) return false;

  return value.every((row) => isRecord(row) && typeof row["type"] === "string");
}

/** The four failure kinds the page branches on. */
const FAILURE_KINDS = ["transport", "refused", "engine", "malformed"] as const;

/** @param value any value @returns the failure when it is one this page draws */
export function readConcurrencyFailure(value: unknown): ConcurrencyFailure | null {
  if (!isRecord(value)) return null;

  const kind = value["kind"];
  const message = textOf(value["message"]);

  if (typeof kind !== "string" || message === null) return null;
  if (!(FAILURE_KINDS as readonly string[]).includes(kind)) return null;

  const engineText = value["engineText"];

  return {
    kind: kind as ConcurrencyFailure["kind"],
    message,
    engineText: typeof engineText === "string" ? engineText : null,
  };
}

/** @param value any value @returns the queue reading when it is one */
export function readQueueReading(value: unknown): QueueReading | null {
  if (!isRecord(value)) return null;

  const kind = value["kind"];

  if (kind === "loading") return { kind: "loading" };

  if (kind === "error") {
    const failure = readConcurrencyFailure(value["failure"]);

    return failure === null ? null : { kind: "error", failure };
  }

  if (kind !== "ready" || !Array.isArray(value["turns"])) return null;

  const turns: {
    readonly itemId: string | null;
    readonly text: string;
    readonly paused: boolean;
  }[] = [];

  for (const row of value["turns"]) {
    if (!isRecord(row)) return null;

    const itemId = row["itemId"];
    const text = row["text"];

    if (typeof text !== "string") return null;
    if (itemId !== null && typeof itemId !== "string") return null;

    turns.push({
      itemId: typeof itemId === "string" && itemId !== "" ? itemId : null,
      text,
      paused: row["paused"] === true,
    });
  }

  return { kind: "ready", turns };
}

/** @param value any value @returns the run reading when it is one */
export function readSubagentReading(value: unknown): SubagentReading | null {
  if (!isRecord(value)) return null;

  const kind = value["kind"];

  if (kind === "loading") return { kind: "loading" };

  if (kind === "error") {
    const failure = readConcurrencyFailure(value["failure"]);

    return failure === null ? null : { kind: "error", failure };
  }

  if (kind !== "ready" || !Array.isArray(value["runs"])) return null;

  const runs: {
    readonly subagentId: string;
    readonly label: string;
    readonly status: "pending" | "running" | "completed" | "error";
    readonly depth: number;
    readonly totalTokens: number | null;
    readonly durationMs: number | null;
    readonly error: string | null;
  }[] = [];

  for (const row of value["runs"]) {
    if (!isRecord(row)) return null;

    const subagentId = textOf(row["subagentId"]);
    const label = textOf(row["label"]);
    const status = row["status"];

    if (subagentId === null || label === null) return null;
    if (
      status !== "pending" &&
      status !== "running" &&
      status !== "completed" &&
      status !== "error"
    ) {
      return null;
    }

    const depth = row["depth"];
    const totalTokens = row["totalTokens"];
    const durationMs = row["durationMs"];
    const error = row["error"];

    runs.push({
      subagentId,
      label,
      status,
      depth: typeof depth === "number" && Number.isFinite(depth) ? depth : 0,
      totalTokens:
        typeof totalTokens === "number" && Number.isFinite(totalTokens) ? totalTokens : null,
      durationMs: typeof durationMs === "number" && Number.isFinite(durationMs) ? durationMs : null,
      error: typeof error === "string" ? error : null,
    });
  }

  return { kind: "ready", runs };
}

/** @param value any value @returns the two readings when both can be read */
export function readConcurrencyReadings(value: unknown): ConcurrencyPageReadings | null {
  if (!isRecord(value)) return null;

  const queue = readQueueReading(value["queue"]);
  const subagents = readSubagentReading(value["subagents"]);

  return queue === null || subagents === null ? null : { queue, subagents };
}

/** @param value any value @returns the transcript reading when it is one */
export function readTranscriptReading(value: unknown): TranscriptReading | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === false) {
    const failure = readConcurrencyFailure(value["failure"]);

    return failure === null ? null : { ok: false, failure };
  }

  if (value["ok"] !== true || !Array.isArray(value["runs"])) return null;

  const selectedId = textOf(value["selectedId"]);

  if (selectedId === null) return null;

  const runs: TranscriptRun[] = [];

  for (const row of value["runs"]) {
    if (!isRecord(row)) return null;

    const subagentId = textOf(row["subagentId"]);
    const label = textOf(row["label"]);
    const state = row["state"];

    if (subagentId === null || label === null) return null;
    if (state !== "loading" && state !== "ready" && state !== "empty" && state !== "error") {
      return null;
    }

    const blocks = row["blocks"];
    const errorText = row["errorText"];

    // The host produced these from a page it parsed itself; this side checks
    // that each one is an object naming a block type, which is the one property
    // the overlay dispatches on. A block of a type this build does not draw is
    // the overlay's own `unknown` case, not a reason to lose the transcript.
    if (blocks !== undefined && !isBlockList(blocks)) return null;

    runs.push({
      subagentId,
      label,
      state,
      ...(blocks === undefined ? {} : { blocks: blocks as readonly Block[] }),
      ...(typeof errorText === "string" ? { errorText } : {}),
    });
  }

  return { ok: true, runs, selectedId };
}

/** @param value any value @returns the removal arm when it is one */
function readAnswerValue(value: unknown): ConcurrencyPageAnswerValue | null {
  if (!isRecord(value)) return null;

  const state = value["state"];

  if (state === "readings") {
    const readings = readConcurrencyReadings(value["readings"]);

    return readings === null ? null : { state: "readings", readings };
  }

  if (state === "removal") {
    const removed = value["removed"];

    return typeof removed === "boolean" ? { state: "removal", removed } : null;
  }

  if (state === "transcript") {
    const transcript = readTranscriptReading(value["transcript"]);

    return transcript === null ? null : { state: "transcript", transcript };
  }

  return null;
}

/**
 * Narrow one inbound message.
 *
 * @param raw whatever reached the listener
 * @returns the message, or `null` when it is not this family or not readable
 */
export function readConcurrencyPageInbound(raw: unknown): ConcurrencyPageInbound | null {
  if (!isRecord(raw)) return null;

  const kind = raw["kind"];

  if (kind === CONCURRENCY_PAGE_BINDING_KIND) {
    const rawBinding = raw["binding"];
    const binding = stampOf(rawBinding);

    // A stated pair this side cannot read is a skew, not "no pair": drawing it
    // as no pair would make the page ask again for the answer that just arrived.
    if (rawBinding !== null && binding === null) return null;

    const reason = raw["reason"];

    return { kind: "binding", binding, reason: typeof reason === "string" ? reason : null };
  }

  if (kind === CONCURRENCY_PAGE_UPDATE_KIND) {
    const binding = stampOf(raw["binding"]);
    const readings = readConcurrencyReadings(raw["readings"]);

    return binding === null || readings === null ? null : { kind: "update", binding, readings };
  }

  if (kind === CONCURRENCY_PAGE_DEPARTURES_KIND) {
    const conversationId = textOf(raw["conversationId"]);
    const rawRows = raw["departures"];

    if (conversationId === null || !Array.isArray(rawRows)) return null;

    const departures: ConcurrencyPageDeparture[] = [];

    for (const row of rawRows) {
      if (!isRecord(row)) continue;

      const itemId = textOf(row["itemId"]);

      if (itemId === null) continue;

      const disposition = row["disposition"];

      departures.push({
        itemId,
        disposition: disposition === "dequeued" || disposition === "cancelled" ? disposition : null,
      });
    }

    return { kind: "departures", conversationId, departures };
  }

  if (kind !== CONCURRENCY_PAGE_ANSWER_KIND) return null;

  const requestId = textOf(raw["requestId"]);
  const result = raw["result"];

  if (requestId === null || !isRecord(result)) return null;

  if (result["ok"] === true) {
    const value = readAnswerValue(result["value"]);

    return value === null
      ? null
      : {
          kind: "answer",
          requestId,
          binding: stampOf(raw["binding"]),
          result: { ok: true, value },
        };
  }

  if (result["ok"] === false) {
    const failure = readConcurrencyFailure(result["failure"]);

    return failure === null
      ? null
      : {
          kind: "answer",
          requestId,
          binding: stampOf(raw["binding"]),
          result: { ok: false, failure },
        };
  }

  return null;
}
