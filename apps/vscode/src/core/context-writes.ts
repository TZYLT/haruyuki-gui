/**
 * The command replies that complete a conversation's denominator.
 *
 * Why this is a shell module and not part of the store
 *   The store never sees a command. It folds merged engine changes and pages, and
 *   its two writing entries are called by whoever holds the reply. The core owns
 *   the rules -- which field states a ceiling, what an absent field means, which
 *   of the three layers wins -- so this module contains no arithmetic and no
 *   fallback: it reads the reply with the shared readers and files what they
 *   return.
 *
 * Why no capability name is read here
 *   This shell never sends either command itself: the start and the listing are
 *   issued by the panel's host, and their replies pass through the child on the
 *   way back. The shared readers already refuse an answer of the wrong shape -- the
 *   start reader refuses an answer that names no bound runtime, and the listing
 *   reader refuses data with no page of conversations -- so the answer's shape is
 *   what identifies it. Naming a wire command here would put a capability literal
 *   in a module that neither builds nor sends a request, and the name would have to
 *   be corrected in two processes if the wire table ever moved.
 *
 * Why the start reply is read through `mapRuntimeStart`
 *   The ceiling writes carry no conversation id; the bound pair does. The shared
 *   mapping is the same one the conversation page's send path uses, so the
 *   conversation a ceiling is filed under is the conversation the engine said it
 *   started, not the one this process happened to request.
 *
 * Why the start also files a minimal row
 *   The page's selector reads a conversation's context off the conversation
 *   entity, so a ceiling filed for a conversation the store has never been shown
 *   has nowhere to be read from: the start answer can arrive before the first
 *   listing. The row is filed only when nothing is held, because a listing row
 *   carries the activity time this one cannot supply and replacing it would erase
 *   that. `hasMore` is true -- one row is not a listing, so its absences say
 *   nothing about the conversations it does not name.
 *
 * Why the listing is read raw
 *   A conversation row states `context_window_limit` when that conversation was
 *   created with one, and that value is the highest-priority layer of the
 *   denominator. The shell's listing projection drops the raw field and exposes a
 *   camel-cased copy for the picker; the store's own write path reads the raw
 *   field, so this module hands it the engine's rows rather than the projection.
 *
 * Why the page bound is read off the request
 *   `hasMore` is what tells the store a page of rows is not the whole list. The
 *   shell asks for one row more than it shows, so a reply that fills the request
 *   means another page exists; the request is the only place that number is
 *   stated. An unreadable bound is treated as "more may exist", because claiming
 *   a complete list would mark conversations the page did not name as gone.
 *
 * Why an agent-scoped listing is never a whole list
 *   The conversation listing filters on `query.agent_id`, and the store has no
 *   agent parameter: a page it reads as complete marks every conversation it does
 *   not name gone, across every agent. A scoped answer therefore cannot speak for
 *   the table, and the request's own scope is what says so. The cost is that a
 *   deletion is not reported from a page that never claimed to be the table; the
 *   cost of the alternative is a second agent's conversations disappearing from a
 *   listing that was never about them.
 *
 * Nothing here throws: a reply that cannot be read files nothing, which leaves
 * the previous ceilings standing instead of clearing a denominator an earlier
 * answer legitimately set.
 */

import {
  CONTEXT_LIMIT_WRITE_SOURCE,
  listedConversations,
  mapRuntimeStart,
  readContextWindowWrite,
  startContextLimitWrites,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type { ContextView } from "@haruyuki/protocol";

/** What the three writes need from the store they file into. */
export interface ContextWriteSink {
  /** Whether the store already holds this conversation as an entity. */
  holdsConversation(conversationId: string): boolean;
  /**
   * The agent that owns one conversation, when the store has learned it.
   *
   * A window write files its number under the pair, not the id alone: the
   * implicit `default` conversation exists once per agent, so an unowned row is
   * another agent's denominator. The store's own membership rule answers this;
   * rebuilding it from the conversation table would be a second rule.
   */
  conversationAgentOf?(conversationId: string): string | null;
  /** File one layer of one conversation's context ceiling, under its owner. */
  setContextLimit(
    conversationId: string,
    limit: number | null,
    source: ContextView["source"],
    agentId?: string,
  ): void;
  /** File one page of raw engine conversation rows. */
  ingestConversations(rows: readonly Readonly<Record<string, unknown>>[], hasMore: boolean): void;
}

/**
 * The conversation a start request targets.
 *
 * @param call the validated command
 * @returns its requested conversation id, or `null` when it named none
 */
function requestedConversation(call: CommandCall): string | null {
  const id = call.runtime?.conversation_id;

  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The page size a listing request asked for.
 *
 * @param call the validated command
 * @returns the requested limit, or `null` when the request states no usable one
 */
function requestedLimit(call: CommandCall): number | null {
  const query = call.body["query"];

  if (typeof query !== "object" || query === null) return null;

  const limit = (query as Record<string, unknown>)["limit"];

  return typeof limit === "number" && Number.isFinite(limit) && limit > 0 ? limit : null;
}

/**
 * The agent one listing request is scoped to, or `null` when it names none.
 *
 * The conversation listing filters on `query.agent_id`, and both shells always
 * send one: the answer is that agent's conversations, not the table's. The
 * store's `ingest` has no agent parameter, so a page read as complete would mark
 * every conversation it did not name gone -- including another agent's. The scope
 * is therefore read off the request, because the request is the only place that
 * says what the answer is a page of.
 *
 * @param call the validated command
 * @returns the agent id, or `null` for a listing of the whole table
 */
function requestedAgentScope(call: CommandCall): string | null {
  const query = call.body["query"];

  if (typeof query !== "object" || query === null) return null;

  const agentId = (query as Record<string, unknown>)["agent_id"];

  return typeof agentId === "string" && agentId !== "" ? agentId : null;
}

/**
 * File the ceiling layers a start answer states.
 *
 * A reply that states no layer files nothing: an absent key is not an
 * instruction to clear a ceiling an earlier answer put in place. A layer that
 * stated an unusable value arrives as `limit: null` and clears only that layer.
 *
 * @param sink the store's writing entries
 * @param call the command the reply answers
 * @param reply the engine's answer
 */
export function fileRuntimeStart(
  sink: ContextWriteSink,
  call: CommandCall,
  reply: CommandReply,
): void {
  const requested = requestedConversation(call);

  const bound = mapRuntimeStart(reply, { known: null, conversationId: requested ?? "" });

  // A start that was written but never answered, or one that named no agent,
  // names no conversation either. There is nowhere to file a ceiling, and
  // guessing the requested id would put a number on a conversation the engine may
  // not have started.
  if (!bound.ok || bound.pair.conversationId === "") return;

  const writes = startContextLimitWrites(reply);

  if (writes.length === 0) return;

  const conversationId = bound.pair.conversationId;

  // The page reads its figures off the conversation entity, so a ceiling filed
  // for a conversation the store has never been shown would be stored and never
  // drawn. A listing may not have arrived yet; the answer itself names the pair.
  if (!sink.holdsConversation(conversationId)) {
    sink.ingestConversations([{ id: conversationId, agent_id: bound.pair.agentId }], true);
  }

  for (const write of writes) {
    sink.setContextLimit(conversationId, write.limit, write.source);
  }
}

/**
 * File the conversation rows a listing answer carries.
 *
 * @param sink the store's writing entries
 * @param call the command the reply answers
 * @param reply the engine's answer
 */
export function fileConversationPage(
  sink: ContextWriteSink,
  call: CommandCall,
  reply: CommandReply,
): void {
  const rows = listedConversations(reply);

  if (rows === null) return;

  const limit = requestedLimit(call);

  // The shared reader hands back the array as it arrived. The store's table takes
  // records and refuses a row that is not one; dropping the non-records here is
  // the same refusal one step earlier, and the page bound is still read off the
  // array as the engine sent it.
  const records = rows.filter(
    (row): row is Readonly<Record<string, unknown>> =>
      typeof row === "object" && row !== null && !Array.isArray(row),
  );

  // `hasMore` decides whether the store may mark unnamed conversations as gone.
  // With no readable bound the answer is not known to be the whole list, so it
  // says nothing about the rows it did not carry. An agent-scoped listing is not
  // the whole table either: the store's `ingest` marks every id the page omits,
  // and the rows another agent owns are absent from this page by construction.
  // Only a listing that names no agent may claim completeness.
  const scoped = requestedAgentScope(call) !== null;

  sink.ingestConversations(records, scoped || limit === null || rows.length >= limit);
}

/**
 * File the window one confirmed context write stated.
 *
 * The engine's answer proves the engine moved; the store is what the context page
 * divides by, so the number the call carried is filed under the layer the reader
 * wrote and the conversation's owner. A reply that was not answered proves
 * nothing and files nothing, and a call of another shape is not this write at all.
 *
 * The owner of a conversation write is the store's own knowledge, because the
 * engine's update body does not carry it and guessing would file another agent's
 * `default`. The agent's own conversation is the reverse: it is never listed, so
 * the call itself names the agent it was written for.
 *
 * @param sink the store's writing entries
 * @param call the command the reply answers
 * @param reply the engine's answer
 */
export function fileContextWindowWrite(
  sink: ContextWriteSink,
  call: CommandCall,
  reply: CommandReply,
): void {
  if (!reply.ok || reply.completion !== "answered") return;

  const write = readContextWindowWrite(call);

  if (write === null) return;

  const conversationId = write.agentOwned ? "default" : write.conversationId;
  const agentId = write.agentOwned
    ? write.agentId
    : (sink.conversationAgentOf?.(write.conversationId) ?? undefined);

  // The shared `default` id is only meaningful with its owner. Filing it unowned
  // would hand one agent's window to whichever agent's page read the id next,
  // which is the misattribution the pair-scoped denominator exists to prevent.
  if (conversationId === "default" && agentId === undefined) return;

  // The page reads its figures off the conversation entity, so a ceiling filed
  // for a conversation the store has never been shown would be stored and never
  // drawn. A listing may not have arrived yet; the write itself names the pair.
  if (!sink.holdsConversation(conversationId)) {
    sink.ingestConversations(
      [{ id: conversationId, ...(agentId === undefined ? {} : { agent_id: agentId }) }],
      true,
    );
  }

  sink.setContextLimit(conversationId, write.tokens, CONTEXT_LIMIT_WRITE_SOURCE, agentId);
}

/**
 * Offer one command reply to all three completion paths.
 *
 * @param sink the store's writing entries
 * @param call the command the reply answers
 * @param reply the engine's answer
 */
export function fileContextWrites(
  sink: ContextWriteSink,
  call: CommandCall,
  reply: CommandReply,
): void {
  fileRuntimeStart(sink, call, reply);
  fileConversationPage(sink, call, reply);
  fileContextWindowWrite(sink, call, reply);
}
