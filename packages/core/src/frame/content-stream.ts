/**
 * One live content stream, shared by both shells.
 *
 * Why this lives in the core package
 *   Each shell used to assemble the same conversation from the same merged
 *   changes with its own copy of this logic. The copies were close but not
 *   identical, and the last change before this one existed only to make the
 *   editor shell end a message when the desktop shell already did. Reading the
 *   wire is a property of the wire, not of the process that receives it, so the
 *   reading lives here once and each shell keeps only the adapter that knows its
 *   own transport.
 *
 * Why the two shells' differences are policy rather than a forced merge
 *   The copies are not equivalent. Measured on this branch, they disagree about
 *   two things: which conversation an arriving change belongs to, and whether the
 *   close guard runs before or after the model. Each answer is defensible, and
 *   folding either shell into the other's answer changes what that shell sends.
 *   A wrong merge is worse than the duplicate it removes, so the shared module
 *   owns the mechanism and takes each shell's answer as an explicit
 *   {@link ContentStreamPolicy}. Both adapters set it, so neither shell's
 *   behaviour moves; a shell that wants the other answer changes one line here
 *   instead of re-implementing the stream.
 *
 * Why one model per conversation rather than one per shell
 *   A model holds the assembly buffers of messages that are still growing. Two
 *   conversations interleaved through one model would still work -- the buffers
 *   are keyed by message id -- but `reset()` on a conversation switch would then
 *   throw away a message the other conversation is still writing. One model per
 *   conversation makes "switch away and back" a no-op instead of a loss.
 *
 * Why the close guard is a set of message ids
 *   The engine and the assembly each report the end of a message, and a frame can
 *   still be in flight when the second one lands. Drawing it would append text
 *   under a finished answer, which the reader has no way to notice. The guard is
 *   per message rather than per change because the two arrivals name the same
 *   message.
 *
 * The boundary rules this module obeys
 *   It imports nothing from `apps/*`, `electron` or `vscode`; the only shell hook
 *   is the injected `emit` callback, which is one function taking a frame. The
 *   frame itself is built here, so neither shell has to agree separately about
 *   `content.update`'s envelope.
 */

import type { Block, ContentUpdateBody, Frame } from "@haruyuki/protocol";

import {
  createContentModel,
  type ApprovalAnswerClaim,
  type ContentModel,
} from "../content/index.js";
import type { MergerChange } from "../merge/types.js";

/**
 * The change kinds that end the message they name.
 *
 * `message.complete` is the assembly saying it saw the whole message;
 * `message.final` is a whole message arriving in one piece. Either one may be
 * the last word, so a page is told "this message stopped growing" by the first
 * of them to arrive and the second is ignored.
 *
 * `turn.finished` is deliberately absent. It ends a *run*, which can hold several
 * messages, so using it would keep every message open until the whole turn was
 * over -- the opposite of what the flag means.
 *
 * `message.reset` is deliberately absent too: a reset means the engine re-sent
 * the message from the start, so the message is growing again rather than
 * finished.
 */
export type ClosingChange = Extract<MergerChange, { kind: "message.complete" | "message.final" }>;

/**
 * The most unaddressed drops one log line may stand for.
 *
 * A window whose policy answers no conversation mismatches every change of that
 * conversation, and a streaming turn produces one change per delta. At the limit a
 * burst costs one line per 4096 drops, which a reader can still follow, while the
 * running total each line carries keeps the size of the loss exact.
 */
const UNADDRESSED_REPORT_LIMIT = 4096;

/**
 * Whether one change ends the message it names.
 *
 * Narrowing rather than a boolean: a caller that has asked this question can read
 * the change's own fields without a second check.
 *
 * @param change one merged change
 * @returns whether the change closes its message
 */
export function closesMessage(change: MergerChange): change is ClosingChange {
  return change.kind === "message.complete" || change.kind === "message.final";
}

/**
 * Whether one change starts a message over.
 *
 * A reset means the engine re-sent the message from the beginning. The frames
 * that follow rebuild ids the close guard already holds, so the guard has to be
 * told the difference between "this id finished" and "this id is being written
 * again" -- otherwise the whole second run is dropped as late.
 *
 * @param change one merged change
 * @returns whether the change restarts its message
 */
export function resetsMessage(
  change: MergerChange,
): change is Extract<MergerChange, { kind: "message.reset" }> {
  return change.kind === "message.reset";
}

/**
 * The message a change names, when it names one.
 *
 * `message.final` carries a nullable id, and the `turn.*` and state changes name a
 * turn, a device or a queue rather than a message; all of those answer `null`, so
 * a closed-set check cannot be fooled by a change that has no message of its own.
 *
 * @param change one merged change
 * @returns the message id, or `null`
 */
export function messageIdOf(change: MergerChange): string | null {
  switch (change.kind) {
    case "message.delta":
    case "message.complete":
    case "message.reset":
    case "message.final":
      return change.messageId;
    default:
      return null;
  }
}

/**
 * The body one frame carries for one update.
 *
 * `complete` is decided per message, not per update: the model reports an update
 * for the closing change too, and a page needs to know that this was the last one
 * rather than inferring it from an empty upsert list.
 *
 * `correction` marks the one update that is not part of a message's stream. It
 * matters because a page refuses updates for a message that already reported its
 * close, and the approval request arrives as a finished message: without the mark
 * the receiver treats a real correction as a late frame and drops it, which is
 * exactly what a real run showed.
 *
 * @param conversationId the conversation the update belongs to
 * @param update the model's update
 * @param complete whether this was the message's closing update
 * @param correction whether this update corrects a block instead of extending one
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
  correction?: boolean,
): ContentUpdateBody {
  return {
    conversationId,
    messageId: update.messageId,
    upserts: update.upserts,
    removes: update.removes,
    complete,
    ...(correction === true ? { correction: true } : {}),
  };
}

/**
 * Wrap one assembled body in the frame that carries it to a page.
 *
 * `seq` is zero on purpose: the one sequencer owns the counter, and a per-producer
 * number would collide with it the moment two producers ran in one process.
 * `content.update` is a registered `stream` frame type, so the channel is not a
 * choice.
 *
 * @param body one update body
 * @returns the frame, ready for the shell's own sink
 */
export function contentUpdateFrame(body: ContentUpdateBody): Frame {
  return { v: 1, ch: "stream", seq: 0, t: "content.update", body };
}

/**
 * Where the close guard runs, and what a refusal costs.
 *
 * The two shells answer this differently, so it is one value with two shapes
 * rather than two independent booleans: "count a refusal that never reached the
 * model" only means something when the guard runs before the model, and a pair of
 * flags would let a caller ask for the combination that cannot happen.
 */
export type CloseGuardPolicy =
  | {
      /**
       * Ask the guard before the model, and never let a refused change reach it.
       *
       * The model therefore never assembles a frame the page refused, so a later
       * reset for that message reports only ids the page actually received.
       */
      readonly placement: "before";
      /**
       * Whether a refused change is counted even when it would have produced no
       * update.
       *
       * Only observable through {@link ContentStream.stats}. `true` counts one
       * drop per refused change; `false` would count only withheld updates.
       */
      readonly countRefusedChanges: boolean;
    }
  | {
      /**
       * Let the model assemble the change, then refuse each update for a closed
       * message.
       *
       * The model keeps the blocks of a frame the page refused, so a later reset
       * for that message reports ids the page never received, and a drop is
       * counted per withheld update rather than per change.
       */
      readonly placement: "after";
    };

/**
 * The two questions the shells answer differently.
 *
 * Every field here changes what a shell sends, so none of them is a constant: see
 * the module comment for why the merge is a shared mechanism with an explicit
 * policy rather than one shell's answer imposed on the other.
 */
export interface ContentStreamPolicy {
  /**
   * Which conversation an arriving change belongs to, or `null` to drop it.
   *
   * Both shells answer from the change itself: the merger lifted the id off the
   * frame's runtime block, so it cannot disagree with the frame that carried it.
   * The page is not the authority -- a window can show more than one conversation,
   * and "the one the reader is looking at" does not say where an arriving frame
   * belongs.
   *
   * A `null` (or empty) answer drops the change: filing it under a made-up id
   * would draw it on a page that asked for a different conversation.
   */
  readonly conversationIdOf: (change: MergerChange) => string | null;

  /** Where the close guard runs; see {@link CloseGuardPolicy}. */
  readonly closeGuard: CloseGuardPolicy;
}

/** The one consumer this module needs from the shell. */
export interface ContentStreamOptions {
  /**
   * Send one assembled frame out through the shell's own sink.
   *
   * The only shell hook: one shell's sink is its bridge sender, the other's is its
   * frame outlet, and this module never learns which.
   */
  readonly emit: (frame: Frame) => void;

  /** The two decisions the shells answer differently; see {@link ContentStreamPolicy}. */
  readonly policy: ContentStreamPolicy;

  /** Diagnostic sink: codes and counters, never block text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle each shell's adapter keeps. */
export interface ContentStream {
  /** Feed one merged change. Never throws. */
  ingest(change: MergerChange): void;
  /**
   * State that the reader answered these calls, and emit what that changes.
   *
   * The engine sends nothing between an answer and the result, so without this the
   * page keeps saying "waiting for approval" about a call nobody is waiting on --
   * for as long as the tool runs, and forever for a tool that never returns one.
   *
   * The frames it emits are ordinary `content.update` frames carrying the same
   * blocks a real one would, so a store cannot tell them apart and no second code
   * path exists for the guess. A later real status replaces them.
   *
   * Nothing is emitted for a call this stream never drew: an answer for another
   * conversation's request, or for one already past the gate, changes nothing.
   *
   * Why it takes no conversation id
   *   An earlier version did, and looked the model up by it. That was a silent
   *   no-op waiting to happen: the models are keyed by the conversation each change
   *   named -- the policy's answer -- while the id a caller has in hand comes from
   *   the engine's approval record. Two names for the same conversation, or one of
   *   them normalised differently, and the lookup missed with no error and no
   *   frame.
   *
   *   So the models are searched instead. A tool call id is unique, a model that
   *   does not hold it produces nothing, and every frame carries the key of the
   *   model that produced it -- the conversation that model was built for, which is
   *   the id a real content frame would carry.
   *
   * @param answers the calls and how they were answered
   */
  applyApprovalAnswers(answers: readonly ApprovalAnswerClaim[]): void;
  /**
   * State which calls the engine is actually waiting for an answer on.
   *
   * The message type cannot carry this: every tool call is projected as an
   * `approval_request_message` whether or not anybody will be asked, so a call that
   * auto-approves would be drawn as waiting and then sit there. The engine's
   * pending list is the only thing that knows, and this is where it is handed over.
   *
   * @param toolCallIds the calls the engine is waiting on
   */
  applyPendingApprovals(toolCallIds: readonly string[]): void;
  /** Drop every model's in-flight state, for a connection or conversation boundary. */
  reset(): void;
  /** Read-only counters, for the one log line that says the stream is alive. */
  stats(): { readonly frames: number; readonly dropped: number };
}

/**
 * Build the live content stream.
 *
 * Nothing is built until the first change arrives: a shell whose engine never
 * connects pays for one closure and no model.
 *
 * @param options the sink and the policy answers
 * @returns the ingest handle and the two lifecycle calls
 */
/**
 * The tool call ids one update carries.
 *
 * @param update one update
 * @returns the ids of the calls it upserts
 */
function toolCallsOf(update: { readonly upserts: readonly Block[] }): readonly string[] {
  const ids: string[] = [];

  for (const block of update.upserts) {
    if (block.type === "tool_call") ids.push(block.toolCallId);
  }

  return ids;
}
export function createContentStream(options: ContentStreamOptions): ContentStream {
  const log = options.log ?? ((): void => undefined);
  const { policy } = options;

  /** One model per conversation id; the id is the key because that is the scope. */
  const models = new Map<string, ContentModel>();

  /** A message whose closing frame already left, so a late update can be dropped. */
  const closed = new Set<string>();

  let frames = 0;
  let dropped = 0;

  /**
   * Unaddressed drops, and the counters that keep reporting them bounded.
   *
   * The branch that uses these is on the streaming path -- an unaddressable change
   * is one per delta, for as long as the window and the policy disagree -- so a
   * line per drop would bury the one message that matters. The cadence doubles
   * instead: the first drop is reported, then the second, fourth, eighth ... up to
   * one line per {@link UNADDRESSED_REPORT_LIMIT} drops. It is a count rather than
   * a clock so that a burst and a trickle report the same way, and so a test can
   * drive it deterministically.
   */
  let unaddressedDrops = 0;
  let unaddressedNextReport = 1;

  /** The model for one conversation, created on first use. */
  function modelFor(conversationId: string): ContentModel {
    const existing = models.get(conversationId);

    if (existing !== undefined) return existing;

    const model = createContentModel();
    models.set(conversationId, model);

    return model;
  }

  /**
   * Whether the guard refuses this change, applying its side effect first.
   *
   * A reset forgets the close before the question is asked, which is the only
   * place that can tell "this id finished" from "this id is being written again":
   * both arrive under an id the set already holds.
   *
   * @param change one merged change
   * @returns whether this change is for a message that already closed
   */
  function guardRefuses(change: MergerChange): boolean {
    if (resetsMessage(change)) closed.delete(change.messageId);

    const messageId = messageIdOf(change);

    return messageId !== null && closed.has(messageId);
  }

  /**
   * Report an unaddressed drop, at a cadence that cannot flood the log.
   *
   * Both numbers are cumulative over the stream's lifetime, never over the
   * interval: `dropped` is every unaddressed change this stream has lost, and
   * `suppressed` is the rest of that total -- the ones this line names only by
   * number. A reader never has to add up a series of lines to learn the size of
   * the loss, which is the question a field report asks. The information is not
   * bounded, only the number of lines.
   *
   * @param change the change that could not be addressed
   * @param conversationId what the policy answered: null or empty, never an id
   */
  function reportUnaddressed(change: MergerChange, conversationId: string | null): void {
    unaddressedDrops += 1;

    if (unaddressedDrops < unaddressedNextReport) return;

    log("CONTENT_UNADDRESSED_CHANGE", {
      reason: "no conversation to address it to",
      requestedConversationId: conversationId,
      authorAgentId: change.authorAgentId,
      kind: change.kind,
      dropped: unaddressedDrops,
      suppressed: unaddressedDrops - 1,
    });

    unaddressedNextReport = Math.min(UNADDRESSED_REPORT_LIMIT, unaddressedNextReport * 2);
  }

  function ingest(change: MergerChange): void {
    const conversationId = policy.conversationIdOf(change);

    // A change with no conversation cannot be addressed to a page. Dropping it is
    // the only honest answer: filing it under a made-up id would draw it on a page
    // that asked for a different conversation. It is also the one drop a reader
    // could not see, so it is reported -- bounded, because this is the streaming
    // path and a mismatch lasts as long as the window does.
    if (conversationId === null || conversationId === "") {
      dropped += 1;
      reportUnaddressed(change, conversationId);

      return;
    }

    if (policy.closeGuard.placement === "before") {
      // The guard runs before the model, so a message that already reported its
      // close never reaches the assembly: the model owns no blocks for a frame the
      // page refused, and a later reset cannot report them.
      if (guardRefuses(change)) {
        if (policy.closeGuard.countRefusedChanges) dropped += 1;

        return;
      }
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

    if (policy.closeGuard.placement === "after") {
      // The model has already run, so the guard's side effect still has to happen
      // here. Only a reset has one, and it is idempotent with the loop below.
      if (resetsMessage(change)) closed.delete(change.messageId);
    }

    for (const update of updates) {
      if (policy.closeGuard.placement === "after" && closed.has(update.messageId)) {
        dropped += 1;

        continue;
      }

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
        // The status a tool call carries, because a card that says "waiting for
        // approval" when nobody is waiting is otherwise indistinguishable in the
        // log from one that never received the change at all.
        states: update.upserts
          .filter((block) => block.type === "tool_call")
          .map((block) => (block.type === "tool_call" ? block.status : "")),
        removes: update.removes,
      });

      options.emit(contentUpdateFrame(contentBody(conversationId, update, complete)));

      frames += 1;
    }

    log("CONTENT_UPDATES", { conversationId, count: updates.length, complete });
  }

  return {
    ingest,
    applyPendingApprovals(toolCallIds) {
      if (toolCallIds.length === 0) return;

      for (const [conversationId, model] of models) {
        let updates;

        try {
          updates = model.applyPendingApprovals(toolCallIds);
        } catch {
          log("CONTENT_PENDING_APPROVALS_FAILED", {});

          continue;
        }

        for (const update of updates) {
          frames += 1;

          try {
            // A correction like an answer: the page has already drawn this call as
            // running, and the walk back to "waiting" must get past the closed-message
            // guard for the same reason.
            options.emit(contentUpdateFrame(contentBody(conversationId, update, false, true)));
          } catch {
            log("CONTENT_PENDING_APPROVALS_SEND_FAILED", {});
          }
        }
      }
    },

    applyApprovalAnswers(answers) {
      if (answers.length === 0) return;

      /** Calls that at least one model actually moved. */
      const matched = new Set<string>();

      for (const [conversationId, model] of models) {
        let updates;

        try {
          updates = model.applyApprovalAnswers(answers);
        } catch {
          log("CONTENT_APPROVAL_ANSWER_FAILED", {});

          continue;
        }

        for (const update of updates) {
          matched.add(toolCallsOf(update).join(","));
          frames += 1;

          // The one trace this path leaves. It is not an ordinary ingest, so
          // nothing else in the log says it happened -- and a press whose card did
          // not move needs exactly this question answered: did the shell emit the
          // correction, or did it never get that far?
          log("CONTENT_APPROVAL_ANSWER_EMITTED", {
            conversationId,
            messageId: update.messageId,
            ids: update.upserts.map((block) => block.id),
            states: update.upserts
              .filter((block) => block.type === "tool_call")
              .map((block) => (block.type === "tool_call" ? block.status : "")),
          });

          try {
            options.emit(contentUpdateFrame(contentBody(conversationId, update, false, true)));
          } catch {
            log("CONTENT_APPROVAL_ANSWER_SEND_FAILED", {});
          }
        }
      }

      // A call this stream holds no waiting block for is the one failure mode that
      // leaves no other trace: the answer went out, the engine acted on it, and the
      // page goes on saying it is waiting. Recording it is the difference between
      // "the guess was not needed" and "the guess could not be made", which look
      // identical on screen.
      for (const answer of answers) {
        if (!matched.has(answer.toolCallId)) {
          log("CONTENT_APPROVAL_ANSWER_UNMATCHED", {
            toolCallId: answer.toolCallId,
            models: models.size,
          });
        }
      }
    },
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
