/**
 * One page of a conversation's history, read off the engine's `message.list`
 * answer.
 *
 * Why the mapping lives in the core package
 *   Both shells receive the same frame for the same question: `messages` newest
 *   first, a `has_more` flag and a `next_before` cursor. Reading it is a
 *   property of the wire, not of the process that asked, so the reading lives
 *   here once and each shell keeps only the call that produced the answer. A
 *   second copy in a shell would drift from this one the first time the frame's
 *   fields changed, and the two shells would then disagree about the same
 *   conversation.
 *
 * Why the page is reversed here
 *   The request states `order: "desc"` because the engine pages newest first,
 *   and a conversation is read oldest first. Reversing one page is enough
 *   because the cursor is the page's oldest message id, not an index.
 *
 * Why the parse goes through the content model
 *   The model is the single reader of a wire message: the live path and the
 *   history path produce the same block shapes, so a page rendered from history
 *   is the same page a reader watched arrive. The history path keeps no state
 *   between calls, which is why a fresh model per page is equivalent to calling
 *   the parser directly, and that is the exported path by the package's
 *   contract.
 *
 * Why a malformed answer throws rather than returning an empty page
 *   An empty conversation and an answer this side could not read are different
 *   facts, and only the caller knows which one its surface can explain. A
 *   `TypeError` naming the missing field lets it say so; an empty page would
 *   render a conversation the reader never had.
 */

import type { Block } from "@haruyuki/protocol";

import { collectHistoryReminders, type HistoryReminderPart } from "../content/history.js";
import { createContentModel } from "../content/index.js";
import type { SourceMessage } from "../content/types.js";

/** One parsed page, before a shell turns it into its own reply shape. */
export interface ParsedHistoryPage {
  /** The page's blocks, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`. */
  readonly cursor: string | null;
  /**
   * The reminders the page carries, only when the caller asked for them.
   *
   * Absent means the read did not look, which is the default and what every
   * existing caller relies on: a reminder belongs to the agent's context, not to
   * the conversation a reader is shown, so it reaches a surface only when that
   * surface opted in. An empty array is the opt-in's other answer -- the page was
   * read and carried none.
   */
  readonly reminders?: readonly HistoryReminderPart[];
}

/**
 * What one read may additionally ask for.
 *
 * One option and not a second function: the paging facts, the strictness and the
 * reversal are the same question either way, and a second reader would drift from
 * this one the first time the wire changed.
 */
export interface MessageListReadOptions {
  /**
   * Read the page's reminders as well.
   *
   * Off by default. The blocks are unchanged whatever this says: turning it on
   * adds {@link ParsedHistoryPage.reminders} beside them and never puts a
   * reminder into a block.
   */
  readonly includeReminders?: boolean;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Turn one message-list answer into blocks.
 *
 * Accepts the whole response frame as the recorder wrote it as well as the
 * payload the command layer hands back: both carry the three fields read here,
 * and the frame's `type`, `request_id` and `success` are transport facts this
 * mapping does not need.
 *
 * @param response the engine's answer, untrusted
 * @param options what the caller additionally wants read; blocks alone by default
 * @returns the page's blocks and paging facts
 * @throws TypeError when the answer does not carry the three required fields
 */
export function mapMessageListPage(
  response: unknown,
  options: MessageListReadOptions = {},
): ParsedHistoryPage {
  if (!isRecord(response)) {
    throw new TypeError("the history answer carried no page object");
  }

  const messages = response["messages"];

  if (!Array.isArray(messages)) {
    throw new TypeError("the history answer carried no message array");
  }

  const hasMore = response["has_more"];

  if (typeof hasMore !== "boolean") {
    throw new TypeError("the history answer carried no has_more flag");
  }

  const cursor = response["next_before"];

  if (cursor !== null && typeof cursor !== "string") {
    throw new TypeError("the history answer carried no next_before cursor");
  }

  const ordered = [...messages].reverse() as readonly SourceMessage[];
  const blocks = createContentModel().parseMessages(ordered);

  if (options.includeReminders !== true) {
    return { blocks, hasMore, cursor };
  }

  // The reminders are read off the same reversed page, so their anchors are the
  // page's own order. They are separate from the blocks on purpose: the blocks
  // were already stripped, and putting a reminder back into one would undo the
  // cleaning every other caller depends on.
  return { blocks, hasMore, cursor, reminders: collectHistoryReminders(ordered) };
}
