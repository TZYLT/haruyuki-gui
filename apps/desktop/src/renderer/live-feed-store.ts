/**
 * The desktop shell's live conversation store.
 *
 * Why a store outside React
 *   A `content.update` frame arrives on the bridge's own listener, between a
 *   render and its effect. React state would miss it, and the page would show an
 *   answer that stopped mid-sentence -- which is exactly the failure the frame
 *   type was added to prevent. The store is a plain object the bridge writes into
 *   and the page subscribes to, through the same snapshot discipline the display
 *   preferences already use.
 *
 * Why the conversation check lives here
 *   The frame's body names its conversation, and a shell can be showing a
 *   different one. That decision belongs to one place: a page that re-derived it
 *   per frame, and a second page that did it differently, would put one
 *   conversation's answer on another's page.
 */

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";
import {
  applyUpdate,
  blocksOf,
  INITIAL_LIVE_STATE,
  isStreaming,
  type LiveState,
} from "@haruyuki/ui";

/** What a page reads. */
export interface LiveFeedSnapshot {
  /** The blocks of the conversation on screen, in first-seen order. */
  readonly blocks: readonly Block[];
  /** True while at least one message is still growing. */
  readonly streaming: boolean;
  /** Frames dropped for a message that had already closed. */
  readonly late: number;
  /** The conversation these blocks belong to, or `null` when none has arrived. */
  readonly conversationId: string | null;
}

/** The store the bridge writes into and the page reads. */
export interface LiveFeedStore {
  /** The current snapshot; stable between changes. */
  getSnapshot(): LiveFeedSnapshot;
  /** Observe changes; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Apply one frame body. A body for another conversation is dropped. */
  apply(body: ContentUpdateBody): void;
  /** Forget everything: a different conversation, or a reconnect. */
  reset(): void;
  /** Frames dropped for another conversation, for a diagnostic. */
  readonly droppedForOtherConversation: () => number;
}

/** The empty snapshot; a module constant so an idle shell never re-renders. */
const EMPTY: LiveFeedSnapshot = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
  conversationId: null,
});

/**
 * Build the live store.
 *
 * @param currentConversation reads the conversation on screen, at frame time
 * @param diag writes one diagnostic line into the shell's own log; absent is silent
 * @returns the store the shell wires between the bridge and the page
 */
export function createLiveFeedStore(
  currentConversation: () => string | null,
  diag?: (code: string, detail?: Record<string, unknown>) => void,
): LiveFeedStore {
  const listeners = new Set<() => void>();

  let state: LiveState = INITIAL_LIVE_STATE;
  let owner: string | null = null;
  let dropped = 0;
  let snapshot: LiveFeedSnapshot = EMPTY;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /**
   * Publish a state as the new snapshot.
   *
   * @param next the state to publish
   */
  const publish = (next: LiveState): void => {
    state = next;

    const blocks = blocksOf(next);

    snapshot = Object.freeze({
      blocks,
      streaming: isStreaming(next),
      late: next.late,
      conversationId: owner,
    });
  };

  return {
    getSnapshot() {
      return snapshot;
    },

    subscribe(listener: () => void): () => void {
      listeners.add(listener);

      let subscribed = true;

      return () => {
        if (!subscribed) return;

        subscribed = false;
        listeners.delete(listener);
      };
    },

    apply(body: ContentUpdateBody): void {
      const onScreen = currentConversation();

      // A frame for a conversation this window is not showing belongs to the
      // other one. Applying it would put somebody else's answer on this page.
      if (onScreen !== null && body.conversationId !== onScreen) {
        dropped += 1;

        diag?.("content.dropped-conversation", {
          conversationId: body.conversationId,
          onScreen,
        });

        return;
      }

      // A switch is not an append. The first frame of a different conversation
      // replaces what was there, because keeping the old blocks would mix two
      // conversations into one reading order.
      if (owner !== body.conversationId) {
        owner = body.conversationId;
        state = INITIAL_LIVE_STATE;
      }

      const next = applyUpdate(state, body);

      // The one place that can say whether an update reached the page. A refused
      // one is not an error -- the guard exists -- but it must be visible, or a
      // correction that never arrives looks exactly like one that was applied and
      // ignored.
      if (next === state || next.late !== state.late) {
        diag?.("content.refused", {
          messageId: body.messageId,
          correction: body.correction === true,
          late: next.late,
        });
      }

      publish(next);
      notify();
    },

    reset(): void {
      owner = null;
      state = INITIAL_LIVE_STATE;
      snapshot = EMPTY;
      notify();
    },

    droppedForOtherConversation: () => dropped,
  };
}
