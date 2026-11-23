/**
 * The editor shell's adapter over the shared live content stream.
 *
 * Why this shell still has a file of its own
 *   Two things here are the editor shell's and nobody else's. The first is the
 *   outlet: frames leave through the injected `emit(channel, frame)`, which is the
 *   one route out of the core child process. The second is the conversation
 *   source: this process never has to guess, because the merger lifted the id from
 *   the frame's own runtime block. The assembly, the close guard and the frame
 *   envelope are the same code in both shells and live in `@haruyuki/core`.
 *
 * Why the changes are assembled in this process rather than the extension host
 *   The changes come from the engine's own channel, which lives here. Lifting raw
 *   changes to the host and assembling there would ship every `MergerChange` across
 *   the pipe and keep two assemblies of the same thing.
 *
 * Why the frames leave through the outlet's injected direction
 *   `content.update` is a registered frame type on the `stream` channel, and the
 *   outlet is already the one path a frame takes out of this process. That is what
 *   makes this a wiring job rather than a protocol change: the host already
 *   forwards frames to the webview, and the webview already reads the three
 *   channels.
 */

import {
  createContentStream,
  type ContentStream as SharedContentStream,
  type ContentStreamOptions as SharedContentStreamOptions,
} from "@haruyuki/core";
import type { Frame, FrameChannel } from "@haruyuki/protocol";

/** What the panel's live path is built from. */
export interface PanelContentOptions {
  /** Send one assembled frame out through the outlet. */
  readonly emit: (channel: FrameChannel, frame: Frame) => void;
  /** Diagnostic sink: codes and counts only, never message text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** What the command service calls. */
export type PanelContent = SharedContentStream;

/**
 * Build this shell's live content stream.
 *
 * Two of the three policy answers are this shell's own and are unchanged:
 *
 * - the conversation comes from the change itself, because this process reads it
 *   off the frame the merger already annotated rather than from a page it does not
 *   own;
 * - a refused change is not counted, because the only reader of the count is a
 *   log line and this shell has never counted them.
 *
 * The third is a deliberate change of behaviour, and it is the reason extracting
 * the stream was worth doing instead of copying it again:
 *
 * - the close guard now runs *before* the model, which is the desktop shell's
 *   ordering and the only one that can be correct. It used to run after. That
 *   meant the model assembled a frame the guard then refused, so the model held
 *   blocks the page was never given, and a later reset reported those ids in its
 *   `removes` -- telling the page to drop a block that had never been drawn.
 *   Running the guard first means a refused frame leaves nothing behind.
 *
 * @param options the outlet sink and the log
 * @returns the ingest handle and the two lifecycle calls
 */
export function createPanelContent(options: PanelContentOptions): PanelContent {
  const shared: SharedContentStreamOptions = {
    // The outlet's channel is supplied by this shell; the shared module builds the
    // frame and this adapter decides only where it goes.
    emit: (frame) => options.emit("stream", frame),
    policy: {
      conversationIdOf: (change) => change.conversationId ?? null,
      closeGuard: { placement: "before", countRefusedChanges: false },
    },
    log: options.log,
  };

  return createContentStream(shared);
}
