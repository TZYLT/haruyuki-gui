/**
 * The concurrent-work page's data plane: what the host reads, sends and projects.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/concurrency` draws two lists and one
 * overlay from an injection it is handed, and it owns no transport. This module
 * is the half that talks to the child process: it projects the engine's queue
 * records and subagent rows into the two readings the page draws, sends the one
 * command the page may issue, and reads one run's transcript through the
 * conversation history route this shell already has.
 *
 * ## Why the projections are here and not in the page
 *
 * The panel is a browser context and cannot value-import `@haruyuki/ui`'s page
 * modules without pulling React into the extension host, and the host is the
 * side that may read an engine payload. So the rules the shared page states for
 * its own helpers are restated here against the same contract: the removable id
 * is the record's `id` and only `id`, the text is the engine's `content`
 * verbatim, `paused` is strictly `true`, and a figure the row did not carry
 * stays `null` rather than becoming a zero nobody measured. Each of those is a
 * rule a page would draw wrong from a raw payload, so it lives at the seam that
 * reads the payload.
 *
 * ## Why a flat entity list and a nested view are both read
 *
 * `entity.subagents` is the flat engine list: it is the only reading that names
 * each run's own `conversationId` and `parentAgentId`, which is what a transcript
 * read needs, and its `description`/`type` are the reader-facing label.
 * `view.subagentTree` is the same rows nested by parent. The rows are drawn in
 * the nested view's order with a depth, which is the shape the shared page
 * documents for a host that nests them; a row the nested view does not mention is
 * appended at depth zero rather than dropped, because a list that silently loses
 * a run looks exactly like a list the engine never filled.
 *
 * ## Why a removal is one command and one decoder
 *
 * The queue-removal capability is one the child issues, and its reply shape is the
 * core client's to read: this module sends `{ item_id }` under the pair the page
 * shows and hands the reply to `decodeQueueRemoveReply`, which is the one place
 * that classifies "dropped", "refused" and "a shape this build cannot read". The
 * engine's reason a row left is not in that reply at all -- it arrives as a
 * departure frame -- so this module never invents one.
 *
 * ## Why the transcript is a conversation read
 *
 * A subagent's transcript is the message list of the conversation the run wrote
 * into, and the history route already parses that page in this process. A run
 * with no conversation of its own has nothing to read, and the page is told so in
 * words rather than being handed the parent's messages under the run's name.
 */

import {
  decodeQueueRemoveReply,
  QUEUE_REMOVE_CAPABILITY,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type {
  ConcurrencyFailure,
  QueueReading,
  QueuedTurnView,
  SubagentReading,
  SubagentRunView,
  SubagentStatus,
  TranscriptReading,
  TranscriptRun,
} from "@haruyuki/ui";

import { createConversationFeed } from "./conversation-feed.js";

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A queue value this host cannot read as a queue. */
const UNREADABLE_QUEUE = "The engine's queue could not be read.";

/** A run list this host cannot read as a run list. */
const UNREADABLE_RUNS = "The subagent runs could not be read.";

/** A transcript read answered with a shape this build cannot draw. */
const UNREADABLE_TRANSCRIPT = "The transcript could not be read.";

/** A removal answer this build cannot read. */
const UNREADABLE_RECEIPT = "The engine answered a removal receipt this build cannot read.";

/** A removal command that did not leave this process. */
const REMOVAL_NOT_SENT = "The removal could not be sent to the engine.";

/** @param kind the failure class @param message the host's sentence */
function failureOf(
  kind: ConcurrencyFailure["kind"],
  message: string,
  engineText: string | null = null,
): ConcurrencyFailure {
  return { kind, message, engineText };
}

/* ------------------------------------------------------------------------- */
/* The queue reading                                                         */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the string when it is a usable id, else `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The engine's removable id for one queue record, or `null` when it named none.
 *
 * The removal command sends this value as `item_id` and the engine matches it against
 * the record's own `id`; the record's other identity, `client_message_id`, is not
 * accepted by the command. A record that carries only the second one therefore
 * has no removable id, and the page draws no remove control for it rather than
 * sending a value that would come back as "already gone".
 *
 * @param item one raw queue record
 * @returns the value the command accepts, or `null`
 */
function queueItemIdOf(item: Readonly<Record<string, unknown>>): string | null {
  return idOf(item["id"]);
}

/**
 * Project one raw queue record into the row the page draws.
 *
 * @param item one raw engine record
 * @returns the row
 */
function queuedTurnOf(item: Readonly<Record<string, unknown>>): QueuedTurnView {
  const content = item["content"];

  return {
    itemId: queueItemIdOf(item),
    text: typeof content === "string" ? content : "",
    paused: item["paused"] === true,
  };
}

/**
 * Read one `entity.queue` value as the page's queue reading.
 *
 * The selector answers a `QueueEntity` or a refusal, so the value reaching here
 * is already either a queue or an error code the caller handled. A value that is
 * not a queue is a skew rather than an empty queue: reading it as zero waiting
 * turns would claim the engine said "nothing is queued", which is the one thing
 * a frame that never arrived did not say.
 *
 * @param value the frame's `value` member
 * @returns the reading the section draws
 */
export function queueReadingOf(value: unknown): QueueReading {
  if (!isRecord(value)) {
    return { kind: "error", failure: failureOf("malformed", UNREADABLE_QUEUE) };
  }

  const items = value["items"];

  if (!Array.isArray(items)) {
    return { kind: "error", failure: failureOf("malformed", UNREADABLE_QUEUE) };
  }

  const turns: QueuedTurnView[] = [];

  for (const item of items) {
    if (!isRecord(item)) continue;

    turns.push(queuedTurnOf(item));
  }

  return { kind: "ready", turns };
}

/* ------------------------------------------------------------------------- */
/* The subagent reading                                                      */
/* ------------------------------------------------------------------------- */

/** The four statuses the page's contract has; anything else is not a status. */
const SUBAGENT_STATUSES: readonly SubagentStatus[] = ["pending", "running", "completed", "error"];

/** @param value any value @returns whether it is one of the four statuses */
function isSubagentStatus(value: unknown): value is SubagentStatus {
  return typeof value === "string" && (SUBAGENT_STATUSES as readonly string[]).includes(value);
}

/**
 * One subagent row as this host keeps it.
 *
 * The page's own view carries what it draws; this one additionally carries the
 * two fields a transcript read needs and the label rule's inputs, because the
 * drawing type has no room for a run's own conversation.
 */
export interface SubagentRecord {
  readonly subagentId: string;
  /** The reader-facing label: description, then type, then the engine's id. */
  readonly label: string;
  readonly status: SubagentStatus;
  /** The conversation the run wrote into, or `null` when it named none. */
  readonly conversationId: string | null;
  /** The agent that owns the run, or `null` when the row named none. */
  readonly parentAgentId: string | null;
  readonly totalTokens: number | null;
  readonly durationMs: number | null;
  readonly error: string | null;
}

/** @param value any value @returns the finite count when it is one, else `null` */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Read one `entity.subagents` value as the records this host keeps.
 *
 * A row whose id or status cannot be read is dropped rather than drawn: an id is
 * what a transcript read and a selection are addressed by, and a status outside
 * the contract's four has no sentence the overlay can draw. The rest of the list
 * is kept -- one unreadable row is a skew about that row, not about the others.
 *
 * @param value the frame's `value` member
 * @returns the records, or `null` when the value is not a list
 */
export function subagentRecordsOf(value: unknown): readonly SubagentRecord[] | null {
  if (!Array.isArray(value)) return null;

  const records: SubagentRecord[] = [];

  for (const row of value) {
    if (!isRecord(row)) continue;

    const subagentId = idOf(row["subagentId"]);
    const status = row["status"];

    if (subagentId === null || !isSubagentStatus(status)) continue;

    const description = idOf(row["description"]);
    const type = idOf(row["type"]);

    records.push({
      subagentId,
      label: description ?? type ?? subagentId,
      status,
      conversationId: idOf(row["conversationId"]),
      parentAgentId: idOf(row["parentAgentId"]),
      totalTokens: countOf(row["totalTokens"]),
      durationMs: countOf(row["durationMs"]),
      error: idOf(row["error"]),
    });
  }

  return records;
}

/**
 * Flatten one `view.subagentTree` value into row ids and their depths.
 *
 * The walk is iterative so a depth beyond what the engine ever produces is not a
 * stack the renderer has to survive, and it refuses to place an id twice: a tree
 * whose parent chain closes on itself still yields every row exactly once.
 *
 * @param value the frame's `value` member
 * @returns the ordered ids with depths, or `null` when the value is not a list
 */
export function subagentOrderOf(
  value: unknown,
): readonly { readonly subagentId: string; readonly depth: number }[] | null {
  if (!Array.isArray(value)) return null;

  const ordered: { subagentId: string; depth: number }[] = [];
  const placed = new Set<string>();
  const stack: { readonly node: unknown; readonly depth: number }[] = [];

  for (let index = value.length - 1; index >= 0; index -= 1) {
    stack.push({ node: value[index], depth: 0 });
  }

  while (stack.length > 0) {
    const next = stack.pop();

    if (next === undefined) break;
    if (!isRecord(next.node)) continue;

    const subagentId = idOf(next.node["subagentId"]);

    if (subagentId === null || placed.has(subagentId)) continue;

    placed.add(subagentId);
    ordered.push({ subagentId, depth: next.depth });

    const children = next.node["children"];

    if (!Array.isArray(children)) continue;

    for (let index = children.length - 1; index >= 0; index -= 1) {
      stack.push({ node: children[index], depth: next.depth + 1 });
    }
  }

  return ordered;
}

/**
 * Build the page's run list from the flat records and the nested view.
 *
 * Rows follow the nested view's order and depth. A record the view does not
 * mention is appended at depth zero, in the engine's order: the flat list is the
 * engine's own answer about which runs exist, and dropping one because a second
 * reading had not caught up would hide work that is really happening.
 *
 * @param records the flat records, already narrowed
 * @param order the nested view's order, or `null` when it could not be read
 * @returns one row per record
 */
export function subagentRowsOf(
  records: readonly SubagentRecord[],
  order: readonly { readonly subagentId: string; readonly depth: number }[] | null,
): readonly SubagentRunView[] {
  const byId = new Map<string, SubagentRecord>();

  for (const record of records) {
    if (!byId.has(record.subagentId)) byId.set(record.subagentId, record);
  }

  const rows: SubagentRunView[] = [];
  const drawn = new Set<string>();

  const draw = (record: SubagentRecord, depth: number): void => {
    drawn.add(record.subagentId);
    rows.push({
      subagentId: record.subagentId,
      label: record.label,
      status: record.status,
      depth,
      totalTokens: record.totalTokens,
      durationMs: record.durationMs,
      error: record.error,
    });
  };

  for (const entry of order ?? []) {
    const record = byId.get(entry.subagentId);

    if (record === undefined || drawn.has(entry.subagentId)) continue;

    draw(record, entry.depth);
  }

  for (const record of records) {
    if (drawn.has(record.subagentId)) continue;

    draw(record, 0);
  }

  return rows;
}

/**
 * Read the two subagent values as the page's run reading.
 *
 * @param entities the `entity.subagents` value
 * @param tree the `view.subagentTree` value, or `undefined` when it was not read
 * @returns the reading the section draws
 */
export function subagentReadingOf(entities: unknown, tree: unknown): SubagentReading {
  const records = subagentRecordsOf(entities);

  if (records === null) {
    return { kind: "error", failure: failureOf("malformed", UNREADABLE_RUNS) };
  }

  return { kind: "ready", runs: subagentRowsOf(records, subagentOrderOf(tree)) };
}

/* ------------------------------------------------------------------------- */
/* The removal                                                               */
/* ------------------------------------------------------------------------- */

/** What one removal produced, before it is projected onto the page's arms. */
export type QueueRemoveOutcome =
  /** The engine echoed the row it dropped. */
  | { readonly state: "removed"; readonly itemId: string }
  /** The engine said the row was not there: it had already left. */
  | { readonly state: "already-gone" }
  | { readonly state: "failed"; readonly failure: ConcurrencyFailure };

/**
 * Build the one write this page may perform.
 *
 * The command carries the pair the page shows, so the engine resolves the queue
 * of the conversation the reader is looking at rather than of one a payload
 * named. A transport that throws is a failure rather than an exception, and a
 * reply this build cannot read is `malformed` -- never "already gone", because
 * that would claim the engine stated the row was absent when it stated nothing
 * this host could read.
 *
 * @param invoke the window's command route to the child
 * @returns the removal verb
 */
export function createQueueRemove(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (
  itemId: string,
  pair: { readonly agentId: string; readonly conversationId: string },
) => Promise<QueueRemoveOutcome> {
  return async (itemId, pair) => {
    let reply: CommandReply;

    try {
      reply = await invoke({
        capability: QUEUE_REMOVE_CAPABILITY,
        body: { item_id: itemId },
        runtime: { agent_id: pair.agentId, conversation_id: pair.conversationId },
      });
    } catch {
      return { state: "failed", failure: failureOf("transport", REMOVAL_NOT_SENT) };
    }

    if (!reply.ok) {
      return {
        state: "failed",
        failure: failureOf(
          "engine",
          reply.detail ?? `the removal was refused (${reply.code})`,
          reply.engineText ?? null,
        ),
      };
    }

    if (reply.completion !== "answered") {
      return { state: "failed", failure: failureOf("malformed", UNREADABLE_RECEIPT) };
    }

    const decoded = decodeQueueRemoveReply(reply.data);

    if (decoded.ok) return { state: "removed", itemId: decoded.value.itemId };

    // The engine stating `success: false` means the row had already left; any
    // other problem is a shape this build cannot read.
    if (decoded.problem === "refused") return { state: "already-gone" };

    return { state: "failed", failure: failureOf("malformed", UNREADABLE_RECEIPT) };
  };
}

/* ------------------------------------------------------------------------- */
/* The transcript                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Build the read-only transcript verb.
 *
 * The run's own conversation is what is read, and its parent agent is the agent
 * that owns it. A run that recorded no conversation, or no owner, has nothing
 * this host can read: the parent's messages under the run's name would look like
 * a working transcript while being somebody else's.
 *
 * @param invoke the window's command route to the child
 * @returns the transcript verb
 */
export function createTranscriptRead(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (record: SubagentRecord) => Promise<TranscriptReading> {
  return async (record) => {
    const conversationId = record.conversationId;
    const agentId = record.parentAgentId;

    if (conversationId === null || agentId === null) {
      return {
        ok: false,
        failure: failureOf("refused", "the run recorded no conversation of its own to read"),
      };
    }

    const feed = createConversationFeed({
      invoke,
      target: { agentId, conversationId },
    });

    let page: Awaited<ReturnType<typeof feed.history>>;

    try {
      page = await feed.history(null);
    } catch (error) {
      return {
        ok: false,
        failure: failureOf(
          "transport",
          error instanceof Error && error.message !== "" ? error.message : UNREADABLE_TRANSCRIPT,
        ),
      };
    }

    if (page.error !== null) {
      return { ok: false, failure: failureOf("refused", page.error) };
    }

    const run: TranscriptRun = {
      subagentId: record.subagentId,
      label: record.label,
      state: page.blocks.length === 0 ? "empty" : "ready",
      blocks: page.blocks,
    };

    return { ok: true, runs: [run], selectedId: record.subagentId };
  };
}
