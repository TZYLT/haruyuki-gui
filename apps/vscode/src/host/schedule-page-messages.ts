/**
 * The schedule page's own message family: what the document asks and what the
 * host promises to answer.
 *
 * ## Why this family exists at all
 *
 * The shared body in `packages/ui/src/page/schedule` draws a list, five verbs and
 * two reads, and it reaches all of them through one injected port. A document
 * cannot call that port: the port is an object of functions, and the panel
 * document only has `postMessage`. Each function therefore becomes one request
 * frame here and one answer frame back, and this module is the one place that
 * spells those frames.
 *
 * ## Why one request kind and one answer kind
 *
 * A family of sixteen frames (eight requests, eight answers) would restate the
 * same four members fifteen times and invite a drift where a request carries a
 * member its answer never reads. The frames below are instead one request kind
 * carrying an action discriminator, and one answer kind carrying the page's own
 * result union, so the pair cannot disagree about what was asked. The reader
 * validates the members an action requires before the host sends anything: an
 * item-addressed action without a task id is unreadable rather than a request
 * against the empty id.
 *
 * ## Why the reads are named rather than inferred
 *
 * `get` and `runs` both name one task; a run-history read also carries a page
 * window. Making the action name the shape is what lets the host answer exactly
 * one thing, and it is why an unknown action is unreadable instead of being
 * treated as a listing.
 *
 * ## What the document never names
 *
 * No agent, no conversation, no home. Those are the host's confirmed binding and
 * every answer is stamped with it, so a document cannot ask for another agent's
 * tasks by writing one into a frame.
 *
 * The one frame that names a pair is an open of a recorded run: the record's own
 * agent and conversation travel with it, because they say which record is being
 * opened rather than whose schedule is on screen. The host reads them as a claim
 * and the verb proves it against the engine; neither ever becomes the binding.
 */

import type {
  SchedulePageCreateAnswer,
  SchedulePageDeleteReceipt,
  SchedulePageResult,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
  SchedulePageRunPage,
  SchedulePageRunQuery,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The frame names                                                           */
/* ------------------------------------------------------------------------- */

/** Webview to host: one port call, by action. */
export const SCHEDULE_PAGE_REQUEST_KIND = "schedule.page.request" as const;

/** Host to webview: one request's answer. */
export const SCHEDULE_PAGE_ANSWER_KIND = "schedule.page.answer" as const;

/** Host to webview: a create's answer, which is not the page's result union. */
export const SCHEDULE_PAGE_CREATED_KIND = "schedule.page.created" as const;

/** Host to webview: the pair every later answer is read under, or none. */
export const SCHEDULE_PAGE_BINDING_KIND = "schedule.page.binding" as const;

/* ------------------------------------------------------------------------- */
/* What the document posts                                                   */
/* ------------------------------------------------------------------------- */

/** Every action the page's port exposes, in the port's own spelling. */
export const SCHEDULE_PAGE_ACTIONS = [
  "list",
  "get",
  "runs",
  "create",
  "update",
  "trigger",
  "pause",
  "resume",
  "delete",
  "openRun",
] as const;

/** One action from {@link SCHEDULE_PAGE_ACTIONS}. */
export type SchedulePageAction = (typeof SCHEDULE_PAGE_ACTIONS)[number];

/**
 * Webview to host: one port call.
 *
 * The members past `action` are per-action: `taskId` for the five item verbs and
 * the run-history read, `line` for a create, `query` for the run-history window,
 * and `conversationId` (with its optional `agentId` and `runId`) for an open of a
 * recorded run. A frame that omits the one its action needs is answered as
 * unreadable.
 */
export interface SchedulePageRequestMessage {
  readonly kind: typeof SCHEDULE_PAGE_REQUEST_KIND;
  /** This document's id for the call; unique within the page's lifetime. */
  readonly requestId: string;
  readonly action: SchedulePageAction;
  /** The task the action addresses, when it addresses one. */
  readonly taskId?: string;
  /** The typed `/schedule add` line a create submits. */
  readonly line?: string;
  /** The partial patch an update submits; every member but `taskId` is optional. */
  readonly input?: Readonly<Record<string, unknown>>;
  /** The page window a run-history read asks for. */
  readonly query?: SchedulePageRunQuery;
  /** The conversation a recorded run wrote into, for an open of that run. */
  readonly conversationId?: string;
  /** The agent the record attributes, when it stated one. */
  readonly agentId?: string | null;
  /** The engine's run id, when the record carries one. */
  readonly runId?: string | null;
}

/* ------------------------------------------------------------------------- */
/* What the host answers                                                     */
/* ------------------------------------------------------------------------- */

/** The one pair an answer was produced under. */
export interface SchedulePageBindingStamp {
  /** The agent whose tasks were read or written. */
  readonly agentId: string;
  /** The conversation the panel was showing. */
  readonly conversationId: string;
}

/**
 * The value one read or write answers with.
 *
 * The union covers the ten actions so one answer kind can carry all of them;
 * the action it answers is the request it names, and the container decodes it as
 * that action's shape.
 */
export type SchedulePageAnswerValue =
  | readonly SchedulePageTask[]
  | SchedulePageTask
  | SchedulePageRunPage
  | SchedulePageRunOpenOutcome
  | SchedulePageWriteReceipt
  | SchedulePageDeleteReceipt
  | SchedulePageTriggerOutcome;

/** Host to webview: one read or write's result, under the binding it ran for. */
export interface SchedulePageAnswerMessage {
  readonly kind: typeof SCHEDULE_PAGE_ANSWER_KIND;
  readonly requestId: string;
  /**
   * The pair this answer belongs to, or `null` when the host held none.
   *
   * A document reading under another pair drops the answer; a `null` stamp can
   * only carry the host's own missing-binding sentence.
   */
  readonly binding: SchedulePageBindingStamp | null;
  readonly result: SchedulePageResult<SchedulePageAnswerValue>;
}

/**
 * Host to webview: a create's answer.
 *
 * `invalid` is not a failure -- the line was never sent -- and `created` carries
 * the receipt whose task the host read back, so the page follows a confirmed
 * task rather than a copy of the line it submitted.
 */
export interface SchedulePageCreatedMessage {
  readonly kind: typeof SCHEDULE_PAGE_CREATED_KIND;
  readonly requestId: string;
  /** The pair the create ran for, or `null` when the host held none. */
  readonly binding: SchedulePageBindingStamp | null;
  readonly answer: SchedulePageCreateAnswer;
}

/**
 * Host to webview: the scope the host has now, or that it has none.
 *
 * `binding` is `null` while no conversation is confirmed, and `reason` then
 * carries the host's own sentence. The document draws its missing-binding
 * surface from that and re-reads once a pair is stated.
 */
export interface SchedulePageBindingMessage {
  readonly kind: typeof SCHEDULE_PAGE_BINDING_KIND;
  readonly binding: SchedulePageBindingStamp | null;
  /** Why no pair is confirmed; absent when one is stated. */
  readonly reason?: string;
}

/** Every answer this host posts for the schedule page. */
export type SchedulePageAnswer =
  SchedulePageAnswerMessage | SchedulePageCreatedMessage | SchedulePageBindingMessage;

/* ------------------------------------------------------------------------- */
/* Reading a request                                                         */
/* ------------------------------------------------------------------------- */

/** The item-addressed actions: each names one task and nothing else. */
const ITEM_ACTIONS = ["get", "trigger", "pause", "resume", "delete"] as const;

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Read one run-history window.
 *
 * Both members are optional, and a member of the wrong type is dropped rather
 * than forwarded: the shared request builder refuses a bad page size with a
 * sentence the page can draw, and a request that quietly carried `"10"` would be
 * a call the page never asked for.
 *
 * @param value the frame's `query`
 * @returns the window, or `undefined` when the frame carried none
 */
function readQuery(value: unknown): SchedulePageRunQuery | undefined {
  if (value === undefined) return undefined;

  const record = readRecord(value);

  if (record === null) return undefined;

  const limit = record["limit"];
  const offset = record["offset"];

  return {
    ...(typeof limit === "number" ? { limit } : {}),
    ...(typeof offset === "number" ? { offset } : {}),
  };
}

/**
 * One readable request, with the action's own members resolved.
 *
 * `unreadable` is a frame whose request id was readable but whose action did not
 * name what it needs; the link answers it with a sentence instead of sending a
 * request the engine could only refuse.
 */
export type SchedulePageRead =
  | { readonly kind: "list"; readonly requestId: string }
  | {
      readonly kind: "item";
      readonly requestId: string;
      readonly action: (typeof ITEM_ACTIONS)[number];
      readonly taskId: string;
    }
  | {
      readonly kind: "runs";
      readonly requestId: string;
      readonly taskId: string;
      readonly query: SchedulePageRunQuery;
    }
  | { readonly kind: "create"; readonly requestId: string; readonly line: string }
  | { readonly kind: "update"; readonly requestId: string; readonly input: unknown }
  | {
      readonly kind: "open-run";
      readonly requestId: string;
      readonly request: SchedulePageRunOpenRequest;
    }
  | { readonly kind: "unreadable"; readonly requestId: string; readonly action: string | null };

/**
 * Read one frame from the document.
 *
 * @param raw whatever reached the link, unvalidated
 * @returns the request, or `null` when this frame is not one of the page's
 */
export function readSchedulePageRequest(raw: unknown): SchedulePageRead | null {
  const frame = readRecord(raw);

  if (frame === null) return null;
  if (frame["kind"] !== SCHEDULE_PAGE_REQUEST_KIND) return null;

  const requestId = readText(frame["requestId"]);

  // Nobody to answer: inventing an id would answer an ask no document made.
  if (requestId === null) return null;

  const action = frame["action"];

  if (action === "list") return { kind: "list", requestId };

  if (action === "runs") {
    const taskId = readText(frame["taskId"]);

    return taskId === null
      ? { kind: "unreadable", requestId, action: "runs" }
      : { kind: "runs", requestId, taskId, query: readQuery(frame["query"]) ?? {} };
  }

  if (action === "create") {
    const line = frame["line"];

    return typeof line === "string"
      ? { kind: "create", requestId, line }
      : { kind: "unreadable", requestId, action: "create" };
  }

  if (action === "update") {
    const input = frame["input"];

    return input === undefined
      ? { kind: "unreadable", requestId, action: "update" }
      : { kind: "update", requestId, input };
  }

  if (action === "openRun") {
    const conversationId = readText(frame["conversationId"]);

    // A record that names no conversation names nothing to open, so the frame is
    // unreadable rather than a request against the empty id. The agent and the
    // run id are optional claims: an absent or blank one reads as `null`, which
    // the verb answers with its own sentence.
    return conversationId === null
      ? { kind: "unreadable", requestId, action: "openRun" }
      : {
          kind: "open-run",
          requestId,
          request: {
            conversationId,
            agentId: readText(frame["agentId"]),
            runId: readText(frame["runId"]),
          },
        };
  }

  const item = ITEM_ACTIONS.find((candidate) => candidate === action);

  if (item === undefined) {
    return {
      kind: "unreadable",
      requestId,
      action: typeof action === "string" ? action : null,
    };
  }

  const taskId = readText(frame["taskId"]);

  return taskId === null
    ? { kind: "unreadable", requestId, action: item }
    : { kind: "item", requestId, action: item, taskId };
}

/** @param action one action @returns whether it addresses one task */
export function isItemAction(action: string): action is (typeof ITEM_ACTIONS)[number] {
  return ITEM_ACTIONS.some((candidate) => candidate === action);
}
