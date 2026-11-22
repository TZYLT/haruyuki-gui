/**
 * Which conversation the panel shows, and how one page of its history is read.
 *
 * Which conversation, and where that rule lives
 *   The rule is the desktop shell's, in `apps/desktop/src/main/runtime/conversation.ts`:
 *   the first agent the engine lists, and that agent's agent-direct conversation,
 *   whose id is the engine's own convention `default`. The listing of that agent's
 *   conversations is still asked -- an engine that cannot list them is not one
 *   whose history this host should promise -- but the rows it answers are the
 *   agent's *named* conversations and leave the default one out, so a pair taken
 *   from a row would be some other conversation. A panel module may not import the
 *   desktop one (the boundary matrix forbids that direction) and a shared home for
 *   the rule belongs to a package this change does not own, so this module states
 *   the same rule in one place on this side. Nothing here is a second derivation:
 *   the ids, the order of the two questions and the reading of both answers are the
 *   desktop shell's, and this note is the record of where they came from.
 *
 * Why one attempt per ready child, and why a failure is a value
 *   There is one resolution per child that reached `ready`. A retry loop would
 *   turn a broken engine into a busy command channel, and asking again after an
 *   engine answered "no agents" is asking a question whose answer is already
 *   final. So the pair is a cell: `null` plus `settled` is the real answer "this
 *   engine names no conversation", and the next attempt comes with the next child.
 *
 * Why the parse is here rather than in the panel
 *   `@haruyuki/core` is a Node package: its engine transport reaches `node:module`,
 *   so the panel -- a browser context -- cannot value-import it. The content model
 *   is the only value the page would want from that package, so the parse happens
 *   in this host process and the page receives blocks as data.
 *
 * Why the page is reversed before parsing
 *   The engine pages newest first (the request states `order: "desc"`), and a
 *   conversation is read oldest first. One reversed page is enough because the
 *   cursor is the page's oldest message id, not an index.
 */

import {
  createContentModel,
  type CommandCall,
  type CommandReply,
  type SourceMessage,
} from "@haruyuki/core";
import type { Block } from "@haruyuki/protocol";

import { AGENT_LIST, CONVERSATION_LIST, MESSAGE_LIST } from "./conversation-commands.js";

/** The engine's id for an agent's primary conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * How many messages one page asks for.
 *
 * The page size belongs to this module, not to the panel: a request names what
 * precedes a cursor and nothing else, so the two sides cannot disagree about how
 * big a page is.
 */
const HISTORY_PAGE_LIMIT = 50;

/** One agent and its conversation, in the engine's own words. */
export interface ConversationIdentity {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for that agent's conversation. */
  readonly conversationId: string;
}

/** One page of history, with a failure arm so a caller never has to catch. */
export interface ConversationHistoryReply {
  /** The page's blocks, oldest first. Empty when `error` is set. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`. */
  readonly cursor: string | null;
  /** Why the page could not be read, or `null` when it could. */
  readonly error: string | null;
}

/** One command, as this host issues it. The pipe answers failures as values. */
export type ConversationInvoker = (call: CommandCall) => Promise<CommandReply>;

/** Diagnostic sink: codes and ids, never message content. */
export type ConversationLog = (code: string, detail?: Record<string, unknown>) => void;

/** Called once whenever a resolution settles, with or without an identity. */
export type ConversationListener = () => void;

/** The resolved conversation, and the two questions a page asks about it. */
export interface ConversationFeed {
  /** The pair the last resolution settled on, or `null` when it settled on none. */
  readonly identity: ConversationIdentity | null;

  /**
   * Whether a resolution has finished.
   *
   * Distinguishes "the engine named no conversation" from "nobody has asked
   * yet": a page that treated the second as the first would show its
   * permanently-unavailable state while the answer was still on its way.
   */
  readonly settled: boolean;

  /**
   * Resolve which conversation this host shows.
   *
   * One attempt per call, and a failure is a value: the feed settles with no
   * identity rather than rejecting.
   */
  resolve(): Promise<void>;

  /**
   * Take a pair the chat half created, and announce it.
   *
   * A first send on a fresh home creates the agent the listing could not find,
   * so the pair exists only after that send. Without this the page stays in its
   * "no conversation" state for the rest of the session and shows neither the
   * message just sent nor the answer to it -- the send works and the window
   * looks empty, which reads as a broken panel rather than as a starting one.
   *
   * @param pair the runtime the chat half bound
   */
  adopt(pair: ConversationIdentity): void;

  /**
   * Read one page of history.
   *
   * @param before the oldest message id already held, or `null` for the newest page
   * @returns the page, or a refusal carrying the reason
   */
  history(before: string | null): Promise<ConversationHistoryReply>;

  /**
   * Observe settlements.
   *
   * @param listener called synchronously after a resolution settles
   * @returns a function that removes this listener; calling it twice is safe
   */
  subscribe(listener: ConversationListener): () => void;
}

/** The page a message-list answer is read into, before it becomes the reply. */
interface ParsedHistoryPage {
  readonly blocks: readonly Block[];
  readonly hasMore: boolean;
  readonly cursor: string | null;
}

/**
 * Build the conversation feed over one command client.
 *
 * @param options the command client and the diagnostic sink
 * @returns the feed the panel's conversation is read through
 */
export function createConversationFeed(options: {
  readonly invoke: ConversationInvoker;
  readonly log?: ConversationLog;
}): ConversationFeed {
  const log = options.log ?? ((): void => undefined);

  let identity: ConversationIdentity | null = null;
  let settled = false;

  const listeners = new Set<ConversationListener>();

  /**
   * Publish one settled answer, and tell whoever is listening.
   *
   * The listeners are copied before they are walked: one that unsubscribes while
   * being called must not change the set this loop is iterating.
   *
   * @param pair the pair, or `null` when the engine named none
   */
  function settle(pair: ConversationIdentity | null): void {
    identity = pair;
    settled = true;

    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // One reader's bug must not skip the others, and there is no log here
        // that could say more than the fact that a listener threw.
      }
    }
  }

  /** Take a pair the chat half created, and tell every listener. */
  function adopt(pair: ConversationIdentity): void {
    // A pair equal to the settled one is the chat half reporting a bind the feed
    // already knew about; announcing it again would re-render a page for nothing.
    if (
      identity !== null &&
      identity.agentId === pair.agentId &&
      identity.conversationId === pair.conversationId
    ) {
      return;
    }

    identity = pair;
    settled = true;

    for (const listener of [...listeners]) listener();
  }

  async function resolve(): Promise<void> {
    // A new resolution replaces the last answer rather than layering on it: a
    // child started after a crash may serve a different home, and a pair kept
    // from the old one would point the page at a conversation this engine does
    // not have. Nothing is announced for the cleared cell: "not known yet" is
    // not an answer a page can draw.
    identity = null;
    settled = false;

    const agents = await ask(options.invoke, AGENT_LIST, {});

    const agentId = agents === null ? null : firstListedAgent(agents);

    if (agentId === null) {
      log("CONVERSATION_NONE", { reason: "the engine listed no agent" });
      settle(null);

      return;
    }

    const conversations = await ask(options.invoke, CONVERSATION_LIST, {
      query: { agent_id: agentId },
    });

    if (conversations === null || listedConversations(conversations) === null) {
      log("CONVERSATION_NONE", { reason: "the agent's conversations could not be listed" });
      settle(null);

      return;
    }

    log("CONVERSATION_RESOLVED", { agentId });
    settle({ agentId, conversationId: DEFAULT_CONVERSATION_ID });
  }

  async function history(before: string | null): Promise<ConversationHistoryReply> {
    if (!settled) return refused("the conversation is not known yet");

    const pair = identity;

    if (pair === null) return refused("the engine named no conversation to read");

    const reply = await ask(options.invoke, MESSAGE_LIST, requestBody(pair, before));

    // A page that comes back empty is indistinguishable from one the engine
    // refused unless the answer is written down: an empty conversation is a real
    // state and the reader has to be able to tell the two apart.
    log("CONVERSATION_HISTORY", {
      ok: reply === null ? null : reply.ok,
      ...(reply === null || reply.ok ? {} : { code: reply.code }),
    });

    if (reply === null) return refused("the history request failed");

    // The engine's own sentence first: it is the only text that can say why a
    // conversation was refused. A parse failure and a thrown call are this side's
    // news and carry their own message.
    if (!reply.ok) return refused(reply.engineText ?? reply.detail ?? reply.code);

    if (reply.completion !== "answered") return refused("the engine sent no message page");

    try {
      const page = mapMessageListPage(reply.data);

      // What the page is about to draw, by length rather than by text: a reader
      // seeing doubled words needs to know whether this process produced them or
      // was handed them, and only these two numbers can say that.
      log("CONVERSATION_HISTORY_BLOCKS", {
        blocks: page.blocks.length,
        textLength: page.blocks.reduce(
          (total, block) => total + (block.type === "text" ? block.text.length : 0),
          0,
        ),
      });

      return { blocks: page.blocks, hasMore: page.hasMore, cursor: page.cursor, error: null };
    } catch (error) {
      return refused(messageOf(error, "the message page could not be read"));
    }
  }

  return {
    get identity(): ConversationIdentity | null {
      return identity;
    },

    get settled(): boolean {
      return settled;
    },

    resolve,
    adopt,
    history,

    subscribe(listener: ConversationListener): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },
  };
}

/**
 * The agent the panel should show, read from an agent-list reply.
 *
 * The first row is the choice. Skipping a row because it looks malformed and
 * using the next one would be a second selection rule; a reply whose first row
 * cannot be read is reported as unread, which is what it is.
 *
 * @param reply the command's answer, untrusted
 * @returns the agent id, or `null` when the reply names no usable agent
 */
function firstListedAgent(reply: CommandReply): string | null {
  const data = answeredData(reply);
  const agents = data?.["agents"];

  if (!Array.isArray(agents) || agents.length === 0) return null;

  const first: unknown = agents[0];

  if (!isRecord(first)) return null;

  const id = first["id"];

  return typeof id === "string" && id !== "" ? id : null;
}

/** The rows a conversation-list reply carries, or `null` when it answered none. */
function listedConversations(reply: CommandReply): readonly unknown[] | null {
  const data = answeredData(reply);
  const conversations = data?.["conversations"];

  return Array.isArray(conversations) ? conversations : null;
}

/** A reply's payload, or `null` when the reply did not answer. */
function answeredData(reply: CommandReply): Record<string, unknown> | null {
  if (!reply.ok || reply.completion !== "answered") return null;

  return isRecord(reply.data) ? reply.data : null;
}

/**
 * Turn one message-list answer into blocks.
 *
 * Accepts the response frame as the engine wrote it as well as the payload the
 * command layer hands back: both carry the three fields read here, and the
 * frame's own `type`, `request_id` and `success` are transport facts this
 * mapping does not need.
 *
 * @param response the engine's answer, untrusted
 * @returns the page's blocks and paging facts
 * @throws TypeError when the answer does not carry the three required fields
 */
function mapMessageListPage(response: unknown): ParsedHistoryPage {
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
  // page is equivalent to calling the parser directly, which is the exported
  // path by the package's contract.
  const blocks = createContentModel().parseMessages(
    [...messages].reverse() as readonly SourceMessage[],
  );

  return { blocks, hasMore, cursor };
}

/**
 * The body one page request carries; the agent is named in the query.
 *
 * `limit` and `order` are stated rather than left to the engine's defaults: the
 * mapping reverses the page, so a future default change must not silently flip
 * the conversation.
 *
 * @param pair the conversation to read
 * @param before the page's upper bound, or `null` for the newest page
 * @returns the command body
 */
function requestBody(pair: ConversationIdentity, before: string | null): Record<string, unknown> {
  const query: Record<string, unknown> = {
    agent_id: pair.agentId,
    limit: HISTORY_PAGE_LIMIT,
    order: "desc",
  };

  if (before !== null) query["before"] = before;

  return { conversation_id: pair.conversationId, query };
}

/** One command, with a thrown call counted as an unanswered one. */
async function ask(
  invoke: ConversationInvoker,
  capability: string,
  body: Record<string, unknown>,
): Promise<CommandReply | null> {
  try {
    return await invoke({ capability, body });
  } catch {
    // The pipe promises a failure arm rather than a rejection; a throw here means
    // a wiring bug. It is still one more way the question went unanswered, and a
    // conversation feed is not the place to raise it: `null` records "no answer".
    return null;
  }
}

/** A reply that carries no page and one reason. */
function refused(error: string): ConversationHistoryReply {
  return { blocks: [], hasMore: false, cursor: null, error };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/**
 * @param value any value
 * @returns whether it is a non-array object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
