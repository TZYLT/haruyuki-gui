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

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";

import {
  createCompactionStore,
  isUsableCompactionSelection,
  type CompactionBlockSelection,
  type CompactionStore,
  type CompactionStoreCommands,
} from "../compaction/index.js";
import type { CompactionTransport } from "../conversation-transport.js";

export function useNumberedCompaction(
  transport: CompactionTransport | undefined,
  compaction: ConversationCompaction,
  binding: string | null,
): ((number: number, complete: () => void) => Promise<string | null>) | undefined {
  const current = useRef({ transport, binding });
  const accepted = useRef<(() => void) | null>(null);
  const pending = useRef(false);
  useEffect(() => {
    current.current = { transport, binding };
    accepted.current = null;
    return () => {
      current.current = { transport: undefined, binding: null };
    };
  }, [binding, transport]);
  useEffect(() => {
    if (compaction.phase.kind === "receipt") accepted.current?.();
    if (["receipt", "failed", "idle"].includes(compaction.phase.kind)) accepted.current = null;
  }, [compaction.phase]);

  const select = transport?.selectBlock;
  const prepare = compaction.prepare;
  const busy =
    compaction.phase.kind !== "idle" &&
    compaction.phase.kind !== "failed" &&
    compaction.phase.kind !== "receipt";
  if (!select || binding === null) return undefined;

  return async (number, complete) => {
    if (pending.current || busy) return null;
    pending.current = true;
    try {
      const captured = current.current;
      const selected = await select(number);
      if (current.current !== captured) return null;
      if (!selected.ok) return selected.reason;
      accepted.current = complete;
      if (!prepare(selected.selection)) accepted.current = null;
      return null;
    } finally {
      pending.current = false;
    }
  };
}

/** What the page binds to one conversation. */
export interface ConversationCompaction {
  /** The phase the panel draws. */
  readonly phase: ReturnType<CompactionStore["getSnapshot"]>;
  /** Whether a step is in flight, for the composer's own read-only state. */
  readonly busy: boolean;
  /**
   * The 1-based preview row a selection located, or `null`.
   *
   * It is the row the request asked to preselect, read back from the store so the
   * panel can draw it as the default selection. It is found by the message the
   * chosen block keeps, never by the number the caller read: the answered preview
   * renumbers its table. It is not a commit either -- the reader still confirms,
   * and the confirm is what sends the row.
   */
  readonly preselectedBlockIndex: number | null;
  /**
   * Ask for a preview, and answer whether the request was performed.
   *
   * A page whose conversation has not bound yet has nothing to ask about, and a
   * caller waiting to answer a host's request must not read that no-op as the
   * request having been served.
   *
   * @param selection the cut point named before the answer, or omitted for the
   *   engine's own suggestion; the store locates it by the message it keeps and
   *   refuses the whole preview when it cannot
   * @returns whether the request was performed
   */
  readonly prepare: (selection?: CompactionBlockSelection) => boolean;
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
 * @param agentId the owner this instance's params name, or `null` when they say
 *   nothing and the shell's own pair must answer
 * @returns the phase, the busy flag and the four verbs a panel calls
 */
export function useConversationCompaction(
  transport: CompactionTransport | undefined,
  conversationId: string | null,
  agentId: string | null = null,
): ConversationCompaction {
  // The store asks for an owner id on a prepare, and a page usually does not have
  // one: the transport is the side that knows the window's pair, so an empty
  // string means "the host knows" and is resolved there. A page whose params name
  // a second pane's pair does have one, and passes it, because the shell's own
  // pair belongs to the window's conversation -- a prepare naming one pane's
  // conversation and the window's agent would ask the wrong question.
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

  // Read beside the phase rather than through a second subscription: the row is
  // set and cleared only as part of transitions that already notify, so one render
  // sees the preview and the row it was asked for together.
  const preselectedBlockIndex = store.getPreselectedBlockIndex();

  const prepare = useCallback(
    (selection?: CompactionBlockSelection): boolean => {
      // Without a bound conversation there is nothing to compact. The owner is
      // resolved by the transport, which is the side that holds the window's pair:
      // the empty string here means "the host knows", not "no owner". A pane whose
      // params named a pair passes its own owner instead, so one pane's compaction
      // never asks about the window's conversation.
      if (conversationId === null) return false;

      // A selection that names no usable identity cannot be located after the
      // answer either, so the ask is refused here instead of spending a preview
      // on it: the caller can keep the reader's input and explain.
      if (selection !== undefined && !isUsableCompactionSelection(selection)) return false;

      void store.prepare(conversationId, agentId ?? "", selection);

      return true;
    },
    [agentId, conversationId, store],
  );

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
    preselectedBlockIndex,
    prepare,
    commit,
    cancel,
    dismiss,
  };
}

/**
 * Run a host's request to open this conversation's compaction panel.
 *
 * Why the request travels in params
 *   The panel is this page's own store, so a page that cannot reach it -- the
 *   context page's entry -- asks through the one channel the page contract has.
 *   The desktop shell strips the key before a document is saved, so a restored
 *   tab never replays a request nobody made.
 *
 * Why it runs once, and only when it can
 *   A preview is an engine request, and a re-render, a tab switch or a frame
 *   arriving is not a second ask. The request is remembered for the life of the
 *   mount; the page does not clear it, because params are layout data the page
 *   never writes. What the memory records is a *performed* ask: a page mounted
 *   before its conversation binds would otherwise spend the request on nothing
 *   and never ask again when the id arrives.
 *
 * @param request the request the host put in the page's params, if any
 * @param prepare ask the engine for a preview; answers whether it was performed
 */
export function useCompactionRequest(request: "preview" | undefined, prepare: () => boolean): void {
  const answered = useRef(false);

  useEffect(() => {
    if (request !== "preview" || answered.current) return;

    answered.current = prepare();
  }, [prepare, request]);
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
