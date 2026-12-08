/**
 * Where a conversation pane was scrolled to, remembered across a remount.
 *
 * Why this is needed at all
 *   Switching the workspace to another agent unmounts that agent's conversation
 *   pages, and switching back mounts new ones. The layout document restores the
 *   tabs, their split and their active state, but the scroll offset lives in the
 *   mounted DOM node and nowhere else -- the page's own follower starts at the
 *   bottom. Without a memory, coming back to an agent silently moves the reader
 *   to the end of a conversation they had scrolled away from.
 *
 * Why the key is home, agent and conversation
 *   A conversation id is allocated per engine home, and two homes can hand out
 *   the same id; an agent id is allocated per home too. The home token is the
 *   dimension that keeps the same-looking key apart, the same dimension the
 *   layout and draft keys use. Nothing here is persisted: a restart is expected
 *   to start at the latest message, and a disk format for a transient reading
 *   position would be state nobody asked to keep.
 *
 * Why the value is captured by a scroll listener on the pane's host
 *   The conversation page owns its scroller, and the page layer must not grow a
 *   scroll-report seam for one shell. The host wraps the page, so a capture-phase
 *   listener sees the scroller's own scroll events without changing the page,
 *   and the host already knows the pair the pane shows.
 */

import type { WorkspaceConversationPair } from "./workspace-agent-layout.js";

/** How many panes' positions are remembered before the oldest is dropped. */
const MAX_REMEMBERED = 256;

/** The last reading position for each home/agent/conversation key. */
const positions = new Map<string, number>();

/**
 * The key one pane's scroll belongs to.
 *
 * The separators are control characters no id can contain, the same spelling the
 * draft store uses for the same reason: two ids joined by a printable character
 * could be made to spell another pair's key.
 *
 * @param home the canonical home token, or null before one is active
 * @param pair the conversation the pane shows
 * @returns the memory key
 */
export function scrollMemoryKey(home: string | null, pair: WorkspaceConversationPair): string {
  return `${home ?? ""}\u0000${pair.agentId}\u0000${pair.conversationId}`;
}

/**
 * Remember one pane's offset.
 *
 * @param key the pane's key
 * @param top its scroll offset in pixels
 */
export function rememberScroll(key: string, top: number): void {
  if (!Number.isFinite(top)) return;

  // Re-inserting moves the key to the end, so the map's insertion order is the
  // eviction order and a pane the reader keeps using never ages out.
  positions.delete(key);
  positions.set(key, Math.max(0, top));

  while (positions.size > MAX_REMEMBERED) {
    const oldest = positions.keys().next();

    if (oldest.done === true) return;

    positions.delete(oldest.value);
  }
}

/**
 * Read one pane's remembered offset.
 *
 * @param key the pane's key
 * @returns the offset, or null when this session never recorded one
 */
export function recallScroll(key: string): number | null {
  const top = positions.get(key);

  return top === undefined ? null : top;
}

/** The part of a scroll container the restore reads and writes. */
export interface ScrollMemoryTarget {
  scrollTop: number;
  readonly scrollHeight: number;
  readonly clientHeight: number;
}

export interface RestoreScrollOptions {
  readonly onSettled?: () => void;
}

/**
 * Set a scroller to a remembered offset, waiting for its content to be tall
 * enough to reach it.
 *
 * A page mounts before its history lands, so the scroller is often shorter than
 * the remembered offset on the first frame. Writing the offset then would clamp
 * it to the bottom of a short page and lose the reader's place, so the attempt
 * is repeated for a short window: the first frame whose height can reach the
 * offset wins, and the retries stop as soon as it is reached.
 *
 * @param readScroller reads the pane's scroller, or null before it mounts
 * @param top the offset to restore
 * @param options optional callbacks when restore settles or gives up
 * @returns a cancel function; calling it stops the attempts
 */
export function restoreScroll(
  readScroller: () => ScrollMemoryTarget | null,
  top: number,
  options?: RestoreScrollOptions,
): () => void {
  let frame = 0;
  let attempts = 0;
  const started = Date.now();
  let settled = false;

  const finish = (): void => {
    settled = true;
    options?.onSettled?.();
  };

  const attempt = (): void => {
    if (settled) return;

    attempts += 1;
    const scroller = readScroller();

    if (scroller !== null) {
      const reachable = scroller.scrollHeight - scroller.clientHeight;
      const timedOut = Date.now() - started > 2_000;

      // Do not settle immediately on an empty/unloaded scroller (`reachable <= 0`)
      // for small or zero offsets before history renders and scrolls to bottom.
      if ((reachable > 0 && reachable >= top) || timedOut) {
        scroller.scrollTop = top;
        finish();

        return;
      }
    }

    if (attempts > 240 && Date.now() - started > 4_000) {
      finish();

      return;
    }

    frame = requestAnimationFrame(attempt);
  };

  frame = requestAnimationFrame(attempt);

  return () => {
    settled = true;
    cancelAnimationFrame(frame);
  };
}
