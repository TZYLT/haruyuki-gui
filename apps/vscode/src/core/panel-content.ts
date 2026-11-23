/**
 * The panel's live conversation, assembled in the core child.
 *
 * Why it is assembled here rather than in the extension host
 *   The changes come from the engine's own channel, which lives in this process.
 *   Lifting raw changes to the host and assembling there would ship every
 *   `MergerChange` across the pipe and keep two assemblies of the same thing.
 *
 * Why the frames leave through the outlet's injected direction
 *   `content.update` is a registered frame type on the `stream` channel, and the
 *   outlet is already the one path a frame takes out of this process. That is
 *   what makes this a wiring job rather than a protocol change: the host already
 *   forwards frames to the webview, and the webview already reads the three
 *   channels.
 */

import { createContentModel, type ContentModel, type MergerChange } from "@haruyuki/core";
import type { FrameChannel } from "@haruyuki/protocol";
import type { Block, ContentUpdateBody, Frame } from "@haruyuki/protocol";

/** What the panel's live path is built from. */
export interface PanelContentOptions {
  /** Send one assembled frame out through the outlet. */
  readonly emit: (channel: FrameChannel, frame: Frame) => void;
  /** Diagnostic sink: codes and counts only, never message text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** What the command service calls. */
export interface PanelContent {
  /** Offer one change; a change that produces no blocks produces no frame. */
  ingest(change: MergerChange): void;
  /** Forget everything: a conversation switch or a reconnect. */
  reset(): void;
  /** How many frames were sent and how many changes were dropped. */
  stats(): { readonly frames: number; readonly dropped: number };
}

/**
 * Whether one change closes its message.
 *
 * A turn's end is the engine's own statement that nothing more is coming, so it
 * is the only arm the page may stop drawing a caret on.
 *
 * @param change one merger change
 * @returns whether the turn finished
 */
function closesMessage(change: MergerChange): boolean {
  return (change as { readonly kind?: unknown }).kind === "turn.finished";
}

/**
 * The message a change starts over, or `null` when it does not start one.
 *
 * A reset says the engine re-sent the message from the beginning. The frames that
 * follow it rebuild ids the close guard already holds, so the guard has to be told
 * the difference between "this id finished" and "this id is being written again".
 *
 * @param change one merger change
 * @returns the message id being restarted, or `null`
 */
function resendsMessage(change: MergerChange): string | null {
  const candidate = change as { readonly kind?: unknown; readonly messageId?: unknown };

  if (candidate.kind !== "message.reset") return null;

  return typeof candidate.messageId === "string" ? candidate.messageId : null;
}

/**
 * Build the panel's live path.
 *
 * @param options the conversation, the outlet and the log
 * @returns the two verbs the command service calls, plus its counters
 */
export function createPanelContent(options: PanelContentOptions): PanelContent {
  const models = new Map<string, ContentModel>();
  const closed = new Set<string>();

  let frames = 0;
  let dropped = 0;

  /** The model for one conversation, built on first use. */
  function modelFor(conversationId: string): ContentModel {
    const existing = models.get(conversationId);

    if (existing !== undefined) return existing;

    const created = createContentModel();

    models.set(conversationId, created);

    return created;
  }

  return {
    ingest(change: MergerChange): void {
      // The change carries its own conversation: the merger read it from the
      // frame's runtime block, and this process never has to guess one. A page
      // then drops a body for a conversation it is not showing, which is a
      // renderer decision, not this one.
      const conversationId = change.conversationId;

      if (conversationId === undefined || conversationId === "") {
        dropped += 1;

        return;
      }

      let updates: readonly {
        readonly messageId: string;
        readonly upserts: readonly Block[];
        readonly removes: readonly string[];
      }[];

      try {
        updates = modelFor(conversationId).ingest(change);
      } catch {
        // The model documents that it never throws. If that regresses, one change
        // must cost one change rather than the session.
        options.log("PANEL_CONTENT_INGEST_FAILED", { conversationId });
        dropped += 1;

        return;
      }

      if (updates.length === 0) return;

      // A resend is not a late frame. When the engine starts a message over the
      // assembly reports `message.reset` for it and then rebuilds the very same
      // id from the first piece; that content has never been shown, so refusing
      // it would swallow the whole second run.
      //
      // This is defensive here. A message id enters `closed` only through
      // `closesMessage`, which recognises `turn.finished`, and a turn publishes
      // blocks only while it has open tool calls — so in practice the guard is
      // rarely armed, and the release below changes nothing. It stays because the
      // guard's own rule is what the desktop shell also needs, and a turn that
      // does end with an open call would otherwise warn wrongly.
      const resendId = resendsMessage(change);

      if (resendId !== null) closed.delete(resendId);

      const complete = closesMessage(change);

      for (const update of updates) {
        // A message that already reported its close may still receive one more
        // frame. Drawing it would put text under a finished answer.
        if (closed.has(update.messageId)) {
          dropped += 1;

          continue;
        }

        if (complete) closed.add(update.messageId);

        const body: ContentUpdateBody = {
          conversationId,
          messageId: update.messageId,
          upserts: update.upserts,
          removes: update.removes,
          complete,
        };

        options.emit("stream", {
          v: 1,
          ch: "stream",
          seq: 0,
          t: "content.update",
          body,
        } as Frame);

        frames += 1;
      }

      options.log("PANEL_CONTENT_UPDATES", { conversationId, count: updates.length, complete });
    },

    reset(): void {
      for (const model of models.values()) {
        try {
          model.reset();
        } catch {
          // A reset that throws leaves a stale model behind; the next ingest
          // rebuilds from the changes it receives, so this is not fatal.
          options.log("PANEL_CONTENT_RESET_FAILED", {});
        }
      }

      closed.clear();
    },

    stats: () => ({ frames, dropped }),
  };
}
