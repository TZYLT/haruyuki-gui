/**
 * The agent and conversation a listing answer names.
 *
 * Why these pickers are shared
 *   Both shells answer the same question the same way: the first agent the
 *   engine lists is the one to show, and the conversation listing is read for
 *   whether it answered at all rather than for a row. The selection rule is a
 *   fact about the engine's listings, not about the process asking, so it lives
 *   here once. A second copy in a shell is a second selection rule, and the two
 *   shells would show different agents from the same engine the first time one
 *   of them was edited.
 *
 * Why the first row is the choice
 *   Skipping a row because it looks malformed and using the next one would be a
 *   second selection rule; a reply whose first row cannot be read is reported as
 *   unread, which is what it is. Remembering a "preferred" agent instead would
 *   be a preference the user never stated.
 *
 * Why an unanswered reply is `null` rather than an empty list
 *   "The engine answered no rows" and "the engine did not answer" are different
 *   facts, and only the caller knows which one its surface can explain. The
 *   helpers return `null` for the second so a caller cannot silently render it
 *   as the first.
 *
 * Why the listing row keeps its window
 *   A conversation row states `context_window_limit` when that conversation was
 *   created with one, and that value is the highest-priority layer of the context
 *   denominator. Dropping it here would leave the store with nothing to divide by
 *   even though the engine answered with the number, so the projection carries it
 *   as an optional field rather than a nullable one: absent means "this row states
 *   no window", which is what the engine itself means by omitting the key.
 */

import type { ConversationListRow, ConversationTarget } from "@haruyuki/protocol";
export type {
  ConversationListPage,
  ConversationListRow,
  ConversationTarget,
} from "@haruyuki/protocol";

import type { CommandCall, CommandReply } from "../command/types.js";
import { conversationWindow } from "../session/context-window.js";

/**
 * One listing row, plus the window the engine stated for its conversation.
 *
 * The engine writes `context_window_limit` into a conversation row only when that
 * conversation was created with one, so the field is optional here rather than
 * nullable: a missing key says "this row states no window", and a `null` would be
 * a second way to say the same thing - two spellings that a consumer would
 * eventually read differently.
 *
 * A stated value that names no usable ceiling (a string, a zero) is not carried
 * either: it is not a ceiling, and offering it as one would invite a division by
 * it. The store reads the raw row when it needs to distinguish the two.
 */
export interface ListedConversationRow extends ConversationListRow {
  /** The window this conversation's record states, when it states a usable one. */
  readonly contextWindowLimit?: number;
}

/**
 * One page of rows, with the window each stated row carries.
 *
 * Structural rather than a second listing contract: a caller that only draws
 * titles can keep treating this as {@link ConversationListPage}, and a caller
 * that files denominators can read the optional field.
 */
export type ListedConversationPage =
  | {
      readonly ok: true;
      readonly rows: readonly ListedConversationRow[];
      readonly next: string | null;
    }
  | { readonly ok: false; readonly reason: string };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A reply's payload, or `null` when the reply did not answer.
 *
 * @param reply the command's answer, untrusted
 * @returns the payload object, or `null` for a refusal or a non-answered arm
 */
function answeredData(reply: CommandReply): Record<string, unknown> | null {
  if (!reply.ok || reply.completion !== "answered") return null;

  return isRecord(reply.data) ? reply.data : null;
}

/**
 * The agent the shell should show, read from an `agent.list` reply.
 *
 * The first row is the choice. Skipping a row because it looks malformed and using the
 * next one would be a second selection rule; a reply whose first row cannot be read is
 * reported as unread, which is what it is.
 *
 * @param reply the command's answer, untrusted
 * @returns the agent id, or `null` when the reply names no usable agent
 */
export function firstListedAgent(reply: CommandReply): string | null {
  const data = answeredData(reply);
  const agents = data?.["agents"];

  if (!Array.isArray(agents) || agents.length === 0) return null;

  const first: unknown = agents[0];

  if (!isRecord(first)) return null;

  const id = first["id"];

  return typeof id === "string" && id !== "" ? id : null;
}

/**
 * The rows a `conversation.list` reply carries, or `null` when it did not answer one.
 *
 * @param reply the command's answer, untrusted
 * @returns the listing rows, or `null` when the reply carried no listing
 */
export function listedConversations(reply: CommandReply): readonly unknown[] | null {
  const data = answeredData(reply);
  const conversations = data?.["conversations"];

  return Array.isArray(conversations) ? conversations : null;
}

const CONVERSATION_LIST_PAGE_SIZE = 50;

/**
 * Read one page from the engine. The extra row is the lookahead; the last
 * displayed row is the cursor, so the lookahead also appears on the next page.
 */
export async function listConversationPage(
  invoke: (call: CommandCall) => Promise<CommandReply>,
  primary: ConversationTarget | null,
  after: string | null,
): Promise<ListedConversationPage> {
  const pageSize = after === null ? CONVERSATION_LIST_PAGE_SIZE - 1 : CONVERSATION_LIST_PAGE_SIZE;

  try {
    let target = primary;

    if (target === null) {
      const reply = await invoke({ capability: "agent.list", body: {} });

      if (!reply.ok) return { ok: false, reason: reply.engineText ?? reply.detail ?? reply.code };

      const rows = answeredData(reply)?.["agents"];

      if (Array.isArray(rows) && rows.length === 0) return { ok: true, rows: [], next: null };

      const agentId = firstListedAgent(reply);

      if (agentId === null) return { ok: false, reason: "The engine returned no usable agent." };
      target = { agentId, conversationId: "default" };
    }

    const { agentId } = target;
    const reply = await invoke({
      capability: "conversation.list",
      body: {
        query: {
          agent_id: agentId,
          include_hidden: false,
          limit: CONVERSATION_LIST_PAGE_SIZE + 1,
          order: "desc",
          ...(after === null ? {} : { after }),
        },
      },
    });

    if (!reply.ok) {
      return { ok: false, reason: reply.engineText ?? reply.detail ?? reply.code };
    }

    const listed = listedConversations(reply);
    const page = listed?.slice(0, pageSize);

    if (page === undefined)
      return { ok: false, reason: "The engine returned no conversation list." };

    const rows: ListedConversationRow[] = [];
    let lastId: string | null = null;

    for (const value of page) {
      if (!isRecord(value) || typeof value["id"] !== "string" || value["id"] === "") {
        return { ok: false, reason: "The engine returned a conversation without an id." };
      }

      const id = value["id"];
      lastId = id;

      if (id === target.conversationId) continue;

      const title = [value["title"], value["summary"]].find(
        (candidate): candidate is string =>
          typeof candidate === "string" && candidate.trim() !== "",
      );

      const window = conversationWindow(value);

      rows.push({
        agentId,
        conversationId: id,
        title: title ?? null,
        // Only a stated, usable window becomes a key. The engine omits the field
        // when the conversation was created without one, and this projection
        // keeps that spelling instead of adding a `null` that a consumer would
        // have to interpret.
        ...(window.stated && window.window !== null ? { contextWindowLimit: window.window } : {}),
      });
    }

    // Agent-direct mode is addressable even though the engine omits it from the listing.
    if (after === null) rows.unshift({ ...target, title: null });

    return {
      ok: true,
      rows,
      next: listed !== null && listed.length > pageSize && lastId !== after ? lastId : null,
    };
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error ? error.message : "The conversation list could not be loaded.",
    };
  }
}
