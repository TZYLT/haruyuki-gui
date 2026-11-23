/**
 * The live half of a conversation: model changes in, drawable blocks out.
 *
 * Why this lives in the main process
 *   `@haruyuki/core` is a Node package whose engine transport reaches
 *   `node:module`. A renderer bundle that value-imports it throws while the
 *   module graph loads, which takes the whole window down before React ever
 *   renders: that failure was measured once already, and the dialogue page has
 *   been reading parsed blocks from here ever since. The live path has the same
 *   shape and therefore the same home.
 *
 * Why one model per conversation rather than one per shell
 *   A model holds the assembly buffers of messages that are still growing. Two
 *   conversations interleaved through one model would still work -- the buffers
 *   are keyed by message id -- but `reset()` on a conversation switch would then
 *   throw away a message the other conversation is still writing. One model per
 *   conversation makes "switch away and back" a no-op instead of a loss.
 *
 * Why the conversation id is resolved here and carried on the frame
 *   A page draws exactly one conversation, and a frame without the id would
 *   leave "which conversation is this" to whichever subscription happened to be
 *   live when the frame arrived. Arrival order is not an identity.
 */

import { createContentModel, type ContentModel } from "@haruyuki/core";
import type { Block, ContentUpdateBody, Frame } from "@haruyuki/protocol";
import type { MergerChange } from "@haruyuki/core";

/**
 * What a rendered message reports when it closed.
 *
 * The model reports an update per message; the two change kinds that end a
 * message are `message.complete` (the assembly saw the whole thing) and
 * `message.final` (the engine's own final row). Either one may be the last word,
 * so a page is told "this message stopped growing" by the first of them to
 * arrive and simply ignores the second.
 */
type ClosingChange = "message.complete" | "message.final";

/** The one consumer this module needs from the shell. */
export interface ContentStreamOptions {
  /**
   * The conversation whose blocks these are.
   *
   * A function rather than a value because the shell resolves it once the engine
   * is ready, which can happen after this module is built.
   */
  readonly conversationId: () => string | null;
  /** The bridge sink. Every frame this module produces leaves through exactly this. */
  readonly send: (frame: Frame) => void;
  /** Diagnostic sink: codes and counters, never block text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle the composition root keeps. */
export interface ContentStream {
  /** Feed one merged change. Never throws. */
  ingest(change: MergerChange): void;
  /** Drop every model's in-flight state, for a connection or conversation boundary. */
  reset(): void;
  /** Read-only counters, for the one log line that says the stream is alive. */
  stats(): { readonly frames: number; readonly dropped: number };
}

/**
 * The body one frame carries for one update.
 *
 * `complete` is decided per message, not per update: the model reports an update
 * for the closing change too, and a page needs to know that this was the last
 * one rather than inferring it from an empty upsert list.
 *
 * @param conversationId the conversation the update belongs to
 * @param update the model's update
 * @param complete whether this was the message's closing update
 * @returns the frame body
 */
export function contentBody(
  conversationId: string,
  update: {
    readonly messageId: string;
    readonly upserts: readonly Block[];
    readonly removes: readonly string[];
  },
  complete: boolean,
): ContentUpdateBody {
  return {
    conversationId,
    messageId: update.messageId,
    upserts: update.upserts,
    removes: update.removes,
    complete,
  };
}

/**
 * Whether one change ends the message it names.
 *
 * `message.reset` is deliberately absent: a reset means the engine re-sent the
 * message from the start, so the message is growing again rather than finished.
 *
 * @param change one merged change
 * @returns whether the change closes its message
 */
export function closesMessage(change: MergerChange): change is MergerChange & {
  readonly kind: ClosingChange;
} {
  return change.kind === "message.complete" || change.kind === "message.final";
}

/**
 * Build the live content stream.
 *
 * Nothing is built until the first change arrives: a shell whose engine never
 * connects pays for one closure and no model.
 *
 * @param options the conversation source and the sink
 * @returns the ingest handle and the two lifecycle calls
 */
export function createContentStream(options: ContentStreamOptions): ContentStream {
  const log = options.log ?? ((): void => undefined);

  /** One model per conversation id; the id is the key because that is the scope. */
  const models = new Map<string, ContentModel>();

  /** A message whose closing frame already left, so a late update can be dropped. */
  const closed = new Set<string>();

  let frames = 0;
  let dropped = 0;

  /** The model for one conversation, created on first use. */
  function modelFor(conversationId: string): ContentModel {
    const existing = models.get(conversationId);

    if (existing !== undefined) return existing;

    const model = createContentModel();
    models.set(conversationId, model);

    return model;
  }

  function ingest(change: MergerChange): void {
    const conversationId = options.conversationId();

    // A change with no conversation cannot be addressed to a page. Dropping it is
    // the only honest answer: filing it under a made-up id would draw it on a
    // page that asked for a different conversation.
    if (conversationId === null || conversationId === "") {
      dropped += 1;

      return;
    }

    // A message that already reported its close may still receive one more
    // frame, because the engine's final row and the assembly's own close are two
    // separate arrivals. Drawing that frame would put text under a finished
    // answer, so it is counted and skipped.
    //
    // A resend is not that frame. When the engine starts a message over, the
    // assembly reports `message.reset` for it, and afterwards rebuilds the very
    // same message id from the first piece: that content has never been shown, so
    // refusing it would swallow the whole second run. The close is forgotten
    // here, which is the only place that can tell the two apart -- both arrive
    // under an id the set already holds.
    const messageId = messageIdOf(change);

    if (change.kind === "message.reset" && messageId !== null) closed.delete(messageId);

    if (messageId !== null && closed.has(messageId)) {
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
      log("CONTENT_INGEST_FAILED", { conversationId });
      dropped += 1;

      return;
    }

    if (updates.length === 0) return;

    const complete = closesMessage(change);

    for (const update of updates) {
      if (complete) closed.add(update.messageId);

      // The order blocks reach a page is the order they are drawn in, so a block
      // drawn out of reading order is either one that arrived late (`at` is the
      // arrival time the mover saw) or one the page placed wrong. `complete` is
      // here because a whole message arriving in one closing update is a different
      // shape from a streamed one, and the two are drawn identically.
      log("CONTENT_UPSERTS", {
        conversationId,
        messageId: update.messageId,
        kind: change.kind,
        at: change.at,
        complete,
        ids: update.upserts.map((block) => block.id),
        removes: update.removes,
      });

      options.send({
        v: 1,
        ch: "stream",
        seq: 0,
        t: "content.update",
        body: contentBody(conversationId, update, complete),
      });

      frames += 1;
    }

    log("CONTENT_UPDATES", { conversationId, count: updates.length, complete });
  }

  return {
    ingest,
    reset() {
      for (const model of models.values()) {
        try {
          model.reset();
        } catch {
          // A reset that throws leaves a stale model behind; the next ingest
          // rebuilds from the changes it receives, so this is not fatal.
          log("CONTENT_RESET_FAILED", {});
        }
      }

      closed.clear();
    },
    stats() {
      return { frames, dropped };
    },
  };
}

/**
 * The message a change names, when it names one.
 *
 * `message.final` carries a nullable id, and `turn.*` changes name a turn rather
 * than a message; both answer `null` here so the closed-set check above cannot
 * be fooled by a change that has no message of its own.
 *
 * @param change one merged change
 * @returns the message id, or `null`
 */
function messageIdOf(change: MergerChange): string | null {
  switch (change.kind) {
    case "message.delta":
    case "message.complete":
    case "message.reset":
      return change.messageId;
    case "message.final":
      return change.messageId;
    default:
      return null;
  }
}
