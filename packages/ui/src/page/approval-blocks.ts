/**
 * The block update an answered approval entitles a page to draw.
 *
 * Why this is a pure function in the shared package
 *   The gap it closes is the engine's, and both shells have it: after an answer the
 *   engine executes the call and says nothing until it finishes. There is no
 *   "started" frame, and a tool that prints nothing during its run sends no interim
 *   one either, so the last thing a page knows is "this is waiting for you" -- which
 *   stops being true the moment the reader answers.
 *
 *   The desktop closes it in its main process, where the content model lives. The
 *   panel's blocks live in the webview, one process closer to the page, so it closes
 *   it there. Two implementations of "which block, and to what" would drift; the
 *   decision is here and each shell only says where its blocks are.
 *
 * Why the result is a `ContentUpdateBody` and not a patched block
 *   It is the same shape a real frame carries, so the code that applies it is the
 *   code that applies every other update. A second path for the guess would be a
 *   second way for a block to reach the screen, and the one that only runs after a
 *   click would be the one nobody exercises.
 *
 * Why nothing is produced for most calls
 *   Only a call still `awaiting_approval` has a wait on screen to end. A call this
 *   page never drew, one built from a result alone, one already running, or one
 *   already closed: all of them would be rewritten by a claim that does not own
 *   them. The engine's own status is authoritative and arrives later; this only
 *   fills the silence before it.
 */

import type { Block, ContentUpdateBody, ToolCallBlock } from "@haruyuki/protocol";

/** One call the reader answered, as the page states it. */
export interface AnsweredApproval {
  /** The call the answer was for. */
  readonly toolCallId: string;
  /** Whether the answer permits the call. */
  readonly approved: boolean;
}

/**
 * Build the update that ends the wait on one call.
 *
 * @param blocks the blocks currently on the page
 * @param answer the call and its verdict
 * @param conversationId the conversation on screen, which the page checks the update against
 * @returns the body to apply, or `null` when no block is waiting for that call
 */
export function answeredApprovalUpdate(
  blocks: readonly Block[],
  answer: AnsweredApproval,
  conversationId: string,
): ContentUpdateBody | null {
  const waiting = blocks.find(
    (block): block is ToolCallBlock =>
      block.type === "tool_call" &&
      block.toolCallId === answer.toolCallId &&
      block.status === "awaiting_approval" &&
      // An orphan is built from a result that arrived without its call, so the name
      // and arguments on screen belong to no request the reader could have
      // answered. Rewriting it would attach an answer to a call nobody saw.
      !block.orphan,
  );

  // Nothing on screen is waiting for this call, so there is nothing to correct.
  if (waiting === undefined) return null;

  return {
    conversationId,
    messageId: waiting.messageId,
    upserts: [
      {
        ...waiting,
        // A refusal is the last thing ever said about that call -- no result will
        // follow -- so it closes. An approval keeps it open: the final return still
        // owns the terminal status and the output.
        status: answer.approved ? "running" : "error",
      },
    ],
    removes: [],
    complete: false,
  };
}
