/**
 * The desktop shell's three compaction calls.
 *
 * Why the capability names live here
 *   A capability name may appear in exactly one module, and the repository's
 *   gate refuses one anywhere under a shell that is not listed by path. The
 *   listed module is the one that issues the call, so the call is issued here:
 *   the renderer names an operation, and this module is the only place in the
 *   desktop shell that knows the engine's own names for the three steps.
 *
 * Why the owner travels inside a nested body
 *   `compaction_prepare` cannot resolve the implicit `default` conversation from
 *   its id alone: a call carrying only `conversation_id` is refused within a few
 *   milliseconds with "Conversation default not found". The engine reads the
 *   owner from `body.agent_id`, so a prepare is written as
 *   `{ conversation_id, body: { agent_id } }`. The id is supplied by the caller
 *   that knows which conversation the window shows; this module never guesses
 *   one.
 *
 * Why commit and cancel do not carry it
 *   Both are keyed by the `prepare_id` a prepare returned, and that handle
 *   already names the pending preview. They travel in the shape the engine's own
 *   recordings show: `{ conversation_id, prepare_id }`, plus `block_index` for a
 *   commit that picked a row. Adding an unused field would be a second,
 *   unmeasured request shape.
 *
 * Why the replies are not read here
 *   `parseCompactionPrepareReply`, `parseCompactionCommitReply` and
 *   `parseCompactionCancelReply` are values in `@haruyuki/core/compaction`, a
 *   pure entry the renderer can import. Reading a reply is a property of the
 *   wire rather than of this process, so this module hands the `CommandReply`
 *   back unchanged and the renderer's store parses it once. A second reading
 *   here would be the drift those parsers exist to prevent.
 *
 * Why there is no timeout here
 *   The main process's command path already gives every capability the budget
 *   its engine family declares, and the three compaction steps live in the slow
 *   family. A timer in this module would be a second, smaller answer to "how long
 *   does compaction take", and it would fire before the layer that actually
 *   knows. The promise is therefore passed through untouched; a caller that
 *   wants a rendering-side deadline owns it where the rendering happens.
 *
 * Why a throw is not caught
 *   The command path answers a refusal as a value, so a throw here is a wiring
 *   bug rather than an engine answer. Turning it into a synthetic reply would
 *   hide the one signal that says the command client is broken.
 */

import type { CommandReply } from "@haruyuki/core";

/** Prepares a preview; the slowest step because it runs the summarizer. */
const COMPACTION_PREPARE = "compaction.prepare";

/** Lands one prepared preview at the chosen cut. */
const COMPACTION_COMMIT = "compaction.commit";

/** Drops one pending preview without writing anything. */
const COMPACTION_CANCEL = "compaction.cancel";

/**
 * One command, as this shell issues it.
 *
 * No `runtime`: all three capabilities are `scope: none`, so they travel over
 * the control channel and a scope here would be envelope state the engine does
 * not read.
 */
export type CompactionInvoker = (call: {
  readonly capability: string;
  readonly body: Record<string, unknown>;
}) => Promise<CommandReply>;

/** The conversation a prepare starts from, and the agent that owns it. */
export interface CompactionTarget {
  readonly conversationId: string;
  /** The engine's id for the agent whose conversation is being compacted. */
  readonly agentId: string;
}

/** The handle a prepare returned, as commit and cancel must carry it back. */
export interface CompactionPreviewTarget {
  readonly conversationId: string;
  readonly prepareId: string;
}

/** A commit target, plus the 1-based row it picked from the preview's table. */
export interface CompactionCommitTarget extends CompactionPreviewTarget {
  /**
   * The row to keep, 1-based over the preview's own blocks.
   *
   * Omitted means the engine's default rate; the value is the row's own `index`,
   * never this module's position in an array.
   */
  readonly blockIndex?: number;
}

/**
 * Ask the engine for one conversation's compaction preview.
 *
 * @param invoke the command route to the current engine
 * @param target the conversation and the agent that owns it
 * @returns the reply, unread; the renderer parses it with the shared parser
 */
export function prepareCompaction(
  invoke: CompactionInvoker,
  target: CompactionTarget,
): Promise<CommandReply> {
  return invoke({
    capability: COMPACTION_PREPARE,
    // The nested `body` is the engine's own field, not an envelope this shell
    // invented: the conversation resolves only when its owner travels with it.
    body: { conversation_id: target.conversationId, body: { agent_id: target.agentId } },
  });
}

/**
 * Land one prepared preview.
 *
 * @param invoke the command route to the current engine
 * @param target the conversation, the pending handle and the chosen row
 * @returns the reply, unread; the renderer parses it with the shared parser
 */
export function commitCompaction(
  invoke: CompactionInvoker,
  target: CompactionCommitTarget,
): Promise<CommandReply> {
  return invoke({
    capability: COMPACTION_COMMIT,
    body: {
      conversation_id: target.conversationId,
      prepare_id: target.prepareId,
      // Absent is not zero: the engine reads "omit the index" as "use my own
      // rate", where an explicit 0 would name a row the table does not have.
      ...(target.blockIndex === undefined ? {} : { block_index: target.blockIndex }),
    },
  });
}

/**
 * Drop one pending preview without writing anything.
 *
 * @param invoke the command route to the current engine
 * @param target the conversation and the handle to release
 * @returns the reply, unread; `cancelled: false` is a stale handle, not a fault
 */
export function cancelCompaction(
  invoke: CompactionInvoker,
  target: CompactionPreviewTarget,
): Promise<CommandReply> {
  return invoke({
    capability: COMPACTION_CANCEL,
    body: { conversation_id: target.conversationId, prepare_id: target.prepareId },
  });
}
