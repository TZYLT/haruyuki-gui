/**
 * The renderer's calls into the message-search route.
 *
 * Why this is a module rather than call sites
 *   The page draws a search form; the main process owns attribution. What sits
 *   between them is one bridge channel whose payload spelling and reply
 *   classification must not be re-derived per caller: a second `invoke` with a
 *   slightly different payload is the silent route failure the channel
 *   allowlist exists to prevent. This module owns that one channel for the whole
 *   search family: the query itself and the restricted-set frames beside it.
 *
 * Why the payload carries the pane claim
 *   The main process answers a search only for a conversation the sending pane
 *   had verified, and it re-resolves that claim through the same ledger every
 *   other route uses. The renderer never states a runtime scope of its own: the
 *   claim is the whole scope fact, and this module adds no second rule. In
 *   particular `all_agents` is not defaulted here and no scope frame names the
 *   agents a search should cover -- the host keeps the applied set, and a page
 *   that never confirmed one keeps searching its own agent.
 *
 * Why every failure is a value
 *   A rejected bridge promise is a wiring fault (the channel is not allowed, or
 *   the preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 */

import {
  MESSAGE_SEARCH_CHANNEL,
  MESSAGE_SEARCH_FAILURE_CODES,
  type MessageSearchClaim,
  type MessageSearchCoverage,
  type MessageSearchFailureCode,
  type MessageSearchReading,
  type MessageSearchReply,
  type MessageSearchRequest,
  type MessageSearchScopeAgent,
  type MessageSearchScopeChooseReply,
  type MessageSearchScopeListReply,
  type MessageSearchScopeOpenReply,
} from "../shared/channels/message-search.js";

/** The one member of the preload surface this module uses. */
export interface MessageSearchBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** What the transport needs; the bridge is `null` when the preload did not load. */
export interface MessageSearchTransportOptions {
  readonly bridge: MessageSearchBridgeSurface | null;
  /** Diagnostic sink; codes only, never a query or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The three ids one result row names, as the host re-checks them before opening. */
export interface MessageSearchOpenTarget {
  readonly agentId: string;
  readonly conversationId: string;
  readonly messageId: string;
}

/** The handle a page or its host keeps. */
export interface MessageSearchTransport {
  /** Ask one search. Never rejects for a foreseeable failure. */
  search(request: MessageSearchRequest): Promise<MessageSearchReply>;
  /**
   * Ask which agents a restricted widening could cover.
   *
   * The rows are the host's own listing of the home in force; the page may only
   * offer what this answers.
   */
  listScopeAgents(claim: MessageSearchClaim): Promise<MessageSearchScopeListReply>;
  /**
   * Ask the host to apply a chosen set.
   *
   * It is a request, not a change: the host confirms the set with the reader and
   * answers whether anything moved.
   */
  chooseScopeAgents(
    claim: MessageSearchClaim,
    agentIds: readonly string[],
  ): Promise<MessageSearchScopeChooseReply>;
  /**
   * Ask the host whether one result may still be opened.
   *
   * The host compares the row with the search that produced it and the facts in
   * force; the page opens only when this answers yes.
   */
  verifyOpen(
    claim: MessageSearchClaim,
    target: MessageSearchOpenTarget,
  ): Promise<MessageSearchScopeOpenReply>;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is MessageSearchFailureCode {
  return (
    typeof value === "string" && (MESSAGE_SEARCH_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** @param value any value @returns every string in the array, or `null` */
function readStringArray(value: unknown): readonly string[] | null {
  if (!Array.isArray(value)) return null;

  const items: string[] = [];

  for (const item of value) {
    if (typeof item !== "string" || item.trim() === "") return null;

    items.push(item);
  }

  return items;
}

/** @param value any value @returns the coverage, or `null` when unreadable */
function readCoverage(value: unknown): MessageSearchCoverage | null {
  if (!isRecord(value)) return null;

  const requested = readStringArray(value["requested"]);
  const answered = readStringArray(value["answered"]);
  const rawFailed = value["failed"];

  if (requested === null || answered === null || !Array.isArray(rawFailed)) return null;

  const failed: { readonly agentId: string; readonly message: string }[] = [];

  for (const entry of rawFailed) {
    if (!isRecord(entry)) return null;

    const agentId = entry["agentId"];
    const message = entry["message"];

    if (typeof agentId !== "string" || typeof message !== "string") return null;

    failed.push({ agentId, message });
  }

  return { requested, answered, failed };
}

/** @param value any value @returns the reading, or `null` when unreadable */
function readReading(value: unknown): MessageSearchReading | null {
  if (!isRecord(value)) return null;

  const hits = value["hits"];
  const empty = value["empty"];
  const hidden = value["hidden"];
  const unattributed = value["unattributed"];

  if (
    !Array.isArray(hits) ||
    typeof empty !== "boolean" ||
    typeof hidden !== "number" ||
    typeof unattributed !== "number"
  ) {
    return null;
  }

  const coverage = value["coverage"];

  if (coverage === undefined) return { hits, empty, hidden, unattributed };

  const read = readCoverage(coverage);

  return read === null ? null : { hits, empty, hidden, unattributed, coverage: read };
}

/** @param value any value @returns the reply, or `null` when unreadable */
function readReply(value: unknown): MessageSearchReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = readReading(value["reading"]);

    return reading === null ? null : { ok: true, reading };
  }

  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/** @param code a failure code @param detail its English sentence @returns the reply */
function failure(code: MessageSearchFailureCode, detail: string): MessageSearchReply {
  return { ok: false, code, detail, engineText: null };
}

/** @param code a failure code @param message its English sentence @returns a scope refusal */
function scopeFailure<T>(code: MessageSearchFailureCode, message: string): T {
  return { ok: false, code, message } as T;
}

/** @param value any value @returns one listed agent, or `null` */
function readAgent(value: unknown): MessageSearchScopeAgent | null {
  if (!isRecord(value)) return null;

  const id = value["id"];
  const name = value["name"];
  const description = value["description"];

  if (typeof id !== "string" || id.trim() === "" || typeof name !== "string") return null;
  if (description !== undefined && typeof description !== "string") return null;

  return {
    id,
    name,
    ...(description === undefined ? {} : { description }),
  };
}

/**
 * The sentence for a bridge that could not carry a call at all.
 *
 * The search reply and the scope replies have different shapes, but the fact is
 * the same one: the window cannot reach the route. Each family states it in its
 * own vocabulary rather than sharing a constant that would have to be shaped
 * twice anyway.
 */
const UNREACHABLE_TEXT = "the message-search channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the message-search answer could not be read";

/** The sentence for a call whose answer this surface could not read. */
const SCOPE_UNREADABLE_TEXT = "The scope answer could not be read.";

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the bridge and an optional diagnostic sink
 * @returns the handle a page calls
 */
export function createMessageSearchTransport(
  options: MessageSearchTransportOptions,
): MessageSearchTransport {
  const log = options.log ?? ((): void => undefined);

  /**
   * Send one request frame and answer the bridge's value, or the failure its
   * absence and a rejected promise stand for.
   *
   * @param payload the frame
   * @returns the raw answer, or `null` when nothing arrived
   */
  async function invoke(payload: Record<string, unknown>): Promise<unknown> {
    const bridge = options.bridge;

    if (bridge === null) {
      log("message.search.bridge-missing");

      return null;
    }

    try {
      return await bridge.invoke(MESSAGE_SEARCH_CHANNEL, payload);
    } catch {
      // The bridge guard rejects a channel it does not allow, and a rejected
      // invoke is the only way that refusal reaches the page. It is a wiring
      // fact, not an engine answer.
      log("message.search.invoke-rejected");

      return null;
    }
  }

  return {
    async search(request) {
      const raw = await invoke(request as unknown as Record<string, unknown>);

      if (raw === null) return failure("transport-failed", UNREACHABLE_TEXT);

      const reply = readReply(raw);

      if (reply === null) {
        log("message.search.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },

    async listScopeAgents(claim) {
      const raw = await invoke({ kind: "scope.list", claim });

      if (raw === null) {
        return scopeFailure<MessageSearchScopeListReply>("transport-failed", UNREACHABLE_TEXT);
      }

      if (!isRecord(raw) || typeof raw["ok"] !== "boolean") {
        return scopeFailure<MessageSearchScopeListReply>(
          "unreadable-answer",
          SCOPE_UNREADABLE_TEXT,
        );
      }

      if (!raw["ok"]) {
        const code = raw["code"];
        const message = raw["message"];

        return scopeFailure<MessageSearchScopeListReply>(
          isFailureCode(code) ? code : "unreadable-answer",
          typeof message === "string" && message !== "" ? message : UNREADABLE_TEXT,
        );
      }

      const rawAgents = raw["agents"];
      const selected = readStringArray(raw["selected"]);

      if (!Array.isArray(rawAgents) || selected === null) {
        return scopeFailure<MessageSearchScopeListReply>(
          "unreadable-answer",
          SCOPE_UNREADABLE_TEXT,
        );
      }

      const agents: MessageSearchScopeAgent[] = [];

      for (const row of rawAgents) {
        const agent = readAgent(row);

        if (agent === null) {
          return scopeFailure<MessageSearchScopeListReply>(
            "unreadable-answer",
            SCOPE_UNREADABLE_TEXT,
          );
        }

        agents.push(agent);
      }

      return { ok: true, agents, selected };
    },

    async chooseScopeAgents(claim, agentIds) {
      const raw = await invoke({ kind: "scope.choose", claim, agentIds });

      if (raw === null) {
        return scopeFailure<MessageSearchScopeChooseReply>("transport-failed", UNREACHABLE_TEXT);
      }

      if (!isRecord(raw) || typeof raw["ok"] !== "boolean") {
        return scopeFailure<MessageSearchScopeChooseReply>(
          "unreadable-answer",
          SCOPE_UNREADABLE_TEXT,
        );
      }

      if (!raw["ok"]) {
        const code = raw["code"];
        const message = raw["message"];

        return scopeFailure<MessageSearchScopeChooseReply>(
          isFailureCode(code) ? code : "unreadable-answer",
          typeof message === "string" && message !== "" ? message : UNREADABLE_TEXT,
        );
      }

      const selected = readStringArray(raw["selected"]);
      const message = raw["message"];

      if (selected === null || (message !== null && typeof message !== "string")) {
        return scopeFailure<MessageSearchScopeChooseReply>(
          "unreadable-answer",
          SCOPE_UNREADABLE_TEXT,
        );
      }

      return { ok: true, changed: raw["changed"] === true, selected, message: message ?? null };
    },

    async verifyOpen(claim, target) {
      const raw = await invoke({ kind: "scope.open", claim, ...target });

      if (raw === null) {
        return scopeFailure<MessageSearchScopeOpenReply>("transport-failed", UNREACHABLE_TEXT);
      }

      if (!isRecord(raw) || typeof raw["ok"] !== "boolean") {
        return scopeFailure<MessageSearchScopeOpenReply>(
          "unreadable-answer",
          SCOPE_UNREADABLE_TEXT,
        );
      }

      if (raw["ok"]) return { ok: true };

      const code = raw["code"];
      const message = raw["message"];

      return scopeFailure<MessageSearchScopeOpenReply>(
        isFailureCode(code) ? code : "unreadable-answer",
        typeof message === "string" && message !== "" ? message : UNREADABLE_TEXT,
      );
    },
  };
}
