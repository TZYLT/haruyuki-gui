/**
 * One numbered-topic selection, asked over the pane's verified claim.
 *
 * Why this is separate from the transport host
 *   The host's job is to assemble the verbs a page reads; the rules that make one
 *   write safe are the same rules for every numbered selection, and they are worth
 *   a test of their own without mounting a page. This module owns the request, the
 *   read-back and the two guards, and the host only supplies the bridge and the
 *   claim it holds.
 *
 * Why the claim and not the pair
 *   The pair alone is an assertion the main process cannot attribute to a pane:
 *   every tab of one window arrives over the same sender. The route resolves the
 *   token this pane's bind was issued, so the request presents that token and the
 *   pair only as the values the claim was verified for.
 *
 * Why the answer is guarded twice
 *   The reader may move to another conversation while the index is read, so an
 *   answer that outlived its claim is reported as unestablished rather than drawn
 *   over whatever is on screen now. And the panel preselects a row by the message
 *   it keeps, so a selection naming a different number is not the row the reader
 *   chose: accepting it silently would move their cut to a block nobody picked.
 *   Both cases are refusals with a sentence, because the page's contract has no
 *   "unknown" arm for a selection and a fabricated `ok` would be worse than one.
 */

/** What one numbered-topic selection came to, as the compaction panel reads it. */
export type TopicSelectionReply =
  | {
      readonly ok: true;
      readonly selection: { readonly number: number; readonly boundaryMessageId: string };
    }
  | { readonly ok: false; readonly reason: string };

/** The verified pane claim a selection presents. */
export interface TopicSelectionClaim {
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The bridge surface one selection needs. */
export interface TopicSelectionBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * One selection request.
 *
 * `claim` is read through a getter rather than passed as a value: the claim is
 * verified by the main process after the pane first renders, so the host cannot
 * hand a settled claim when it builds its verbs, and a selection pressed later
 * must present the claim that is current then.
 */
export interface TopicSelectionRequest {
  /** The preload bridge, or `null` in a window that has none. */
  readonly bridge: TopicSelectionBridge | null;
  /** The claim this pane holds now, or `null` before one was issued. */
  readonly claim: () => TopicSelectionClaim | null;
  /** The conversation the page draws, as the pane bound it. */
  readonly conversationId: string | null;
  /** The owner the window resolved. */
  readonly agentId: string | null;
  /** The channel name the request travels over. */
  readonly channel: string;
  /** The 1-based topic number the reader chose. */
  readonly number: number;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Select one numbered topic block and read the answer back.
 *
 * @param request the bridge, the live claim, the confirmed pair, the channel and
 *   the number
 * @returns the selection the route proved, or the sentence that says why none was
 */
export async function selectTopicBlock(
  request: TopicSelectionRequest,
): Promise<TopicSelectionReply> {
  const { bridge, claim, conversationId, agentId, channel, number } = request;

  if (bridge === null) {
    return { ok: false, reason: "this window has no engine to read its topics from yet" };
  }

  const held = claim();

  if (
    held === null ||
    agentId === null ||
    conversationId === null ||
    held.agentId !== agentId ||
    held.conversationId !== conversationId
  ) {
    return { ok: false, reason: "This pane has not finished binding to its conversation." };
  }

  let reply: unknown;

  try {
    reply = await bridge.invoke(channel, {
      token: held.token,
      agentId,
      conversationId,
      number,
    });
  } catch (thrown: unknown) {
    return { ok: false, reason: thrown instanceof Error ? thrown.message : String(thrown) };
  }

  // The reader may have switched conversations while the index was read: the
  // answer belongs to the claim it was asked under, not to what is shown now.
  if (claim() !== held) {
    return { ok: false, reason: "The conversation changed while its topics were read." };
  }

  if (!isRecord(reply)) return { ok: false, reason: "the shell answered nothing" };

  if (reply["ok"] !== true) {
    return {
      ok: false,
      reason:
        typeof reply["reason"] === "string" ? reply["reason"] : "the shell refused the selection",
    };
  }

  const selection = reply["selection"];

  if (!isRecord(selection)) return { ok: false, reason: "the shell answered no selection" };

  if (
    selection["number"] !== number ||
    typeof selection["boundaryMessageId"] !== "string" ||
    selection["boundaryMessageId"] === ""
  ) {
    return { ok: false, reason: "the shell answered a different topic than the one asked for" };
  }

  return {
    ok: true,
    selection: { number, boundaryMessageId: selection["boundaryMessageId"] },
  };
}
