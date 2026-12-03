/**
 * The desktop shell's adapter over the shared live content stream.
 *
 * Why this shell still has a file of its own
 *   Two things here are the desktop shell's and nobody else's. The first is the
 *   sink: frames leave through the bridge sender, which lives in the main process.
 *   The second is how a refused change is counted: this shell has always reported
 *   one drop per refused change, and the shared module takes that as a policy
 *   answer rather than a constant. The assembly, the close guard and the frame
 *   envelope are the same code in both shells and live in `@haruyuki/core`; the
 *   interesting paragraphs of the old duplicate are there now, with the reasoning.
 *
 * Why the conversation comes from the change
 *   A frame without the id would leave "which conversation is this" to whichever
 *   subscription happened to be live when the frame arrived, and arrival order is
 *   not an identity. The window cannot answer it either: a window can show more
 *   than one conversation at a time, so "the one the reader is looking at" is not
 *   a single answer. The merger lifted the id off the frame the engine annotated,
 *   the change carries it, and this shell files each frame under that id -- the
 *   same answer the panel shell gives, for the same reason. A change that carries
 *   no id is dropped by the shared stream rather than filed under a guess.
 *
 * Why the stream is built in the main process
 *   `@haruyuki/core` is a Node package whose engine transport reaches
 *   `node:module`. A renderer bundle that value-imports it throws while the module
 *   graph loads, which takes the whole window down before React ever renders: that
 *   failure was measured once already, and the dialogue page has been reading
 *   parsed blocks from here ever since.
 */

import {
  createContentStream as createSharedContentStream,
  type ContentStream as SharedContentStream,
  type ContentStreamOptions as SharedContentStreamOptions,
} from "@haruyuki/core";
import type { Frame } from "@haruyuki/protocol";
import { workspaceDraftKey } from "../../shared/workspace-draft-key.js";

/**
 * The handle the composition root keeps.
 *
 * Re-exported from the shared module so a caller in this shell keeps naming the
 * shell's handle and never learns whether the implementation is local.
 */
export type ContentStream = SharedContentStream;

/** The one consumer this shell adds to the shared module's options. */
export interface ContentStreamOptions {
  readonly scopeLegacyDefault?: boolean;
  /** The bridge sink. Every frame this module produces leaves through exactly this. */
  readonly send: (frame: Frame) => void;
  /** Diagnostic sink: codes and counters, never block text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Build this shell's live content stream.
 *
 * Two policy answers are unchanged:
 *
 * - the close guard runs *before* the model, so a refused frame never reaches the
 *   assembly and a later reset cannot report block ids the page never received;
 * - a refused change is counted even when it would have produced no update, which
 *   is how this shell's drop figure has always been reported.
 *
 * The third changes on purpose. A frame used to be addressed to the conversation
 * the window was showing, which is one answer where a window can have several: two
 * conversations streaming at once would put one's blocks under the other's id. The
 * change's own id is now the address, as in the panel shell.
 *
 * @param options the sink and the log
 * @returns the ingest handle and the two lifecycle calls
 */
export function createContentStream(options: ContentStreamOptions): ContentStream {
  const shared: SharedContentStreamOptions = {
    emit: options.send,
    policy: {
      // The change names its own conversation: the merger lifted the id off the
      // frame the engine annotated, so it cannot disagree with the frame it came
      // from. Filing by "the one the reader is looking at" would put one
      // conversation's blocks under another's id, or drop them once a window shows
      // both. The merger always fills the id, and the shared stream is what drops a
      // null or empty one, so this answer needs no fallback of its own.
      conversationIdOf: (change) =>
        options.scopeLegacyDefault === true && change.conversationId === "default"
          ? change.runtimeAgentId === ""
            ? null
            : workspaceDraftKey({
                agentId: change.runtimeAgentId,
                conversationId: change.conversationId,
              })
          : change.conversationId,
      closeGuard: { placement: "before", countRefusedChanges: true },
    },
    ...(options.log === undefined ? {} : { log: options.log }),
  };

  return createSharedContentStream(shared);
}

export { closesMessage, contentBody } from "@haruyuki/core";
export type { ClosingChange } from "@haruyuki/core";
