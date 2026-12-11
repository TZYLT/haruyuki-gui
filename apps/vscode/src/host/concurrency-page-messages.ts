/**
 * The concurrent-work page's message family, as the extension host states it.
 *
 * ## Why the shapes are declared again on this side
 *
 * The panel document and the extension host are two bundles, and this shell's
 * other page channels state the family they answer rather than importing the
 * document's module (`./search-page-messages.ts`, `./schedule-page-messages.ts`).
 * The shapes below are the host's statement of the same wire; the panel's
 * reader is the other one, and the two are pinned by tests so a half-change
 * fails instead of drifting.
 *
 * ## Why an answer names its request and its pair
 *
 * A document can have a removal and a transcript read in flight while the
 * readings it draws are replaced underneath both. An answer for any request id
 * but the one being waited for is not news about the action on screen, so it is
 * dropped rather than painted. The pair stamp is the second half of that rule:
 * an answer produced for a conversation the panel has left says nothing about
 * the conversation it now shows, and the host already drops those before they
 * reach this module -- the stamp is here so the document can check the same
 * thing on its own side.
 *
 * ## Why the readings travel twice
 *
 * A read is answered once, on the request id the document minted. After that the
 * child keeps pushing the three selectors this page subscribed for as they
 * change -- an engine queue moving is not a request anything made -- and those
 * are posted as an update carrying the same two readings. The document applies
 * an update whenever it names the pair it is drawing, so a queue that arrives
 * after the page opened is drawn instead of leaving the page on "reading the
 * queue" forever.
 *
 * ## What a departure is
 *
 * The engine's reason a queued row left is a transition, not a state: the queue
 * entity only ever holds what is still waiting. The core store reports it
 * through a sink, the child forwards it as one `session.view` frame under
 * {@link CONCURRENCY_DEPARTURES_SELECTOR}, and this module projects it into the
 * small message below so the document does not have to read a control frame.
 */

import type {
  ConcurrencyFailure,
  QueueReading,
  SubagentReading,
  TranscriptReading,
} from "@haruyuki/ui";

import {
  QUEUE_DEPARTURES_SELECTOR,
  readQueueDepartureReading,
  type QueueDepartureRow,
} from "../shared/queue-departures.js";

/* ------------------------------------------------------------------------- */
/* The kinds this page speaks                                                */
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

/**
 * The selector the child stamps a departure reading under.
 *
 * Forwarded from the shared declaration rather than spelled again: the child and
 * this module both need the name, and two spellings of one selector is a frame
 * that stops being read.
 */
export { QUEUE_DEPARTURES_SELECTOR };

/** The three requests this family answers. */
export const CONCURRENCY_PAGE_ACTIONS = ["read", "remove", "transcript"] as const;

/** One request this family answers. */
export type ConcurrencyPageAction = (typeof CONCURRENCY_PAGE_ACTIONS)[number];

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

/** One request, as the document minted it. */
export interface ConcurrencyPageRequestMessage {
  readonly kind: typeof CONCURRENCY_PAGE_REQUEST_KIND;
  /** The document's own id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  readonly action: ConcurrencyPageAction;
  /**
   * The engine's queue row id, for a removal.
   *
   * Absent on every other action, and required by a removal: the engine matches
   * the queue-removal capability on this value alone, so a removal that names
   * none is refused
   * here rather than sent to be refused there.
   */
  readonly itemId?: string;
  /** The run whose transcript is read, for a transcript request. */
  readonly subagentId?: string;
}

/**
 * What one inbound message parsed to.
 *
 * `unreadable` exists because a request that names itself can still carry a
 * field this host cannot use, and a page waiting on it must be told rather than
 * left waiting. A message with no readable id has nobody to answer, and one that
 * is not this family belongs to another channel: both parse to `null`.
 */
export type ConcurrencyPageRead =
  | {
      readonly kind: "read";
      readonly requestId: string;
    }
  | {
      readonly kind: "remove";
      readonly requestId: string;
      readonly itemId: string;
    }
  | {
      readonly kind: "transcript";
      readonly requestId: string;
      readonly subagentId: string;
    }
  | { readonly kind: "unreadable"; readonly requestId: string };

/* ------------------------------------------------------------------------- */
/* Answers                                                                   */
/* ------------------------------------------------------------------------- */

/** The pair an answer was produced for. */
export interface ConcurrencyPageBindingStamp {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The two readings this page draws. */
export interface ConcurrencyPageReadings {
  readonly queue: QueueReading;
  readonly subagents: SubagentReading;
}

/** What a successful answer carries, per action. */
export type ConcurrencyPageAnswerValue =
  /** A read: both readings, measured at the pair the request named. */
  | { readonly state: "readings"; readonly readings: ConcurrencyPageReadings }
  /**
   * A removal: whether the engine echoed a row.
   *
   * `false` is the engine's own "nothing was dropped" -- the row had already
   * left -- which the page draws as its neutral sentence rather than as a
   * failure. The reason a row left is never in this answer: it arrives as a
   * departure, and the document attaches it when it has it.
   */
  | { readonly state: "removal"; readonly removed: boolean }
  /** A transcript read, already narrowed to what the overlay draws. */
  | { readonly state: "transcript"; readonly transcript: TranscriptReading };

/** One answer: a value, or the failure that replaced it. */
export type ConcurrencyPageResult =
  | { readonly ok: true; readonly value: ConcurrencyPageAnswerValue }
  | { readonly ok: false; readonly failure: ConcurrencyFailure };

/** The answer to one named request. */
export interface ConcurrencyPageAnswerMessage {
  readonly kind: typeof CONCURRENCY_PAGE_ANSWER_KIND;
  readonly requestId: string;
  /** The pair the answer was produced for, or `null` when the host held none. */
  readonly binding: ConcurrencyPageBindingStamp | null;
  readonly result: ConcurrencyPageResult;
}

/** One unsolicited replacement of the two readings. */
export interface ConcurrencyPageUpdateMessage {
  readonly kind: typeof CONCURRENCY_PAGE_UPDATE_KIND;
  /** The pair the readings were read under; never `null`. */
  readonly binding: ConcurrencyPageBindingStamp;
  readonly readings: ConcurrencyPageReadings;
}

/** The pair this document draws, or that the host has none. */
export interface ConcurrencyPageBindingMessage {
  readonly kind: typeof CONCURRENCY_PAGE_BINDING_KIND;
  readonly binding: ConcurrencyPageBindingStamp | null;
  /** Why there is no pair; present only on the `null` arm. */
  readonly reason?: string;
}

/** The departures of one conversation, as they arrived from the child. */
export interface ConcurrencyPageDeparturesMessage {
  readonly kind: typeof CONCURRENCY_PAGE_DEPARTURES_KIND;
  readonly conversationId: string;
  readonly departures: readonly QueueDepartureRow[];
}

/* ------------------------------------------------------------------------- */
/* Readers                                                                   */
/* ------------------------------------------------------------------------- */

/** Longest id this family carries; the engine's own ids are far shorter. */
const MAX_ID_CHARS = 512;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is a usable id, else `null` */
function idOf(value: unknown): string | null {
  if (typeof value !== "string" || value === "" || value.length > MAX_ID_CHARS) return null;

  return value;
}

/**
 * Read one inbound message as a request this family answers.
 *
 * @param raw whatever reached the host
 * @returns the request, or `null` when the message is another channel's
 */
export function readConcurrencyPageRequest(raw: unknown): ConcurrencyPageRead | null {
  if (!isRecord(raw)) return null;

  if (raw["kind"] !== CONCURRENCY_PAGE_REQUEST_KIND) return null;

  const requestId = idOf(raw["requestId"]);

  if (requestId === null) return null;

  const action = raw["action"];

  if (action === "read") return { kind: "read", requestId };

  if (action === "remove") {
    const itemId = idOf(raw["itemId"]);

    return itemId === null
      ? { kind: "unreadable", requestId }
      : { kind: "remove", requestId, itemId };
  }

  if (action === "transcript") {
    const subagentId = idOf(raw["subagentId"]);

    return subagentId === null
      ? { kind: "unreadable", requestId }
      : { kind: "transcript", requestId, subagentId };
  }

  // An action this build does not answer is not a request it can answer, but it
  // did name itself: the document is waiting, so it is told the frame was not
  // usable instead of being left to its own deadline.
  return { kind: "unreadable", requestId };
}

/**
 * Read one control frame's payload as a `session.view` answer.
 *
 * The payload is the JSON text of a frame the child sent; this module reads only
 * the four members it needs and refuses everything else without guessing. A
 * payload that is not JSON, is not a control frame, or carries no selector is
 * `null` -- the caller's tap then decides it was not this page's frame.
 *
 * @param payload the frame's JSON text
 * @returns the view's members, or `null` when the text is not one
 */
export function readSessionViewPayload(payload: string): {
  readonly instanceId: string;
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly value: unknown;
} | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  if (!isRecord(parsed)) return null;
  if (parsed["t"] !== "session.view") return null;

  const body = parsed["body"];

  if (!isRecord(body)) return null;

  const instanceId = body["instanceId"];
  const selector = body["selector"];

  if (typeof instanceId !== "string" || instanceId === "") return null;
  if (typeof selector !== "string" || selector === "") return null;

  const params = body["params"];

  return {
    instanceId,
    selector,
    params: isRecord(params) ? params : {},
    value: body["value"],
  };
}

/**
 * Read one conversation id out of a frame's params.
 *
 * @param params the frame's `params` member
 * @returns the id, or `null` when the frame named none
 */
export function readConversationParam(params: Readonly<Record<string, unknown>>): string | null {
  return idOf(params["conversationId"]);
}
