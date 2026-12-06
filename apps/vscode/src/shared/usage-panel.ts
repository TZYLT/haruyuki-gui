/**
 * What a panel document and its extension host say to each other about usage.
 *
 * The document already speaks one narrow family for its page requests, and this
 * is the usage-specific one: the reader is a request/answer pair assigned to the
 * child that owns the engine. The spelling lives here, shared by the document
 * and the host, for the same reason every message family in this folder does: a
 * kind the writer and the reader spell separately is a message nobody receives,
 * and the failure looks like a button that did nothing.
 *
 * Why the id bounds live here
 *   The host receives a document's message as untrusted input, and the child
 *   restates nothing about it. A bounded, non-empty agent id is the same bound
 *   the engine client uses for its own id, so a value this reader refuses is one
 *   the read would have refused too.
 */

/** The message kind a document posts when it asks for an agent's usage. */
export const USAGE_REQUEST_KIND = "usage.request";

/**
 * The sentence the child answers with when this build carries no usage contact.
 *
 * The read still happens and is still refused: a build without the capability
 * cannot answer with a reading, and answering zero would claim the agent used
 * nothing. The child writes this sentence into its refusal, and the document's
 * usage view draws the same refusal as a stated error rather than dropping the
 * section -- so one string names one fact on both sides of the wire, and the
 * desktop window states the same sentence for the same refusal.
 */
export const USAGE_CAPABILITY_UNAVAILABLE =
  "The engine did not answer this usage read: this build has no usage capability.";

/** Longest agent id and correlation id this family carries. */
export const USAGE_PANEL_MAX_ID = 256;

/** One usage request, as the host reads it. */
export interface UsagePanelRequest {
  /** The page's correlation id; the answer restates it. */
  readonly requestId: string;
  /** The agent whose ledger the page draws. */
  readonly agentId: string;
  /** Whether to ask the engine again instead of answering the held state. */
  readonly refresh: boolean;
}

/** @returns a bounded non-empty string, or `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" && value.length <= USAGE_PANEL_MAX_ID
    ? value
    : null;
}

/**
 * Read one document message as a usage request.
 *
 * @param raw whatever the document posted
 * @returns the request, or `null` when the message is not one
 */
export function readUsagePanelRequest(raw: unknown): UsagePanelRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== USAGE_REQUEST_KIND) return null;

  const requestId = idOf(record["requestId"]);
  const agentId = idOf(record["agentId"]);

  if (requestId === null || agentId === null) return null;

  // A value that is not a boolean is not a "no": the page that sent it would be
  // asking for the held state while believing it asked for a fresh read.
  const refresh = record["refresh"] ?? false;

  if (typeof refresh !== "boolean") return null;

  return { requestId, agentId, refresh };
}

/**
 * The message a document posts to ask for an agent's usage.
 *
 * @param requestId the correlation id the answer restates
 * @param agentId the agent whose ledger is drawn
 * @param refresh whether to ask the engine again
 * @returns the message to post
 */
export function usageRequestMessage(
  requestId: string,
  agentId: string,
  refresh: boolean,
): Record<string, unknown> {
  return { kind: USAGE_REQUEST_KIND, requestId, agentId, refresh };
}
