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
  firstListedAgent,
  listedConversations,
  mapMessageListPage,
  type CommandCall,
  type CommandReply,
  type ParsedHistoryPage,
} from "@haruyuki/core";
import type { Block } from "@haruyuki/protocol";

import { AGENT_LIST, CONVERSATION_LIST, MESSAGE_LIST } from "./conversation-commands.js";

/**
 * The two row pickers and the message-list page mapping are the shared ones:
 * each is a reading of a frame's shape rather than of this process, so each
 * lives in `@haruyuki/core` and this module keeps only the calls. Re-exported
 * under the names this module's callers already import.
 */
export { firstListedAgent, listedConversations, mapMessageListPage };
export type { ParsedHistoryPage };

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
  /**
   * The page's reminders, only when the read asked for them.
   *
   * Absent is "this read did not look", which is every request the page's own feed
   * makes: a reminder is the agent's context and the blocks never hold one. A read
   * that opted in gains this beside the blocks, and an empty array is its other
   * answer -- the page was read and carried none.
   */
  readonly reminders?: readonly ConversationReminderReading[];
}

/**
 * One reminder, anchored to the message that carried it.
 *
 * The blocks cannot produce it: the text was cleaned out of them before they were
 * built. `messageId` is the id that message's blocks carry, so a surface can put
 * the reminder beside its turn rather than at the end of the conversation.
 */
export interface ConversationReminderReading {
  /** The message the reminder arrived in. */
  readonly messageId: string;
  /** The reminder's text, trimmed and decoded once; never the markers. */
  readonly text: string;
}

/** What one history read may additionally ask for. */
export interface ConversationHistoryReadOptions {
  /**
   * Read the page's reminders as well.
   *
   * Off by default. The blocks are the same whatever this says: turning it on adds
   * {@link ConversationHistoryReply.reminders} beside them and never puts a
   * reminder into a block.
   */
  readonly includeReminders?: boolean;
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
   * @param conversationId the conversation to read, or `null` for the one this
   *   panel shows. A subagent's transcript names the run's own conversation, and
   *   it is read with the same agent: a run belongs to the agent that spawned it.
   *   The panel's own conversation is **not** substituted when the named one
   *   cannot be read -- showing the reader the conversation they were already
   *   reading and calling it the subagent's would be a quieter lie than an
   *   error, and the two are indistinguishable on screen.
   * @param options what the read additionally wants; blocks alone by default
   * @returns the page, or a refusal carrying the reason
   */
  history(
    before: string | null,
    conversationId?: string | null,
    options?: ConversationHistoryReadOptions,
  ): Promise<ConversationHistoryReply>;

  /**
   * Observe settlements.
   *
   * @param listener called synchronously after a resolution settles
   * @returns a function that removes this listener; calling it twice is safe
   */
  subscribe(listener: ConversationListener): () => void;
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
  readonly target?: ConversationIdentity;
  /**
   * The child activation this feed's answers belong to.
   *
   * A restart or a home adoption moves it. An answer that arrives after the move
   * was produced by a process this panel is no longer showing, so it is dropped
   * rather than settled: the same ids in a new home are different conversations,
   * and a page that drew the old one would be showing one home's history under
   * another home's tab. Absent means the feed never goes stale.
   */
  readonly generation?: () => number;
}): ConversationFeed {
  const log = options.log ?? ((): void => undefined);
  const generation = options.generation ?? ((): number => 0);

  let identity: ConversationIdentity | null = options.target ?? null;
  let settled = options.target !== undefined;

  /**
   * Which resolution may still speak.
   *
   * A second `resolve` replaces the first answer instead of layering on it, and
   * the first one may still be waiting on the child. The epoch is what lets the
   * late answer be discarded instead of overwriting the newer one.
   */
  let epoch = 0;

  const listeners = new Set<ConversationListener>();

  /** Whether one resolution is still the one this feed is waiting for. */
  function current(mine: number, startedIn: number): boolean {
    return mine === epoch && startedIn === generation();
  }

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

    // The bind is newer news than any resolution still in flight: a late listing
    // must not replace the pair the engine just confirmed.
    epoch += 1;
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
    const mine = ++epoch;
    const startedIn = generation();

    identity = null;
    settled = false;

    const agents = await ask(options.invoke, AGENT_LIST, {});

    if (!current(mine, startedIn)) return;

    const agentId = agents === null ? null : firstListedAgent(agents);

    if (agentId === null) {
      log("CONVERSATION_NONE", { reason: "the engine listed no agent" });
      settle(null);

      return;
    }

    const conversations = await ask(options.invoke, CONVERSATION_LIST, {
      query: { agent_id: agentId },
    });

    if (!current(mine, startedIn)) return;

    if (conversations === null || listedConversations(conversations) === null) {
      log("CONVERSATION_NONE", { reason: "the agent's conversations could not be listed" });
      settle(null);

      return;
    }

    log("CONVERSATION_RESOLVED", { agentId });
    settle({ agentId, conversationId: DEFAULT_CONVERSATION_ID });
  }

  async function history(
    before: string | null,
    conversationId: string | null = null,
    readOptions: ConversationHistoryReadOptions = {},
  ): Promise<ConversationHistoryReply> {
    if (!settled) return refused("the conversation is not known yet");

    const pair = identity;

    if (pair === null) return refused("the engine named no conversation to read");

    // A page of history is about the conversation this feed is showing. When
    // either the binding or the child activation moves before the answer lands,
    // the page describes something the reader is no longer looking at.
    const mine = epoch;
    const startedIn = generation();

    // A read that names a conversation reads exactly that one. When it cannot be
    // read the answer is a refusal, never the panel's own conversation: the
    // reader asked for one run's transcript, and handing them the conversation
    // behind the panel would look like a working transcript of the wrong thing.
    const target =
      conversationId === null || conversationId === pair.conversationId
        ? pair
        : { agentId: pair.agentId, conversationId };

    const reply = await ask(options.invoke, MESSAGE_LIST, requestBody(target, before));

    if (!current(mine, startedIn))
      return refused("the conversation changed while this page was read");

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
      const page = mapMessageListPage(
        reply.data,
        readOptions.includeReminders === true ? { includeReminders: true } : {},
      );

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

      return {
        blocks: page.blocks,
        hasMore: page.hasMore,
        cursor: page.cursor,
        error: null,
        // Only the opt-in read gains a reading; a read that did not ask keeps the
        // reply shape it always had.
        ...(page.reminders === undefined
          ? {}
          : {
              reminders: page.reminders.map((reminder) => ({
                messageId: reminder.messageId,
                text: reminder.text,
              })),
            }),
      };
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
    include_out_of_context: true,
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
