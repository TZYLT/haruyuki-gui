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
  /**
   * Put the reader's own message on screen.
   *
   * The engine streams the answer and nothing else: its deltas carry
   * `assistant_message` only, and no frame ever repeats what the reader sent. A
   * page that waited for one would show a conversation of answers to questions
   * nobody can see, and only a restart -- which reads history instead -- would
   * bring the questions back. So the send is drawn here, at the moment it was
   * accepted, and the history read agrees with it later.
   *
   * @param conversationId the conversation the message belongs to
   * @param messageId the id to file it under; the engine never names it twice
   * @param text what the reader sent
   */
  appendUserMessage(conversationId: string, messageId: string, text: string): void;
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
 * @returns the store the shell wires between the bridge and the page
 */
export function createLiveFeedStore(currentConversation: () => string | null): LiveFeedStore {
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

        return;
      }

      // A switch is not an append. The first frame of a different conversation
      // replaces what was there, because keeping the old blocks would mix two
      // conversations into one reading order.
      if (owner !== body.conversationId) {
        owner = body.conversationId;
        state = INITIAL_LIVE_STATE;
      }

      publish(applyUpdate(state, body));
      notify();
    },

    appendUserMessage(conversationId: string, messageId: string, text: string): void {
      const onScreen = currentConversation();

      if (onScreen !== null && conversationId !== onScreen) return;

      // Same rule as a frame: the first block of a different conversation
      // replaces what was there rather than mixing two readings together.
      if (owner !== conversationId) {
        owner = conversationId;
        state = INITIAL_LIVE_STATE;
      }

      const block: Block = {
        id: `${messageId}:text:0`,
        messageId,
        runId: null,
        role: "user",
        type: "text",
        text,
        flavor: "markdown",
        // Complete on arrival: the reader already sent it, and nothing will
        // stream into it.
        status: "complete",
      };

      publish(
        applyUpdate(state, {
          conversationId,
          messageId,
          upserts: [block],
          removes: [],
          complete: true,
        }),
      );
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
