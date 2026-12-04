/**
 * The write verbs' read-back half: what one command answer and one listing page
 * say, and how a paginated listing is searched for one row.
 *
 * Why this is a module of its own
 *   The verbs in `workspace-conversation-command-io.ts` decide *when* a write
 *   counts: guards, the generation, the single flight, and the three-state
 *   outcome a surface acts on. What an answer *is* is a different job. Every
 *   value here arrived as JSON from another process, so it is narrowed rather
 *   than trusted, and a narrow answer is a value (`null`, a closed verdict, a
 *   documented default) instead of an exception inside a promise callback.
 *
 * What the answer arms mean
 *   A write route forwards the engine's command reply: `ok: true` carries the
 *   answer's data, `ok: false` carries a closed verdict. Only `REJECTED` is a
 *   definite refusal. The transport verdicts -- not connected, timed out,
 *   malformed response, send failed -- may describe a write that reached the
 *   engine before the connection or the reply was lost, so they are
 *   `unconfirmed`, and so is any verdict this build has not seen:
 *   `workspace-conversation-command-io.ts` turns those into `unknown` outcomes
 *   and never retries them.
 *
 * What is deliberately absent
 *   Nothing here remembers anything: no counter, no map, no subscription, and no
 *   notion of the window's current agent or generation. The verbs own all of
 *   that; this module only reads what crossed the bridge.
 */

import { isRecord, readPageAnswer, readRow } from "./workspace-conversation-list-reading.js";
import type { ConversationListRequest } from "./workspace-conversation-list-state.js";

/**
 * The most listing pages one proof reads before it stops.
 *
 * The main process decides a page's size; the bound is a page count, so a cursor
 * that never ends still ends the proof. A record older than the bound is
 * reported as absent rather than searched forever.
 */
const MAX_PROOF_PAGES = 20;

/**
 * The write route's verdicts that name no record change.
 *
 * The main process answers a write it could not carry out with one of these, or
 * with `REJECTED` when the engine itself said no. Only the latter is a definite
 * conclusion; a write that lost its connection or timed out may have landed.
 */
const AMBIGUOUS_WRITE_CODES: ReadonlySet<string> = new Set([
  "NOT_CONNECTED",
  "TIMEOUT",
  "MALFORMED_RESPONSE",
  "SEND_FAILED",
]);

/** @param value any value @returns the trimmed non-empty string it is, or `null` */
export function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const text = value.trim();

  return text === "" ? null : text;
}

/** @param value any value @returns the trimmed non-empty string it is, or `null` */
function codeOf(value: unknown): string | null {
  return textOf(value);
}

/**
 * One answer's own sentence, if it wrote one.
 *
 * The engine's text comes first because it is the only sentence that can say
 * why the engine itself refused; the route's detail is the fallback.
 *
 * @param value the answer record
 * @returns the sentence, or `null` when the answer carried none
 */
function reasonOf(value: Record<string, unknown>): string | null {
  return textOf(value["engineText"]) ?? textOf(value["detail"]);
}

/** One command answer, as the write verbs read it. */
export type WriteAnswer =
  | { readonly kind: "answered"; readonly data: unknown }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unconfirmed"; readonly code: "transport" | "malformed" }
  | { readonly kind: "unreadable" };

/**
 * Read one update or fork answer into "it happened", "the engine said no",
 * "the route could not say" and "the reply cannot be read".
 *
 * Any verdict this build has not seen is unconfirmed too: treating it as a
 * refusal would claim a write did not land when nobody said so.
 *
 * @param value the untrusted answer
 * @returns the answer, the refusal, the unconfirmed verdict, or unreadable
 */
export function readWriteAnswer(value: unknown): WriteAnswer {
  if (!isRecord(value)) return { kind: "unreadable" };

  if (value["ok"] === true) {
    return { kind: "answered", data: "data" in value ? value["data"] : null };
  }

  if (value["ok"] !== false) return { kind: "unreadable" };

  const code = codeOf(value["code"]);

  if (code === "REJECTED") return { kind: "refused", reason: reasonOf(value) };
  if (code !== null && AMBIGUOUS_WRITE_CODES.has(code)) {
    return { kind: "unconfirmed", code: code === "MALFORMED_RESPONSE" ? "malformed" : "transport" };
  }

  return { kind: "unconfirmed", code: "malformed" };
}

/**
 * Read the child id a fork answer named.
 *
 * The wire answer is `{ conversation: { id } }`; nothing else about the record
 * is read here because the listing is the proof of ownership.
 *
 * @param data the answer's data half
 * @returns the child id, or `null` when the answer named none
 */
export function forkedIdOf(data: unknown): string | null {
  if (!isRecord(data)) return null;

  const record = data["conversation"];

  if (!isRecord(record)) return null;

  return textOf(record["id"]);
}

/** One send answer, as the branch-and-ask pair reads it. */
export type SendAnswer =
  | { readonly kind: "sent" }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unconfirmed" }
  | { readonly kind: "unreadable" };

/**
 * Read one send answer.
 *
 * The same rule as a write applies: only an accepted message or an explicit
 * rejection is a definite conclusion. A lost connection, a timeout, a malformed
 * reply or a send the route could not finish is unconfirmed -- the message may
 * have left -- so the caller keeps the draft instead of drawing a failure it
 * cannot prove.
 *
 * @param value the untrusted answer
 * @returns whether the message was accepted, refused, unconfirmed, or unreadable
 */
export function readSendAnswer(value: unknown): SendAnswer {
  if (!isRecord(value)) return { kind: "unreadable" };

  if (value["ok"] === true) return { kind: "sent" };
  if (value["ok"] !== false) return { kind: "unreadable" };

  const code = codeOf(value["code"]);

  return code === "REJECTED"
    ? { kind: "refused", reason: reasonOf(value) }
    : { kind: "unconfirmed" };
}

/** One listed row, or why none was read. */
export type RowReading =
  | {
      readonly kind: "found";
      readonly agentId: string;
      readonly conversationId: string;
      readonly title: string | null;
    }
  | { readonly kind: "absent" }
  | { readonly kind: "refused"; readonly reason: string }
  | { readonly kind: "unreadable"; readonly code: "transport" | "malformed" };

/** One listing searcher over the channel the rail already reads. */
export interface ListedRowReader {
  /**
   * Read the listing until it names one conversation, or the bound is reached.
   *
   * The row's owner is returned as the listing stated it rather than assumed to
   * be the agent asked for: every agent calls its primary conversation
   * `default`, and a child read back under another agent is not this window's
   * branch.
   *
   * @param agentId the agent whose listing is read
   * @param conversationId the conversation the caller wants to find
   * @returns the row, its absence, the listing's refusal, or an unreadable page
   */
  findRow(agentId: string, conversationId: string): Promise<RowReading>;
}

/**
 * Build one listing searcher over the page channel.
 *
 * @param readConversations the page's own listing channel
 * @returns the searcher every proof uses
 */
export function createListedRowReader(
  readConversations: (request: ConversationListRequest) => Promise<unknown>,
): ListedRowReader {
  async function findRow(agentId: string, conversationId: string): Promise<RowReading> {
    let after: string | null = null;

    for (let pages = 0; pages < MAX_PROOF_PAGES; pages += 1) {
      let reply: unknown;

      try {
        reply = await readConversations({ agentId, after });
      } catch {
        return { kind: "unreadable", code: "transport" };
      }

      const answer = readPageAnswer(reply);

      if (answer === null) return { kind: "unreadable", code: "malformed" };
      if (!answer.ok) return { kind: "refused", reason: answer.reason };

      for (const value of answer.rows) {
        const row = readRow(value, agentId);

        if (row === null) continue;

        if (row.conversationId !== conversationId) continue;

        return {
          kind: "found",
          agentId: row.agentId,
          conversationId: row.conversationId,
          title: row.title,
        };
      }

      if (answer.next === null) return { kind: "absent" };

      after = answer.next;
    }

    return { kind: "absent" };
  }

  return { findRow };
}
