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

/** What one live conversation looks like to a page. */
export interface LiveFeedValue {
  /** The blocks of the conversation in the order they were first seen. */
  readonly blocks: readonly Block[];
  /** True while at least one message is still growing. */
  readonly streaming: boolean;
  /** How many frames arrived for a message that had already closed. */
  readonly late: number;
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
 * Apply one update to a state.
 *
 * Pure on purpose: the React binding keeps the result, and a test can drive a
 * hundred frames without a component. Removals are applied before upserts, so a
 * frame that replaces one block with another under the same id keeps the new one.
 *
 * @param state the previous state
 * @param body one frame body
 * @returns the next state, or the same object when nothing changed
 */
export function applyUpdate(state: LiveState, body: ContentUpdateBody): LiveState {
  // A message that reported its close may still receive a frame, because the
  // engine's final row and the assembly's own close are two separate arrivals.
  // Drawing it would put text under a finished answer.
  if (state.closed.has(body.messageId)) {
    return { ...state, late: state.late + 1 };
  }

  const next = new Map(state.byId);
  const order = [...state.order];
  const removedSet = new Set(body.removes.filter((id) => next.has(id)));

  for (const id of removedSet) next.delete(id);

  let changed = removedSet.size > 0;

  if (changed) {
    const kept = order.filter((id) => !removedSet.has(id));
    order.length = 0;
    order.push(...kept);
  }

  for (const block of body.upserts) {
    const previous = next.get(block.id);

    if (previous === undefined) {
      order.push(block.id);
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

/** The frozen value a page gets when no provider is mounted. */
export const EMPTY_LIVE_FEED: LiveFeedValue = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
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
