/**
 * The desktop shell's adapter over the shared live content stream.
 *
 * Why this shell still has a file of its own
 *   Two things here are the desktop shell's and nobody else's. The first is the
 *   sink: frames leave through the bridge sender, which lives in the main process.
 *   The second is the conversation source: a page draws exactly one conversation
 *   and this shell resolves it from its own state, which can change while the
 *   engine is talking. The assembly, the close guard and the frame envelope are
 *   the same code in both shells and live in `@haruyuki/core`; the interesting
 *   paragraphs of the old duplicate are there now, with the reasoning.
 *
 * Why the conversation is resolved here and carried on the frame
 *   A frame without the id would leave "which conversation is this" to whichever
 *   subscription happened to be live when the frame arrived. Arrival order is not
 *   an identity.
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
import type { MergerChange } from "@haruyuki/core";

/**
 * The handle the composition root keeps.
 *
 * Re-exported from the shared module so a caller in this shell keeps naming the
 * shell's handle and never learns whether the implementation is local.
 */
export type ContentStream = SharedContentStream;

/** The one consumer this shell adds to the shared module's options. */
export interface ContentStreamOptions {
  /**
   * The conversation whose blocks these are.
   *
   * A function rather than a value because the shell resolves it once the engine is
   * ready, which can happen after this module is built, and because the reader can
   * switch conversations while the engine is still talking.
   */
  readonly conversationId: () => string | null;
  /** The bridge sink. Every frame this module produces leaves through exactly this. */
  readonly send: (frame: Frame) => void;
  /** Diagnostic sink: codes and counters, never block text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Build this shell's live content stream.
 *
 * The policy restates the answers this shell has always given, so replacing the
 * local copy with the shared module does not change a single frame:
 *
 * - the conversation comes from the shell, not from the change, so a frame for a
 *   conversation the reader has left is dropped rather than drawn;
 * - the close guard runs *before* the model, so a refused frame never reaches the
 *   assembly and a later reset cannot report block ids the page never received;
 * - a refused change is counted even when it would have produced no update, which
 *   is how this shell's drop figure has always been reported.
 *
 * @param options the conversation source, the sink and the log
 * @returns the ingest handle and the two lifecycle calls
 */
export function createContentStream(options: ContentStreamOptions): ContentStream {
  const shared: SharedContentStreamOptions = {
    emit: options.send,
    policy: {
      // Deliberately ignores the change's own conversation: this shell decides from
      // the page it is showing.
      conversationIdOf: (): string | null => options.conversationId(),
      closeGuard: { placement: "before", countRefusedChanges: true },
    },
    ...(options.log === undefined ? {} : { log: options.log }),
  };

  return createSharedContentStream(shared);
}

export { closesMessage, contentBody } from "@haruyuki/core";
export type { ClosingChange } from "@haruyuki/core";
