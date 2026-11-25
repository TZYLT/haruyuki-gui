/**
 * The panel's live conversation, as the page reads it.
 *
 * Why a store outside React
 *   A frame arrives on the bridge's own listener, between a render and its
 *   effect. React state would miss it and the page would show an answer that
 *   stopped mid-sentence -- the failure the frame type exists to prevent.
 *
 * Why it is not the desktop's store
 *   The desktop reads the conversation from a runtime identity it owns; a panel
 *   reads it from the feed store it already has, which is filled by the host's
 *   own `conversation.identity` message. Both reduce with the same exported
 *   reducer, so the rule that keeps two conversations apart is written once.
 */

import type { Block, ContentUpdateBody } from "@haruyuki/protocol";
import {
  answeredApprovalUpdate,
  applyUpdate,
  blocksOf,
  INITIAL_LIVE_STATE,
  isStreaming,
  type AnsweredApproval,
  type LiveState,
} from "@haruyuki/ui";

/** What a panel page reads. */
export interface PanelLiveSnapshot {
  readonly blocks: readonly Block[];
  readonly streaming: boolean;
  readonly late: number;
}

/** The store the bridge writes into and the page reads. */
export interface PanelLiveFeedStore {
  getSnapshot(): PanelLiveSnapshot;
  subscribe(listener: () => void): () => void;
  /** Decode and apply one frame payload; anything else is ignored. */
  receive(payload: string): void;
  /**
   * Move a call the reader just answered out of the approval gate.
   *
   * The engine sends nothing between an answer and a result, so this store has to
   * be told by the only side that knows: the one that sent the answer. The rule for
   * which block and to what lives in the shared package, so the panel and the
   * window cannot disagree about it.
   *
   * @param answer the call, and whether the answer permits it
   */
  applyApprovalAnswer(answer: AnsweredApproval): void;
  reset(): void;
  /** Frames whose conversation did not match the one on screen. */
  readonly droppedForOtherConversation: () => number;
}

/** The empty snapshot; a module constant so an idle panel never re-renders. */
const EMPTY: PanelLiveSnapshot = Object.freeze({
  blocks: Object.freeze([]) as readonly Block[],
  streaming: false,
  late: 0,
});

/**
 * Read one frame payload as a body this store can apply.
 *
 * The payload crossed a process boundary as JSON text, so it is narrowed here
 * rather than trusted: a frame from a newer core is a version skew to ignore,
 * not a reason to throw inside a bridge listener.
 *
 * @param payload the frame's JSON text
 * @returns the body, when the payload is one
 */
export function readContentUpdate(payload: string): ContentUpdateBody | null {
  let parsed: unknown;

  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null) return null;

  const body = (parsed as { body?: unknown }).body;

  if (typeof body !== "object" || body === null) return null;

  const record = body as Record<string, unknown>;

  if (typeof record["conversationId"] !== "string") return null;
  if (typeof record["messageId"] !== "string") return null;
  if (!Array.isArray(record["upserts"])) return null;
  if (!Array.isArray(record["removes"])) return null;
  if (typeof record["complete"] !== "boolean") return null;

  return record as unknown as ContentUpdateBody;
}

/**
 * Build the store a panel page subscribes to.
 *
 * @param currentConversation reads the conversation the panel shows, at frame time
 * @returns the store
 */
export function createPanelLiveFeed(currentConversation: () => string | null): PanelLiveFeedStore {
  const listeners = new Set<() => void>();

  let state: LiveState = INITIAL_LIVE_STATE;
  let owner: string | null = null;
  let dropped = 0;
  let snapshot: PanelLiveSnapshot = EMPTY;

  const notify = (): void => {
    for (const listener of [...listeners]) listener();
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

    receive(payload: string): void {
      const body = readContentUpdate(payload);

      if (body === null) return;

      const onScreen = currentConversation();

      // A body for a conversation this panel is not showing belongs to another
      // one. Applying it would put somebody else's answer on this page.
      if (onScreen !== null && body.conversationId !== onScreen) {
        dropped += 1;

        return;
      }

      // A switch is not an append: the first body of a different conversation
      // replaces what was there, because keeping it would mix two conversations
      // into one reading order.
      if (owner !== body.conversationId) {
        owner = body.conversationId;
        state = INITIAL_LIVE_STATE;
      }

      state = applyUpdate(state, body);

      snapshot = Object.freeze({
        blocks: blocksOf(state),
        streaming: isStreaming(state),
        late: state.late,
      });

      notify();
    },

    applyApprovalAnswer(answer: AnsweredApproval): void {
      const onScreen = currentConversation();

      // No conversation on screen means no blocks, and there is nothing a wait
      // could be drawn on.
      if (onScreen === null) return;

      const body = answeredApprovalUpdate(blocksOf(state), answer, onScreen);

      // Nothing was waiting for this call: a call this page never drew, or one
      // already past the gate. A claim that does not own a block must not rewrite
      // one.
      if (body === null) return;

      // `reopen`, because this correction is aimed at a message that already
      // closed: the engine asks for approval as a finished message, so the guard
      // that keeps late text off a finished answer would drop the correction and
      // leave the card saying it is waiting.
      state = applyUpdate(state, body, { reopen: true });

      snapshot = Object.freeze({
        blocks: blocksOf(state),
        streaming: isStreaming(state),
        late: state.late,
      });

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
