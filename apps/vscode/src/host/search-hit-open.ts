/**
 * Opening one search result at the message it names.
 *
 * ## Why the host, and not the page, decides
 *
 * A search hit is a value the panel received: the page draws it and posts it back
 * when the reader activates it, and nothing about that round trip makes the ids
 * true. The agent may not exist in this engine home, the conversation may belong
 * to another agent, and the message may have been compacted away since the search
 * answered. Opening is therefore a host action: the host proves the triple against
 * the engine it is actually serving, asks before it crosses an agent boundary, and
 * only then opens anything.
 *
 * ## Why the proof happens before the panel exists
 *
 * A conversation page opens on its newest page. A message that is gone would leave
 * the reader in a tab that cannot show it, looking exactly like a message they
 * failed to find. The host therefore walks the conversation's message pages first,
 * using the engine's own cursor, and opens nothing until the message is in a page.
 * A message that has left the conversation is refused here, on the search page,
 * with the host's own sentence and the three ids it named.
 *
 * ## Why crossing agents needs an explicit answer
 *
 * A search runs in the panel's own scope. When a hit belongs to a different agent,
 * opening it would put another agent's conversation in this window, and a silent
 * switch is indistinguishable from a wrong result. The host therefore asks a
 * question that names the target agent, conversation and message, and a dismissal
 * cancels: nothing is opened, nothing is navigated to, and the panel's binding is
 * never moved.
 *
 * ## Why a late answer is dropped
 *
 * Verification, the reader's answer and the message walk are all asynchronous, and
 * the home or the panel's binding may move while they run. The generation captured
 * when the open started is re-read at every step that could open something: an
 * answer from a generation the reader has left reports `stale` and moves nothing.
 *
 * ## What this module does not own
 *
 * Reading the conversation pages (`readPage`), proving the pair (`verify`), the
 * dialog (`confirm`), the panel host's open verb (`openConversation`) and the
 * pointer's delivery (`holdPointer`) are ports: each belongs to the process that
 * can answer it, and a test drives this module with recordings of them. This module
 * issues no engine command and writes no conversation.
 */

import type { Block } from "@haruyuki/protocol";

import type { ConversationRevealPointer } from "./conversation-reveal.js";

/** The three ids a result row carries, as the engine reported them. */
export interface SearchHitTarget {
  /** The agent the message's conversation belongs to. */
  readonly agentId: string;
  /** The conversation the message is in. */
  readonly conversationId: string;
  /** The message the result row showed. */
  readonly messageId: string;
}

/** The pair a page is bound to, or `null` before the host confirmed one. */
export interface SearchHitBinding {
  /** The agent this panel's search runs under. */
  readonly agentId: string;
  /** This panel's confirmed conversation. */
  readonly conversationId: string;
}

/**
 * The host's answer to "does this engine home own that pair?".
 *
 * A refusal carries the sentence the reader sees: the host is the only side that
 * knows whether the agent is missing, the conversation belongs elsewhere, or the
 * read itself failed.
 */
export type SearchHitVerification =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "unknown-agent" | "unknown-conversation" | "wrong-agent" | "unreadable";
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** One page of one conversation's messages, oldest first. */
export interface SearchHitPage {
  /** The page's blocks, oldest first. Empty when `error` is set. */
  readonly blocks: readonly Block[];
  /** Whether the engine says an older page exists. */
  readonly hasMore: boolean;
  /** The oldest message id of this page, to pass as the next `before`. */
  readonly cursor: string | null;
  /** Why the page could not be read, or `null` when it could. */
  readonly error: string | null;
}

/** The question the host asks before it opens another agent's conversation. */
export interface SearchHitConfirmation extends SearchHitTarget {
  /** The agent this panel is bound to; the conversation that would have opened. */
  readonly boundAgentId: string;
  /** The one sentence the dialog shows, naming all three ids. */
  readonly text: string;
}

/** Why an open produced nothing. */
export type SearchHitRefusalReason =
  /** A triple with a blank id: not a request this host can act on. */
  | "unreadable"
  /** The engine in this home lists no such agent. */
  | "unknown-agent"
  /** The conversation is not readable here, or belongs to another agent. */
  | "unknown-conversation"
  /** The message is not in the conversation the hit named. */
  | "message-missing"
  /** A read the host could not complete; the reason is in the sentence. */
  | "unverifiable";

/** What one open did. */
export type SearchHitOpenOutcome =
  | { readonly status: "opened" }
  | { readonly status: "cancelled" }
  | { readonly status: "stale" }
  | {
      readonly status: "refused";
      readonly reason: SearchHitRefusalReason;
      /** The host's sentence; shown verbatim by the search page. */
      readonly message: string;
    };

/** Diagnostic sink: codes and ids, never a message's text. */
export type SearchHitLog = (code: string, detail?: Record<string, unknown>) => void;

/** What one open needs from the host around it. */
export interface SearchHitOpenPorts {
  /** The pair this panel's search runs under, or `null` before one settles. */
  readonly binding: () => SearchHitBinding | null;
  /** The home/binding generation, re-read at every step that could open. */
  readonly generation: () => number;
  /** Prove the pair against the engine home this window is serving. */
  readonly verify: (target: SearchHitTarget) => Promise<SearchHitVerification>;
  /**
   * Ask the reader to confirm an open that crosses agents.
   *
   * `false` is a dismissal, and a dismissal cancels: this host does not treat a
   * closed dialog as consent.
   */
  readonly confirm: (question: SearchHitConfirmation) => Promise<boolean>;
  /** Read one page of the named conversation's messages. */
  readonly readPage: (target: SearchHitTarget, before: string | null) => Promise<SearchHitPage>;
  /** Show the conversation in this window. */
  readonly openConversation: (target: SearchHitBinding) => void;
  /** Hand the proven message to that conversation's document. */
  readonly holdPointer: (pointer: ConversationRevealPointer) => void;
  /** Diagnostic sink. */
  readonly log?: SearchHitLog;
}

/** One value as a non-blank id, or `null` when it is not one. */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read what a page posted as the triple to open.
 *
 * A blank id is a missing id: substituting the panel's own conversation would open
 * something the reader did not ask for, so a triple with any blank part is not a
 * request this host can act on.
 *
 * @param value whatever the search page posted
 * @returns the triple, or `null` when it does not name one
 */
export function readSearchHit(value: unknown): SearchHitTarget | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const agentId = idOf(record["agentId"]);
  const conversationId = idOf(record["conversationId"]);
  const messageId = idOf(record["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) return null;

  return { agentId, conversationId, messageId };
}

/**
 * The sentence a cross-agent confirmation shows.
 *
 * One sentence rather than a template beside the dialog: the ids and the wording
 * then travel together, so a dialog that names only the conversation cannot be
 * built. The panel's own agent is named too, because "open another agent's
 * conversation" is only meaningful beside the one this panel is showing.
 *
 * @param target the hit's triple
 * @param boundAgentId the agent this panel is bound to
 * @returns the confirmation text
 */
export function searchHitConfirmationText(target: SearchHitTarget, boundAgentId: string): string {
  return (
    `Open message ${target.messageId} in conversation ${target.conversationId}, ` +
    `which belongs to agent ${target.agentId} rather than this panel's agent ` +
    `${boundAgentId}?`
  );
}

/** @param target a triple @returns the ids, as every sentence below names them */
function describe(target: SearchHitTarget): string {
  return `agent ${target.agentId}, conversation ${target.conversationId}, message ${target.messageId}`;
}

/**
 * The sentence a refusal shows.
 *
 * Each arm states the ids that were refused and what was not done, so a reader who
 * dismissed a confirmation cannot mistake the refusal for the open having failed
 * halfway.
 *
 * @param reason why the open produced nothing
 * @param target the refused triple
 * @param detail the host's or the engine's own account, when there is one
 * @returns the sentence the search page draws
 */
export function searchHitRefusalText(
  reason: SearchHitRefusalReason,
  target: SearchHitTarget,
  detail: string | null,
): string {
  const ids = describe(target);

  switch (reason) {
    case "unreadable":
      return `The result named ${ids}, but one of those ids is blank, so nothing was opened.`;
    case "unknown-agent":
      return (
        `The result names ${ids}. This engine home does not list that agent, ` +
        "so nothing was opened."
      );
    case "unknown-conversation":
      return (
        `The result names ${ids}, but that conversation cannot be read in this home ` +
        "for that agent, so nothing was opened."
      );
    case "message-missing":
      return (
        `The result names ${ids}. The conversation no longer holds that message, ` +
        "so nothing was opened."
      );
    default:
      return (
        `The result names ${ids}, but the conversation could not be read` +
        `${detail === null ? "" : `: ${detail}`}. Nothing was opened.`
      );
  }
}

/** @param blocks one page's blocks @param messageId the message to look for */
function holdsMessage(blocks: readonly Block[], messageId: string): boolean {
  return blocks.some((block) => block.messageId === messageId);
}

/**
 * Open one search result at the message it names.
 *
 * The order is the point: prove the pair, ask before crossing agents, prove the
 * message, and only then open. Every step that can open re-reads the generation,
 * so an answer captured under a home the reader has left moves nothing.
 *
 * @param hit the triple the search page posted
 * @param ports the host's verification, dialog, reader, opener and pointer
 * @returns what the open did, as the search page and its tests understand it
 */
export async function openSearchHit(
  hit: unknown,
  ports: SearchHitOpenPorts,
): Promise<SearchHitOpenOutcome> {
  const log = ports.log ?? ((): void => undefined);
  const startedIn = ports.generation();
  const target = readSearchHit(hit);

  if (target === null) {
    // Nothing usable was named, so no sentence can name it back; the page's own
    // reader has already refused this frame and this arm exists for the caller that
    // hands the opener a raw frame.
    log("SEARCH_OPEN_UNREADABLE", {});

    return {
      status: "refused",
      reason: "unreadable",
      message: searchHitRefusalText(
        "unreadable",
        { agentId: "", conversationId: "", messageId: "" },
        null,
      ),
    };
  }

  const binding = ports.binding();

  if (binding === null) {
    return refuse("unverifiable", target, "this panel has no confirmed conversation");
  }

  /** @param reason the refusal @param detail the host's account @returns the outcome */
  function refuse(
    reason: SearchHitRefusalReason,
    refused: SearchHitTarget,
    detail: string | null,
  ): SearchHitOpenOutcome {
    log("SEARCH_HIT_REFUSED", { reason, agentId: refused.agentId });

    return { status: "refused", reason, message: searchHitRefusalText(reason, refused, detail) };
  }

  const verification = await ports.verify(target);

  if (!verification.ok) {
    // A conversation whose record names another agent is refused as an unknown
    // conversation: the reader asked for that agent's conversation, and this home
    // has no such conversation to open.
    const reason: SearchHitRefusalReason =
      verification.reason === "wrong-agent" ? "unknown-conversation" : verification.reason;

    return refuse(reason, target, verification.message);
  }

  // Crossing agents is an explicit act: the dialog names all three ids and the
  // panel's own agent, and a dismissal cancels rather than opening the same agent's
  // conversation as a fallback.
  if (target.agentId !== binding.agentId) {
    const confirmed = await ports.confirm({
      ...target,
      boundAgentId: binding.agentId,
      text: searchHitConfirmationText(target, binding.agentId),
    });

    if (!confirmed) {
      log("SEARCH_HIT_CANCELLED", { agentId: target.agentId });

      return { status: "cancelled" };
    }
  }

  if (ports.generation() !== startedIn) {
    log("SEARCH_HIT_STALE", { step: "confirm", agentId: target.agentId });

    return { status: "stale" };
  }

  const seen = new Set<string>();
  let before: string | null = null;

  for (;;) {
    const page = await ports.readPage(target, before);

    // The home or the binding moved while the page was being read: these blocks
    // describe a conversation this window is no longer showing.
    if (ports.generation() !== startedIn) {
      log("SEARCH_HIT_STALE", { step: "read", agentId: target.agentId });

      return { status: "stale" };
    }

    if (page.error !== null) return refuse("unverifiable", target, page.error);
    if (holdsMessage(page.blocks, target.messageId)) break;

    // The engine's own end. A `has_more` without a cursor cannot be followed, and a
    // cursor seen before means the walk is not advancing; neither is stated as "the
    // message is gone", because the conversation was not read to its end.
    if (!page.hasMore) return refuse("message-missing", target, null);

    const cursor = page.cursor;

    if (cursor === null || seen.has(cursor)) {
      return refuse("unverifiable", target, "the message pages did not advance");
    }

    seen.add(cursor);
    before = cursor;
  }

  if (ports.generation() !== startedIn) {
    log("SEARCH_HIT_STALE", { step: "open", agentId: target.agentId });

    return { status: "stale" };
  }

  ports.openConversation({
    agentId: target.agentId,
    conversationId: target.conversationId,
  });
  ports.holdPointer({
    agentId: target.agentId,
    conversationId: target.conversationId,
    messageId: target.messageId,
    generation: startedIn,
  });

  log("SEARCH_HIT_OPENED", {
    agentId: target.agentId,
    crossAgent: target.agentId !== binding.agentId,
  });

  return { status: "opened" };
}
