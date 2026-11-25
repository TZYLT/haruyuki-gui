/**
 * The panel's live conversation, as the page reads it.
 *
 * Why a store outside React
 *   A frame arrives on the bridge's own listener, between a render and its
 *   effect. React state would miss it and the page would show an answer that
 *   stopped mid-sentence -- the failure the frame type exists to prevent.
 *
 * Why one model per conversation
 *   A window can show more than one conversation at once, and the engine streams
 *   all of them. Every frame already carries the conversation its change named,
 *   so this store files it there and never asks which conversation the panel is
 *   looking at: that question has no single answer once two panes are open. The
 *   old store kept one model and replaced it whenever a frame named a different
 *   conversation, so another pane's frame either overwrote this one or had to be
 *   dropped, and switching away and back threw away whatever had arrived
 *   meanwhile. A bucket per conversation makes both cases ordinary: every frame
 *   is stored where it says it belongs, and a switch reads another bucket
 *   instead of clearing the only one.
 *
 *   Nothing here is dropped for being "another conversation's". The one thing
 *   still refused is an update that would add prose to a message that already
 *   reported its close -- the model's own guard, unchanged, now counted per
 *   conversation.
 *
 * Why it is not the desktop's store
 *   Both shells reduce with the same shared reducer and now file by the same
 *   conversation id, but the process around the store differs: the desktop reads
 *   the conversation from a runtime identity it owns, while a panel reads it
 *   from the feed store it already has, filled by the host's own
 *   `conversation.identity` message. The two shells may not import each other, so
 *   the shape is stated here too.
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

/** What a panel page reads for one conversation. */
export interface PanelLiveSnapshot {
  /** The blocks of that conversation, in first-seen order. */
  readonly blocks: readonly Block[];
  /** True while at least one message of that conversation is still growing. */
  readonly streaming: boolean;
  /** Frames of that conversation refused for a message that had already closed. */
  readonly late: number;
}

/** The store the bridge writes into and the page reads. */
export interface PanelLiveFeedStore {
  /**
   * One conversation's snapshot.
   *
   * Omitted, it answers for the conversation the panel currently shows -- the
   * read the single-pane boundary makes while its page has no instance key of
   * its own. A page that knows which conversation it is drawing passes that id
   * and never sees another one's blocks.
   *
   * Stable between changes: one conversation keeps answering with the same
   * object until one of its own frames is applied, so a subscriber to one bucket
   * is not asked to re-render for another's traffic.
   *
   * The no-argument form is transitional: the last reader of it is the
   * single-pane boundary in `main.tsx`, and it should be deleted together with
   * that boundary's conversation-less wiring once every page names its own
   * conversation.
   *
   * @param conversationId the conversation to read; omitted means the panel's
   * @returns that conversation's snapshot, empty before its first frame
   */
  getSnapshot(conversationId?: string | null): PanelLiveSnapshot;
  /** Observe changes in any bucket; returns an idempotent unsubscribe. */
  subscribe(listener: () => void): () => void;
  /** Decode and apply one frame payload to the conversation it names. */
  receive(payload: string): void;
  /**
   * Move a call the reader just answered out of the approval gate.
   *
   * The engine sends nothing between an answer and a result, so this store has to
   * be told by the only side that knows: the one that sent the answer. The rule for
   * which block and to what lives in the shared package, so the panel and the
   * window cannot disagree about it. It applies to the conversation the panel
   * shows, because that is the one whose approval the reader could have answered.
   *
   * @param answer the call, and whether the answer permits it
   */
  applyApprovalAnswer(answer: AnsweredApproval): void;
  /**
   * Forget one conversation's blocks, or every bucket when given no id.
   *
   * A pane that closes forgets its own conversation; the other pane's blocks
   * stay where they are.
   *
   * The no-argument form is the transitional counterpart of the no-argument
   * read: it is what the single-pane boundary calls, and it goes away with it.
   *
   * @param conversationId the conversation to forget; omitted means all of them
   */
  reset(conversationId?: string | null): void;
}

/** The empty snapshot; a module constant so an idle conversation never re-renders. */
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
 * @param currentConversation reads the conversation the panel shows, for the
 *   reads that name none; never consulted to decide where a frame goes
 * @returns the store
 */
export function createPanelLiveFeed(currentConversation: () => string | null): PanelLiveFeedStore {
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
  const snapshots = new Map<string, PanelLiveSnapshot>();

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
  const snapshotOf = (conversationId: string | null): PanelLiveSnapshot =>
    conversationId === null ? EMPTY : (snapshots.get(conversationId) ?? EMPTY);

  return {
    getSnapshot(conversationId?: string | null): PanelLiveSnapshot {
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

    receive(payload: string): void {
      const body = readContentUpdate(payload);

      if (body === null) return;

      // Filed by the id the frame carries, never by the one on screen: the
      // frame's own answer to "whose change is this" is the only one that stays
      // right while two panes are open.
      const conversationId = body.conversationId;
      const state = states.get(conversationId) ?? INITIAL_LIVE_STATE;
      const next = applyUpdate(state, body);

      // A refusal that changed nothing leaves the model untouched; publishing it
      // again would only make every reader of that conversation re-render.
      if (next === state) return;

      publish(conversationId, next);
      notify();
    },

    applyApprovalAnswer(answer: AnsweredApproval): void {
      const onScreen = currentConversation();

      // No conversation on screen means no blocks, and there is nothing a wait
      // could be drawn on.
      if (onScreen === null) return;

      const state = states.get(onScreen) ?? INITIAL_LIVE_STATE;
      const body = answeredApprovalUpdate(blocksOf(state), answer, onScreen);

      // Nothing was waiting for this call: a call this page never drew, or one
      // already past the gate. A claim that does not own a block must not rewrite
      // one.
      if (body === null) return;

      // `reopen`, because this correction is aimed at a message that already
      // closed: the engine asks for approval as a finished message, so the guard
      // that keeps late text off a finished answer would drop the correction and
      // leave the card saying it is waiting.
      publish(onScreen, applyUpdate(state, body, { reopen: true }));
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
