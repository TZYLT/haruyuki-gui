/**
 * One page of a conversation's history, read and parsed in the main process.
 *
 * Why the parse lives here
 *   `@haruyuki/core` is a Node package: its engine transport reaches
 *   `node:module`, so a renderer bundle that value-imports it throws while the
 *   module graph loads -- before React renders, which takes the whole window
 *   down rather than one page. The content model is the only reason the
 *   renderer wanted a value from that package, so the parse moves across the
 *   bridge and the renderer gets blocks as data.
 *
 * Why one function owns the shape
 *   The renderer consumes {@link ConversationHistoryReply}; this module is the
 *   only producer. A second derivation of "what a page is" -- in the renderer,
 *   or in the preload -- would be a second answer to the same question, and the
 *   two would disagree the first time the engine's wire changed.
 *
 * Why the request is validated here and not in the renderer
 *   The payload crossed `ipcRenderer.invoke`, so this process cannot tell a
 *   renderer bug from a hostile one. Only the four documented fields are read,
 *   and a request that does not carry a usable pair is refused before a socket
 *   is touched.
 *
 * Why the page is reversed before parsing
 *   The wire pages newest first (`order: "desc"`, which the request states
 *   explicitly), and a conversation is read oldest first. Reversing one page is
 *   enough because the cursor is the page's oldest message id, not an index.
 *
 * Why the request asks for exactly the page size
 *   The response carries `has_more`, so asking for one extra row and inferring
 *   "there is probably another page" would be a second rule for a fact the wire
 *   already states.
 */

import { createContentModel, type CommandReply, type SourceMessage } from "@haruyuki/core";
import type { Block } from "@haruyuki/protocol";

import {
  CONVERSATION_HISTORY_CHANNEL,
  type ConversationHistoryReply,
  type ConversationHistoryRequest,
} from "../../shared/bridge.js";
import type { ConversationCommandInvoker } from "./conversation.js";

/**
 * The capability a history page reads.
 *
 * Named here, in the one module that issues the call, so the renderer no longer
 * has to know the name at all.
 */
const MESSAGE_LIST = "message.list";

/** How many messages a request without an explicit limit asks for. */
export const HISTORY_PAGE_LIMIT = 50;

/**
 * The largest page this channel accepts.
 *
 * A page is parsed whole and sent as one reply, so an unbounded `limit` would
 * let the renderer ask for a conversation-sized array and hold it in memory on
 * both sides.
 */
const HISTORY_PAGE_MAX_LIMIT = 200;

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface HistoryIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the runtime injects into the registrar. */
export interface ConversationHistoryIpcDeps {
  readonly ipc: HistoryIpcMain;
  /**
   * The command client the runtime already holds.
   *
   * Absent while the composition root supplied none: a request is then answered
   * with a refusal instead of a promise nobody settles.
   */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/** One parsed page, before it becomes the reply. */
export interface ParsedHistoryPage {
  /** The page's blocks, oldest first. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`. */
  readonly cursor: string | null;
}

/** The refusal for a request that names no usable conversation. */
export const HISTORY_BAD_REQUEST = "the history request is malformed" as const;

/** The refusal when the runtime was assembled without a command client. */
export const HISTORY_NO_COMMAND = "the command channel is not available" as const;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read the four documented fields off an untrusted request.
 *
 * The pair is required and both halves must be non-empty: half a conversation
 * is not one, and completing it with a default would be a second source of
 * truth for an id the engine owns. `before` and `limit` are optional because
 * their absence has a defined meaning -- the newest page, and the default size.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the narrow request, or `null` when it is not one
 */
export function readHistoryRequest(raw: unknown): ConversationHistoryRequest | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];

  if (!isNonEmptyString(agentId) || !isNonEmptyString(conversationId)) return null;

  const before = raw["before"];

  if (before !== undefined && !isNonEmptyString(before)) return null;

  const limit = raw["limit"];

  if (limit !== undefined && !isPageLimit(limit)) return null;

  return {
    agentId,
    conversationId,
    ...(before === undefined ? {} : { before }),
    ...(limit === undefined ? {} : { limit }),
  };
}

/** Whether a value is a whole page size in the accepted range. */
function isPageLimit(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= HISTORY_PAGE_MAX_LIMIT
  );
}

/**
 * Turn one history answer into blocks.
 *
 * Accepts the whole response frame as the recorder wrote it as well as the
 * payload the command layer hands back: both carry the three fields read here,
 * and the frame's `type`, `request_id` and `success` are transport facts this
 * mapping does not need.
 *
 * @param response the engine's answer, untrusted
 * @returns the page's blocks and paging facts
 * @throws TypeError when the answer does not carry the three required fields
 */
export function mapMessageListPage(response: unknown): ParsedHistoryPage {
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

  // The model's history path keeps no state between calls, so a fresh model per
  // page is equivalent to calling the parser directly, and that is the exported
  // path by the package's contract.
  const blocks = createContentModel().parseMessages(
    [...messages].reverse() as readonly SourceMessage[],
  );

  return { blocks, hasMore, cursor };
}

/**
 * Read one page from the engine and turn it into the reply the renderer reads.
 *
 * Every failure is a value: the reply's `error` carries the text, so a page
 * can show a refusal without catching anything. The engine's own sentence comes
 * first because it is the only text that can say why a conversation was
 * refused; a parse failure and a thrown call are this side's news and are
 * reported with their own message.
 *
 * @param invoke the command client, or `undefined` when none was injected
 * @param request the validated request
 * @returns the page, or a refusal carrying the reason
 */
export async function readConversationHistoryPage(
  invoke: ConversationCommandInvoker | undefined,
  request: ConversationHistoryRequest,
): Promise<ConversationHistoryReply> {
  if (invoke === undefined) return refused(HISTORY_NO_COMMAND);

  let reply: CommandReply;

  try {
    reply = await invoke({ capability: MESSAGE_LIST, body: requestBody(request) });
  } catch (error) {
    return refused(messageOf(error, "the history request failed"));
  }

  if (!reply.ok) return refused(reply.engineText ?? reply.detail ?? reply.code);

  if (reply.completion !== "answered") return refused("the engine sent no message page");

  try {
    const page = mapMessageListPage(reply.data);

    return {
      blocks: page.blocks,
      hasMore: page.hasMore,
      cursor: page.cursor,
      error: null,
    };
  } catch (error) {
    return refused(messageOf(error, "the message page could not be read"));
  }
}

/**
 * Register the conversation-history channel.
 *
 * Registered next to the runtime channels because the pair being read is the
 * one the runtime settled on, and the command client lives in the same deps.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerConversationHistoryIpc(deps: ConversationHistoryIpcDeps): () => void {
  deps.ipc.handle(CONVERSATION_HISTORY_CHANNEL, async (_event, raw) => {
    const request = readHistoryRequest(raw);

    if (request === null) return refused(HISTORY_BAD_REQUEST);

    return readConversationHistoryPage(deps.invoke, request);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(CONVERSATION_HISTORY_CHANNEL);
  };
}

/** The page request body; the agent is named in the query. */
function requestBody(request: ConversationHistoryRequest): Record<string, unknown> {
  const query: Record<string, unknown> = {
    agent_id: request.agentId,
    limit: request.limit ?? HISTORY_PAGE_LIMIT,
    // Stated rather than left to the engine's default: the mapping reverses the
    // page, and a future default change must not silently flip the conversation.
    order: "desc",
  };

  if (request.before !== undefined) {
    query["before"] = request.before;
  }

  return { conversation_id: request.conversationId, query };
}

/** A reply that carries no page and one reason. */
function refused(error: string): ConversationHistoryReply {
  return { blocks: [], hasMore: false, cursor: null, error };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}
