/**
 * The live-content frame: one content model update, on its way to a page.
 *
 * Why this frame exists rather than a selector push
 *   The session store's `entity.blocks` is an on-demand selector, because its
 *   size grows with the conversation rather than with what is on screen. Pushing
 *   it through `session.view` would hit the 16 KB control-frame ceiling on a
 *   long answer and be withheld silently -- a page stuck mid-sentence with no
 *   error is the worst failure mode available. The model's own `ContentUpdate`
 *   is already an increment, so this frame carries the increment and nothing
 *   else.
 *
 * Why `stream`
 *   It is the channel the frame table assigns to streaming text, and it is the
 *   one place `INV-11` already says the first delta of a turn is sent without
 *   waiting for the batch window. A frame at the same cadence belongs there.
 *
 * Why the shape is flattened rather than carrying `ContentUpdate` itself
 *   The model's update is `messageId` plus `upserts` plus `removes`, and a page
 *   additionally has to know which conversation it belongs to and whether this
 *   was the frame that closed the message. Carrying the raw type would leave the
 *   conversation id to be inferred from whichever subscription happened to be
 *   live, and two open conversations would then be decided by arrival order.
 */

import type { Block } from "../content/types.js";

/**
 * One live-content frame body.
 *
 * A page applies it by block id: an id already on screen is replaced in place,
 * an id that is new is appended. `removes` is separate because a block can be
 * dropped without a replacement -- an empty text block that a later delta
 * rewrote, for instance.
 */
export interface ContentUpdateBody {
  /** The conversation this update belongs to. A page draws one conversation and drops the rest. */
  readonly conversationId: string;
  /** The message being assembled; lets a page keep one turn's blocks together. */
  readonly messageId: string;
  /** Blocks to add or replace, in arrival order. Position in place is by id, not by index. */
  readonly upserts: readonly Block[];
  /** Block ids that left the conversation. */
  readonly removes: readonly string[];
  /**
   * Whether this frame closed the message.
   *
   * A page may stop showing a caret once it sees one, and it may refuse later
   * upserts for the message: a frame that arrives after the close is late, and
   * drawing it would put text under a finished answer.
   */
  readonly complete: boolean;
}
