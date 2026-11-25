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
 * Why one model per conversation
 *   A window can show more than one conversation at once, and the engine streams
 *   all of them. The main process already addresses every frame by the conversation
 *   its change named, so this store files it there and never asks which conversation
 *   the window is looking at: that question has no single answer once two panes are
 *   open. The old store kept one model and replaced it whenever a frame named a
 *   different conversation, so another pane's frame either overwrote this one or
 *   had to be dropped, and switching away and back threw away whatever had arrived
 *   meanwhile. A bucket per conversation makes both cases ordinary: every frame is
 *   stored where it says it belongs, and a switch reads another bucket instead of
 *   clearing the only one.
 *
 *   Nothing here is dropped for being "another conversation's". The one thing still
 *   refused is an update that would add prose to a message that already reported
 *   its close -- the model's own guard, unchanged, now counted per conversation.
 */

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";
import {
  applyUpdate,
  blocksOf,
  INITIAL_LIVE_STATE,
  isStreaming,
  type LiveState,
} from "@haruyuki/ui";

/** What a page reads for one conversation. */
export interface LiveFeedSnapshot {
  /** The blocks of that conversation, in first-seen order. */
  readonly blocks: readonly Block[];
  /** True while at least one message of that conversation is still growing. */
  readonly streaming: boolean;
  /** Frames of that conversation refused for a message that had already closed. */
  readonly late: number;
}

/** The store the bridge writes into and the page reads. */
export interface LiveFeedStore {
  /**
   * One conversation's snapshot.
   *
   * Omitted, it answers for the conversation the window shows -- the read the live
   * boundary makes while its page has no instance key of its own. A page that knows
   * which conversation it is drawing passes that id and never sees another one's
   * blocks.
   *
   * Stable between changes: one conversation keeps answering with the same object
   * until one of its own frames is applied, so a subscriber to one bucket is not
   * asked to re-render for another's traffic.
   *
   * @param conversationId the conversation to read; omitted means the window's
   * @returns that conversation's snapshot, empty before its first frame
   */
  getSnapshot(conversationId?: string | null): LiveFeedSnapshot;
  /** Observe changes in any bucket; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Apply one frame body to the conversation it names. A frame is never dropped. */
  apply(body: ContentUpdateBody): void;
  /**
   * Forget one conversation's blocks, or every bucket when given no id.
   *
   * A pane that closes forgets its own conversation; the other pane's blocks stay
   * where they are.
   *
   * @param conversationId the conversation to forget; omitted means all of them
   */
  reset(conversationId?: string | null): void;
}

/** The empty snapshot; a module constant so an idle conversation never re-renders. */
const EMPTY: LiveFeedSnapshot = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
});

/**
 * Build the live store.
 *
 * @param currentConversation reads the conversation on screen, for the reads that
 *   name none; never consulted to decide where a frame goes
 * @param diag writes one diagnostic line into the shell's own log; absent is silent
 * @returns the store the shell wires between the bridge and the page
 */
export function createLiveFeedStore(
  currentConversation: () => string | null,
  diag?: (code: string, detail?: Record<string, unknown>) => void,
): LiveFeedStore {
  const listeners = new Set<() => void>();

  /** One model per conversation, keyed by the id the frame itself carries. */
  const states = new Map<string, LiveState>();

  /**
   * The published snapshot per conversation.
   *
   * Cached because `useSyncExternalStore` compares by identity: a fresh object on
   * every read would re-render every subscriber for every frame of any
   * conversation.
   */
  const snapshots = new Map<string, LiveFeedSnapshot>();

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };

  /**
   * Store one conversation's model and publish its snapshot.
   *
   * @param conversationId the conversation the frame named
   * @param next the model after this frame
   */
  const publish = (conversationId: string, next: LiveState): void => {
    states.set(conversationId, next);

    snapshots.set(
      conversationId,
      Object.freeze({
        blocks: blocksOf(next),
        streaming: isStreaming(next),
        late: next.late,
      }),
    );
  };

  /**
   * The snapshot of one conversation.
   *
   * @param conversationId the conversation to read, or `null` for none
   * @returns its snapshot; the empty constant until its first frame
   */
  const snapshotOf = (conversationId: string | null): LiveFeedSnapshot =>
    conversationId === null ? EMPTY : (snapshots.get(conversationId) ?? EMPTY);

  return {
    getSnapshot(conversationId) {
      return snapshotOf(conversationId === undefined ? currentConversation() : conversationId);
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
      const conversationId = body.conversationId;
      const state = states.get(conversationId) ?? INITIAL_LIVE_STATE;
      const next = applyUpdate(state, body);

      // The one place that can say whether an update reached the page. A refused
      // one is not an error -- the guard exists -- but it must be visible, or a
      // correction that never arrives looks exactly like one that was applied and
      // ignored. The conversation is named because one log now holds several.
      if (next === state || next.late !== state.late) {
        diag?.("content.refused", {
          conversationId,
          messageId: body.messageId,
          correction: body.correction === true,
          late: next.late,
        });
      }

      // A refusal that changed nothing leaves the model untouched; publishing it
      // again would only make every reader of that conversation re-render.
      if (next === state) return;

      publish(conversationId, next);
      notify();
    },

    reset(conversationId?: string | null): void {
      if (conversationId === undefined) {
        states.clear();
        snapshots.clear();
        notify();

        return;
      }

      if (conversationId === null) return;

      states.delete(conversationId);
      snapshots.delete(conversationId);
      notify();
    },
  };
}
