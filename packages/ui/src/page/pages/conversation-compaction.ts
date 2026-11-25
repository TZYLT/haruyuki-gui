/**
 * The compaction surface one conversation page owns.
 *
 * Why the store lives here rather than in a module
 *   A compaction is about one conversation and one reader looking at it. Two
 *   pages on the same conversation are two views of the same pending preview, but
 *   a page is also the unit that closes: a module-level store would keep a
 *   preview alive for a tab nobody has open, and would hand a second page the
 *   first page's `prepare` handle. The store is therefore created per mount and
 *   released with it, which is also why the panel can be a plain child of the
 *   footer stack.
 *
 * Why the transport's three steps are handed over as they are
 *   `CompactionStoreCommands` is the store's contract and `CompactionTransport`
 *   is the page's; they are written to be the same shape on purpose. A page that
 *   renamed the three would be a translation layer with nothing to translate, and
 *   a second place for the two to drift.
 *
 * Why the busy flag is derived here and not in the store
 *   The composer cares about one question -- may this reader type -- and the store
 *   answers a different one -- what phase is the preview in. Deriving the first
 *   from the second in one place keeps the panel and the composer from disagreeing
 *   about which phases count as "in flight".
 */

import { useCallback, useMemo, useSyncExternalStore } from "react";

import {
  createCompactionStore,
  type CompactionStore,
  type CompactionStoreCommands,
} from "../compaction/index.js";
import type { CompactionTransport } from "../conversation-transport.js";

/** What the page binds to one conversation. */
export interface ConversationCompaction {
  /** The phase the panel draws. */
  readonly phase: ReturnType<CompactionStore["getSnapshot"]>;
  /** Whether a step is in flight, for the composer's own read-only state. */
  readonly busy: boolean;
  /** Ask for a preview. */
  readonly prepare: () => void;
  /** Land the preview at one row, or at the engine's suggestion. */
  readonly commit: (blockIndex?: number) => void;
  /** Drop the pending preview. */
  readonly cancel: () => void;
  /** Close a finished panel: no command, because the handle is already spent. */
  readonly dismiss: () => void;
}

/**
 * Build the compaction surface for one conversation.
 *
 * @param transport the page's transport; `compact` may be absent
 * @param conversationId the conversation the page draws, or `null` before binding
 * @returns the phase, the busy flag and the four verbs a panel calls
 */
export function useConversationCompaction(
  transport: CompactionTransport | undefined,
  conversationId: string | null,
): ConversationCompaction {
  // The store asks for an owner id on a prepare; the page does not have one. The
  // transport is the side that knows the window's pair, so the id is passed
  // through an empty marker and resolved there -- a page that guessed one would
  // be addressing a conversation belonging to somebody else.
  const store = useMemo<CompactionStore>(() => {
    // A window with no compaction transport still gets a store: every step
    // answers a failure phase, so the panel draws a refusal instead of the page
    // having to branch on whether the host can compact at all.
    const commands: CompactionStoreCommands =
      transport === undefined
        ? {
            prepare: () => Promise.resolve(refused()),
            commit: () => Promise.resolve(refused()),
            cancel: () => Promise.resolve(refused()),
          }
        : {
            prepare: (target) =>
              transport.prepare({
                conversationId: target.conversationId,
                agentId: target.agentId,
              }),
            commit: (target) =>
              transport.commit({
                conversationId: target.conversationId,
                prepareId: target.prepareId,
                ...(target.blockIndex === undefined ? {} : { blockIndex: target.blockIndex }),
              }),
            cancel: (target) =>
              transport.cancel({
                conversationId: target.conversationId,
                prepareId: target.prepareId,
              }),
          };

    return createCompactionStore({ commands });
  }, [transport]);

  const phase = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);

  const prepare = useCallback((): void => {
    // Without a bound conversation there is nothing to compact. The owner is
    // resolved by the transport, which is the side that holds the window's pair:
    // the empty string here means "the host knows", not "no owner".
    if (conversationId === null) return;

    void store.prepare(conversationId, "");
  }, [conversationId, store]);

  const commit = useCallback(
    (blockIndex?: number): void => {
      void store.commit(blockIndex);
    },
    [store],
  );

  const cancel = useCallback((): void => {
    void store.cancel();
  }, [store]);

  const dismiss = useCallback((): void => {
    store.reset();
  }, [store]);

  return {
    phase,
    busy: isBusy(phase.kind),
    prepare,
    commit,
    cancel,
    dismiss,
  };
}

/**
 * Whether a phase is a step in flight.
 *
 * The two phases that mean "the engine is working" and nothing else: a preview is
 * waiting for the reader, and a receipt or a failure is waiting for them to
 * close it. Only these two make the composer read-only.
 *
 * @param kind the phase's discriminant
 * @returns whether the reader must wait
 */
function isBusy(kind: ReturnType<CompactionStore["getSnapshot"]>["kind"]): boolean {
  return kind === "preparing" || kind === "committing";
}

/** The phase a window without a compaction transport answers. */
function refused(): ReturnType<CompactionStore["getSnapshot"]> {
  return {
    kind: "failed",
    failure: {
      kind: "unknown",
      commandCode: null,
      engineText: "this window has no engine to compact with yet",
    },
  };
}
