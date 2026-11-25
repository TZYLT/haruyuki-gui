/**
 * The live conversation store: blocks that grow while a page watches them.
 *
 * Why this is not the history feed
 *   The history feed holds pages read from the engine: it replaces its whole
 *   block list when a page arrives, and the page it replaced is gone. A live
 *   turn arrives one increment at a time, and every increment is an *edit* of
 *   something already on screen. Mixing the two would make "load older" able to
 *   throw away a turn that is still growing, so they are two stores and the page
 *   reads both.
 *
 * Why upsert by id rather than append
 *   A block id is stable for the same source content, and the model replaces a
 *   block in place as its text grows: `b-1` is the same prose line from the first
 *   character to the last. Appending would draw the same sentence once per
 *   delta, which on a long answer is thousands of copies.
 *
 * Why a message that reported its close refuses later updates
 *   The engine and the assembly each report the end of a message, and a frame
 *   can still be in flight when the second one lands. Drawing it would append
 *   text under a finished answer -- a visible lie about what the model said, and
 *   one the reader has no way to notice.
 *
 * Why outside a provider the hook answers an empty feed instead of throwing
 *   The panel legitimately mounts the page before it has a conversation, and a
 *   throw there would turn "no live turn yet" into an error boundary for the
 *   whole page. An empty list is the honest answer, and the page already draws
 *   its own empty state.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";

/** The three facts a page draws about one conversation. */
export interface LiveFeedReading {
  /** The blocks of the conversation in the order they were first seen. */
  readonly blocks: readonly Block[];
  /** True while at least one message is still growing. */
  readonly streaming: boolean;
  /** How many frames arrived for a message that had already closed. */
  readonly late: number;
}

/** What one live conversation looks like to a page. */
export interface LiveFeedValue extends LiveFeedReading {
  /**
   * One named conversation's reading, when the host keeps more than one.
   *
   * A window can show two conversations at once, and the engine streams both.
   * The flat fields above then answer only for whichever conversation the window
   * happens to be showing, which is the wrong answer for a pane whose own params
   * name another one: both panes would draw the same turn. A host that keeps a
   * bucket per conversation supplies this read, and a page that knows which
   * conversation it is drawing uses it.
   *
   * Optional so a host that keeps one conversation -- and every test that does
   * not need two -- satisfies the type with the flat fields alone.
   *
   * @param conversationId the conversation to read, or `null` for none
   * @returns that conversation's reading; empty when it has no blocks yet
   */
  readonly read?: (conversationId: string | null) => LiveFeedReading;
  /**
   * Observe every conversation's traffic, when {@link read} is supplied.
   *
   * A pair, not a lone read: the read above answers for a specific bucket, and a
   * page that read it without subscribing would draw that bucket once and then
   * never again, because the host's own subscription re-renders the tree only
   * when *its* conversation changes. A second pane's frames would arrive in the
   * store and never reach the pane.
   *
   * @param listener called after any conversation's frames are applied
   * @returns an idempotent unsubscribe
   */
  readonly subscribe?: (listener: () => void) => () => void;
  /** Apply one frame body. A repeated frame is a no-op. */
  readonly apply: (body: ContentUpdateBody) => void;
  /** Drop everything: a different conversation, or a replay after a reconnect. */
  readonly reset: () => void;
}

/**
 * The reducer's state.
 *
 * `byId` sits beside `order` because a lookup per upsert would otherwise be a
 * scan of every block on screen, and a long answer is the case this whole path
 * exists for. `closed` is explicit rather than derived from the block list: a
 * tool-only turn produces no blocks at all, and inferring "closed" from "no
 * blocks" would then drop that turn's close and tell the page it is still
 * streaming.
 *
 * `order` may name a block `byId` no longer holds. That is a hole, not a
 * mistake: a removal keeps the id's place so that a block rebuilt under the
 * same id returns to where the reader first saw it. `blocksOf` resolves every
 * id through `byId`, so a hole draws nothing.
 */
export interface LiveState {
  readonly order: readonly string[];
  readonly byId: ReadonlyMap<string, Block>;
  /** Messages that reported their close; later updates for them are dropped. */
  readonly closed: ReadonlySet<string>;
  /** How many late frames were dropped, so a support bundle can show it. */
  readonly late: number;
}

/** The state before any frame. */
export const INITIAL_LIVE_STATE: LiveState = Object.freeze({
  order: Object.freeze([]) as readonly string[],
  byId: new Map<string, Block>(),
  closed: new Set<string>(),
  late: 0,
});

/**
 * How many holes `order` may keep for blocks that were removed and never came
 * back.
 *
 * A hole is what makes a resend land in its original place, so dropping it the
 * moment a block disappears would reintroduce the reordering. Keeping every
 * hole forever is worse: a conversation that resets a message on every turn
 * would grow one useless id per turn for the life of the page. The bound is the
 * same order of magnitude as the block table the core keeps, which is far more
 * blocks than fit on a screen at once.
 */
export const ORDER_HOLE_LIMIT = 512;

/**
 * Drop the oldest holes beyond {@link ORDER_HOLE_LIMIT}, in place.
 *
 * Only ids that `byId` no longer holds are candidates: dropping a live id would
 * lose a block that is still on screen.
 *
 * @param order the id list to prune, oldest first
 * @param byId the blocks that still exist
 */
function pruneHoles(order: string[], byId: ReadonlyMap<string, Block>): void {
  let holes = 0;
  for (const id of order) {
    if (!byId.has(id)) holes += 1;
  }

  if (holes <= ORDER_HOLE_LIMIT) return;

  const excess = holes - ORDER_HOLE_LIMIT;
  const dropped = new Set<string>();
  let remaining = excess;

  for (const id of order) {
    if (remaining === 0) break;
    if (byId.has(id)) continue;
    dropped.add(id);
    remaining -= 1;
  }

  const kept = order.filter((id) => !dropped.has(id));
  order.length = 0;
  order.push(...kept);
}

/**
 * Apply one update to a state.
 *
 * Pure on purpose: the React binding keeps the result, and a test can drive a
 * hundred frames without a component. Removals are applied before upserts, so a
 * frame that replaces one block with another under the same id keeps the new one.
 *
 * A removal clears the block but not its place. The one producer of a removal is
 * a message resent from the start, and that message rebuilds its blocks under
 * the ids it used before: forgetting where they stood would append the reader's
 * first step after every later one, which is the live order disagreeing with the
 * same conversation read back from history.
 *
 * @param state the previous state
 * @param body one frame body
 * @returns the next state, or the same object when nothing changed
 */
/**
 * How one update is to be applied.
 *
 * `reopen` exists for the one update that is not part of a message's stream: the
 * correction a shell applies after the reader answers an approval. A tool call's
 * message closes when the call is *asked*, not when it is answered -- the engine
 * sends the approval request as a finished message -- so that correction is aimed
 * at a message already marked closed, and the guard below would drop it as late.
 * That is what happened: the shell emitted the correction, the store discarded it,
 * and the card kept saying it was waiting.
 *
 * It is not a general permission. Only a caller that knows its update corrects an
 * existing block, rather than adding to a finished one, passes it.
 */
export interface ApplyOptions {
  /** Apply even to a message that already reported its close. */
  readonly reopen?: boolean;
}

/**
 * Apply one content update to a live state.
 *
 * @param state the state to update
 * @param body the update
 * @param options how to apply it; see {@link ApplyOptions}
 * @returns the new state, or the same one when nothing changed
 */
export function applyUpdate(
  state: LiveState,
  body: ContentUpdateBody,
  options?: ApplyOptions,
): LiveState {
  // The correction a shell applies after the reader answers an approval is not a
  // continuation: the approval request arrives as a finished message, so this
  // update is aimed at one already closed. The body says so itself, which is why
  // the receiver does not have to guess -- `ApplyOptions.reopen` is the same
  // permission for a caller that applies a body it built locally.
  const reopen = options?.reopen === true || body.correction === true;

  // The guard protects one thing: text. A message that reported its close must not
  // grow more prose, because that would draw words under a finished answer. A tool
  // call is not prose -- its row is a status, and a status changes after the close.
  //
  // The engine reports a tool's message as finished when the call is *asked*: the
  // approval request, the running state and the result are three separate frames
  // for one message id, each carrying `complete: true`. Treating the first of them
  // as the end of the message dropped the other two, so a card froze at whatever
  // state it happened to reach first -- approved calls stuck at "running", and the
  // result that followed never drawn.
  //
  // So the refusal is scoped to what it was written for: a body whose blocks are all
  // text or code for a closed message is late; anything else is a status correction
  // and is applied.
  const messageClosed = state.closed.has(body.messageId);

  // A removal-only body for a closed message is the tail of a close, not a status
  // change: nothing in it names a tool call, so it stays refused.
  const statusCorrection = body.upserts.some(
    (block) => block.type !== "text" && block.type !== "code",
  );

  if (messageClosed && !reopen && !statusCorrection) {
    return { ...state, late: state.late + 1 };
  }

  const next = new Map(state.byId);
  const order = [...state.order];
  const removedSet = new Set(body.removes.filter((id) => next.has(id)));

  for (const id of removedSet) next.delete(id);

  let changed = removedSet.size > 0;

  // An id can already have a place for two reasons: this very frame removed it
  // just before naming it again, or an earlier frame left a hole. The first is a
  // set lookup; the second only exists once the map is smaller than the list, so
  // a streamed frame without a removal pays one comparison, not a set.
  const holes = state.order.length !== state.byId.size;
  const placed = holes || removedSet.size > 0 ? new Set(state.order) : null;

  for (const block of body.upserts) {
    const previous = next.get(block.id);

    if (previous === undefined) {
      // A hole means this block was here before and is being rebuilt: its place
      // is still in `order`, and appending again would draw it twice.
      const alreadyPlaced = removedSet.has(block.id) || placed?.has(block.id) === true;

      if (!alreadyPlaced) order.push(block.id);
    } else if (previous === block) {
      // An identical replacement is not a change: the model can re-send a block
      // it already sent, and re-rendering for it would re-run a highlight pass
      // for nothing.
      continue;
    }

    next.set(block.id, block);
    changed = true;
  }

  const closed = body.complete ? new Set([...state.closed, body.messageId]) : state.closed;

  if (!changed && closed === state.closed) return state;

  // Only a removal can push the hole count over the bound.
  if (removedSet.size > 0) pruneHoles(order, next);

  return { order, byId: next, closed, late: state.late };
}

/**
 * The blocks of a state, in first-seen order.
 *
 * Removals leave holes in the id list, so the list is filtered through the map
 * rather than trusted: an id that was removed and never re-added has no block.
 *
 * @param state one state
 * @returns the blocks to draw, oldest first
 */
export function blocksOf(state: LiveState): readonly Block[] {
  const blocks: Block[] = [];

  for (const id of state.order) {
    const block = state.byId.get(id);

    if (block !== undefined) blocks.push(block);
  }

  return blocks;
}

/** Whether any message is still growing. */
export function isStreaming(state: LiveState): boolean {
  for (const block of state.byId.values()) {
    if (block.type === "text" || block.type === "code") {
      if (block.status === "streaming") return true;
    }
  }

  return false;
}

/**
 * Whether any tool call on the page has not finished yet.
 *
 * Why this is separate from {@link isStreaming}, and why a caller usually wants
 * both
 *   Text stops growing before the turn does. An assistant that writes a sentence,
 *   then calls a tool, then writes another one is not streaming during the tool
 *   call -- so `streaming` alone reports "the turn is over" while a tool is still
 *   running. A page that refreshes turn-scoped facts on that edge asks too early:
 *   the fact the turn is about to produce does not exist yet, and nothing asks
 *   again.
 *
 *   Concretely, an agent that marks a topic does it *as a tool call*. Reading the
 *   topic index when the text stopped returns the index from before the mark, and
 *   the divider then only appears after a restart -- which is exactly what a real
 *   run reported.
 *
 * @param blocks the blocks on the page
 * @returns whether a call is still awaiting approval or running
 */
export function hasInFlightTools(blocks: readonly Block[]): boolean {
  for (const block of blocks) {
    if (block.type !== "tool_call") continue;

    if (block.status === "awaiting_approval" || block.status === "running") return true;
  }

  return false;
}

/** The frozen value a page gets when no provider is mounted. */
/** The one empty reading, so an idle conversation never re-renders. */
const EMPTY_READING: LiveFeedReading = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
});

/** The frozen value a page gets when no provider is mounted. */
export const EMPTY_LIVE_FEED: LiveFeedValue = Object.freeze({
  blocks: EMPTY_READING.blocks,
  streaming: false,
  late: 0,
  // A host with nothing to read has one conversation's worth of nothing: naming
  // any conversation answers the same empty reading, so a pane that knows its id
  // still draws its ordinary empty state rather than falling back to a throw.
  read: (): LiveFeedReading => EMPTY_READING,
  apply: (): void => undefined,
  reset: (): void => undefined,
});

/** The context, private so the hook is the only way in. */
const LiveFeedContext = createContext<LiveFeedValue | null>(null);

/** Props of {@link LiveFeedProvider}. */
export interface LiveFeedProviderProps {
  /** The host's current value. */
  readonly value: LiveFeedValue;
  /** The subtree whose pages may read it. */
  readonly children: ReactNode;
}

/**
 * Provide one host's live conversation to a page subtree.
 *
 * @param props the value and the subtree
 * @returns the provider element
 */
export function LiveFeedProvider({ value, children }: LiveFeedProviderProps): ReactElement {
  return <LiveFeedContext.Provider value={value}>{children}</LiveFeedContext.Provider>;
}

/**
 * Read the live conversation of the surrounding provider.
 *
 * @returns the host's value, or the explicit empty one; never throws
 */
export function useLiveFeed(): LiveFeedValue {
  return useContext(LiveFeedContext) ?? EMPTY_LIVE_FEED;
}
