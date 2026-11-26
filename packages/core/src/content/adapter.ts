/**
 * Live adaptation: the merger's changes become the content model's own shapes,
 * and one message's frames become blocks.
 *
 * Two things happen here and nowhere else:
 *
 * 1. **Translation.** `message.delta` becomes a `SourceDelta` and
 *    `message.final` becomes a `SourceMessage`. The delta keeps the upstream
 *    fields verbatim -- `text` is *this frame's* new text, `parts` is the
 *    message's whole part list so far -- because the assembler below depends on
 *    both meanings. A final message with no id gets a content key instead, so
 *    replaying the same payload names the same message.
 * 2. **Block orchestration.** One `MessageState` per message. A delta appends
 *    the frame's text and folds in the part positions it has not seen. The text
 *    is appended through the part positions when the frame's `text` is exactly
 *    the text of its new text parts (the real shape), so an image between two
 *    paragraphs makes the following paragraph open a new text block; a frame
 *    whose parts do not yet carry its text falls back to appending `text`
 *    first. Because both steps append to "the last block", the source order is
 *    preserved either way.
 *
 * Idempotence is part of the contract, and it has two guards rather than one
 * because a frame can reach this layer twice in two different ways:
 *
 * 1. **The same frame object, twice.** Answered by object identity, the cheap
 *    test, before anything is translated.
 * 2. **The same frame through two mergers.** A frame that reaches the shell on
 *    two connections is merged once per connection, so two change objects carry
 *    the same text and the same `seq_id`. Identity cannot see them as the same
 *    frame, and the result is text that repeats whole sentences: "AA sem
 *    semaphoreaphore". This one is answered by `(messageId, runSeq)`, the
 *    message-local sequence the engine numbers its pieces with -- see
 *    {@link isReplayedPiece}.
 *
 * Neither guard compares content. Two frames may legitimately carry the same
 * text (a stream can send the same character or space twice in a row), and
 * comparing content here would silently shorten real text.
 *
 * Nothing here reads a clock, generates randomness, touches the network or
 * decides what a tool, a reasoning segment or a notice means. Those live in
 * their own modules; this one only assembles text and parts.
 */

import type { Block, BlockId } from "@haruyuki/protocol";

import type { AssistantPart, MergerChange } from "../merge/types.js";
import { appendText, completeMessage as finishMessage, createMessageState } from "./blocks.js";
import { createFenceState } from "./fence.js";
import { appendParts, createPartsCursor, type PartsCursor } from "./parts.js";
import { contentKey, type MessageState, type SourceDelta, type SourceMessage } from "./types.js";

/** The upstream change that carries one fragment of an assistant message. */
export type MessageDeltaChange = Extract<MergerChange, { kind: "message.delta" }>;

/** The upstream change that carries a message the merger did not assemble. */
export type MessageFinalChange = Extract<MergerChange, { kind: "message.final" }>;

/** The last frame object one message state accepted, for the repeat guard. */
type FrameMemo = {
  readonly change: SourceDelta;
};

/** Repeat guard per message; a weak key so a released state costs nothing. */
const frames = new WeakMap<MessageState, FrameMemo>();

/**
 * How many applied sequence numbers one message remembers.
 *
 * The window is memory rather than decoration: the highest accepted `runSeq`
 * alone would answer "is this piece new", while the window answers "which piece
 * is repeating", and either way a message that streams for an hour costs the
 * same as one that streams for a second.
 */
const REPLAY_WINDOW = 32;

/** One message's replay guard: the newest applied piece and a short window. */
type ReplayMemo = {
  /** The highest `runSeq` applied so far; -1 before the first piece. */
  max: number;
  /** Applied sequence numbers still inside the window, oldest first. */
  applied: number[];
  /** Pieces this message dropped as repeats, waiting to be reported. */
  dropped: number;
};

/**
 * Replay guards per message.
 *
 * Kept beside the message state for the same reason the assembler keeps its
 * `seen` map: the information belongs to the message, not to the transport.
 */
const replays = new WeakMap<MessageState, ReplayMemo>();

/** Part-position cursor per message. */
const cursors = new WeakMap<MessageState, PartsCursor>();

/**
 * Which speaker a message type belongs to.
 *
 * Live user messages carry no `role` field, and the history path uses its own
 * field, so the type is the one thing both paths have. Unknown types are
 * attributed to the system rather than guessed at.
 */
export function roleForMessageType(messageType: string): SourceMessage["role"] {
  switch (messageType) {
    case "user_message":
      return "user";
    case "assistant_message":
    case "reasoning_message":
    case "hidden_reasoning_message":
      return "assistant";
    case "tool_call_message":
    case "tool_return_message":
    case "approval_request_message":
    case "client_tool_start":
    case "client_tool_end":
      return "tool";
    default:
      return "system";
  }
}

/** Map one delta change onto the content model's delta shape, field for field. */
export function toSourceDelta(change: MessageDeltaChange): SourceDelta {
  return {
    messageId: change.messageId,
    runId: change.runId,
    runSeq: change.runSeq,
    text: change.text,
    parts: change.parts,
    first: change.first,
  };
}

/**
 * Map one final message onto a source message.
 *
 * A missing (or empty) message id is replaced by the payload's content key: the
 * same body always yields the same id, so a replayed page re-parses into the
 * same block ids instead of inventing new ones.
 */
export function toSourceMessage(change: MessageFinalChange): SourceMessage {
  return {
    id: messageIdOf(change),
    messageType: change.messageType,
    role: roleForMessageType(change.messageType),
    body: change.body,
    runId: change.runId,
    at: change.at,
  };
}

/** Start the in-flight state of one source message. */
export function createMessageStateFor(message: SourceMessage): MessageState {
  return createMessageState({
    id: message.id,
    messageType: message.messageType,
    role: message.role,
    runId: message.runId,
  });
}

/**
 * Start the in-flight state of a streamed assistant message.
 *
 * A delta is only ever produced for an assistant message, so the type and the
 * speaker are known without asking the caller; the run id comes from the frame.
 */
export function createDeltaState(change: SourceDelta): MessageState {
  return createMessageState({
    id: change.messageId,
    messageType: "assistant_message",
    role: "assistant",
    runId: change.runId,
  });
}

/**
 * Ingest one delta frame and return the blocks it created or changed.
 *
 * The frame's `text` is the text of the text parts it added -- that is how the
 * upstream assembler builds it -- so the part positions decide where the text
 * goes. When the two agree the text is appended by `appendParts`, in part
 * order; otherwise (a synthetic frame, or a frame whose parts lag behind its
 * text) the text is appended first and new text parts only mark their
 * position. The returned list is an upsert list -- never the whole message --
 * and an empty list when the frame was a repeat or carried nothing new.
 */
export function ingestDelta(state: MessageState, change: SourceDelta): readonly Block[] {
  if (isRepeatedFrame(state, change)) {
    return [];
  }
  if (isReplayedPiece(state, change)) {
    return [];
  }

  const cursor = cursorFor(state);
  const partsCarryText = textFromNewParts(change.parts, cursor.seen) === change.text;
  const changed: Block[] = partsCarryText ? [] : [...appendText(state, change.text)];

  changed.push(...appendParts(state, change.parts, cursor, partsCarryText));
  frames.set(state, { change });

  return changed;
}

/**
 * Close a message: flush the tail line and mark text/code blocks complete.
 *
 * Forwarded from the text assembler so a caller has one place to look; calling
 * it twice returns an empty list.
 */
export function completeMessage(state: MessageState): readonly Block[] {
  return finishMessage(state);
}

/** The ids of the blocks a reset would remove, in source order. */
export function removedBlockIds(state: MessageState): readonly BlockId[] {
  return state.blocks.map((block) => block.id);
}

/**
 * Drop a message's blocks and assembly state.
 *
 * Returns the ids the consumer must remove. The next delta for the same message
 * starts over: ordinals restart at zero, so identical content rebuilds
 * identical ids.
 */
export function resetMessage(state: MessageState): readonly BlockId[] {
  const removed = removedBlockIds(state);

  state.blocks.length = 0;
  state.blockIndex.clear();
  state.ordinals.clear();
  state.fence = createFenceState();

  frames.delete(state);
  cursors.delete(state);
  replays.delete(state);

  return removed;
}

/**
 * Whether this frame is the very object this message accepted last.
 *
 * Identity is the cheaper of the two repeat guards and it answers the case the
 * transport makes: one change object handed to the model twice. It cannot
 * answer a repeat that arrives as two objects, which is what
 * {@link isReplayedPiece} is for.
 */
function isRepeatedFrame(state: MessageState, change: SourceDelta): boolean {
  const memo = frames.get(state);
  return memo !== undefined && memo.change === change;
}

/**
 * Whether this fragment is a piece this message has already applied.
 *
 * The upstream merger removes re-delivered frames, but it does so *per stream*:
 * a frame that reaches the shell on two connections is assembled twice, into two
 * change objects that share `seq_id` and text. Each merger is right that its own
 * piece is new; only the message's own numbering sees one piece. Without this
 * guard the second copy appends after the first and the reader sees whole
 * fragments twice: "AA sem semaphoreaphore is is a a counter".
 *
 * The rule is that a message's pieces are numbered in order, so a piece is new
 * only when its `runSeq` is above the highest one applied. Anything at or below
 * that watermark is refused. The window of recent numbers is what tells a piece
 * that just arrived twice apart from one that is merely behind, and it is bounded
 * because a message streams for as long as its answer does; the watermark alone
 * would answer the same question, but not say which piece repeated.
 *
 * A genuine resend is not swallowed here: the engine restarts a message's
 * numbering together with a `message.reset`, and a reset drops this memo with
 * the rest of the message's assembly state, so the resent pieces start from a
 * fresh watermark.
 */
function isReplayedPiece(state: MessageState, change: SourceDelta): boolean {
  const memo = replayFor(state);

  // The common case, answered exactly: a piece that is still in the window has
  // been applied and must not be applied again.
  if (memo.applied.includes(change.runSeq)) {
    memo.dropped += 1;
    return true;
  }

  if (change.runSeq <= memo.max) {
    // Below the watermark but no longer in the window. The stream has moved
    // past this position, so appending it now would put old text after newer
    // text; it is refused like a repeat, and counted the same way.
    memo.dropped += 1;
    return true;
  }

  memo.max = change.runSeq;
  memo.applied.push(change.runSeq);
  if (memo.applied.length > REPLAY_WINDOW) {
    memo.applied.shift();
  }
  return false;
}

/** The replay guard of one message, created on first use. */
function replayFor(state: MessageState): ReplayMemo {
  const held = replays.get(state);
  if (held !== undefined) {
    return held;
  }
  const created: ReplayMemo = { max: -1, applied: [], dropped: 0 };
  replays.set(state, created);
  return created;
}

/**
 * How many fragments this message has dropped as repeats since the last read.
 *
 * Reads and clears, so the model can keep a running total that survives the
 * message being released; a message state is thrown away with its turn, and a
 * counter that vanished with it would hide the defect exactly when it matters.
 */
export function takeReplayedDeltas(state: MessageState): number {
  const memo = replays.get(state);
  if (memo === undefined || memo.dropped === 0) {
    return 0;
  }
  const dropped = memo.dropped;
  memo.dropped = 0;
  return dropped;
}

/** The part cursor of one message, created on first use. */
function cursorFor(state: MessageState): PartsCursor {
  const held = cursors.get(state);
  if (held !== undefined) {
    return held;
  }
  const created = createPartsCursor();
  cursors.set(state, created);
  return created;
}

/**
 * The text of the text parts this cursor has not handled yet.
 *
 * This is the text a real delta carries: the assembler adds its parts and
 * reports their text together. Empty when the frame added no text part.
 */
function textFromNewParts(parts: readonly AssistantPart[], seen: number): string {
  let text = "";

  for (let index = seen; index < parts.length; index += 1) {
    const part = parts[index];
    if (part !== undefined && part.type === "text" && typeof part.text === "string") {
      text += part.text;
    }
  }

  return text;
}

/**
 * A message's id, falling back to the payload's stable content key.
 *
 * The key covers the message type as well as the body: a page can hold the same
 * payload as a user message and as an assistant message, and those are two
 * messages, not one. `contentKey` sorts object keys, so the field order here
 * does not matter and a replay of the same pair names the same message.
 */
function messageIdOf(change: MessageFinalChange): string {
  const id = change.messageId;
  if (typeof id === "string" && id.length > 0) {
    return id;
  }
  return contentKey({ messageType: change.messageType, body: change.body });
}
