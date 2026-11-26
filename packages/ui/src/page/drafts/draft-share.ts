/**
 * The draft share: what has been typed into each conversation's box.
 *
 * Why this is a store keyed by conversation rather than component state
 *   Two panels can show the same conversation, and both draw the same box. If
 *   the text lived in one component, the other panel would show an empty box
 *   while the first one had a paragraph in it, and the two would disagree about
 *   what sending would send. One value per conversation, read by every panel
 *   that shows it, is the only arrangement in which "the draft" means one thing.
 *
 * Why three states and not one default
 *   A draft is one of: not read yet, known to be absent, or known text (which
 *   may be the empty string). The three answer different questions and lead to
 *   different behaviour:
 *
 *   - `undefined` -- nothing has been read or typed for this conversation. A
 *     page must not draw this as "the reader has cleared the box": there may be
 *     a stored draft still on its way, and drawing the box as empty is the mark
 *     of a box that is about to be filled from under the reader.
 *   - `null` -- the stored draft was read and there is none. That is a fact
 *     about the conversation, so the box starts empty and stays empty.
 *   - `""` -- there is a draft and it is empty. This is what a reader leaves
 *     behind after sending or deleting their text, and it is just as much a
 *     fact as a paragraph is.
 *
 *   Collapsing the first two into `null`, or the last two into `""`, is the
 *   mistake this module exists to prevent: once collapsed, no reader of the
 *   store can tell a failed read from a sent message, and the wrong one of those
 *   holds the sentence a reader thought they had sent.
 *
 * Why `hydrate` only writes into an unknown slot
 *   The stored draft is read asynchronously. A reader can type during that read,
 *   and their text wins: it is the only copy, and the stored draft is a
 *   starting point for a box nobody has touched yet. Hydration therefore never
 *   replaces a known state, including a known empty one.
 *
 * Why this module owns no disk and no host
 *   It is the renderer's single in-memory copy. Persisting it stays with the
 *   page's transport, which knows the conversation's identity and the write
 *   cadence; a store that also wrote would be a second writer for one fact.
 *
 * Why the table is bounded instead of kept for the window's lifetime
 *   One window shows many conversations over a session, and every one of them
 *   leaves the text that was in its box here. Nothing tells this store that a
 *   conversation was removed -- only the page knows a conversation id, and
 *   closing a panel is not removing a conversation -- so retention has to be a
 *   rule of its own rather than a signal: the table is kept in write order and
 *   the oldest entries are dropped once it holds more than
 *   {@link MAX_IDLE_DRAFTS}. Dropping is safe because the page persists every
 *   draft and re-reads it when the conversation is shown again.
 *
 *   Two things must not be dropped. A conversation some panel is watching is
 *   protected here by name, because its text exists in no other place until the
 *   debounced write lands. The known-empty marker a send leaves behind is not,
 *   and cannot be: it is indistinguishable from a box the reader emptied. It does
 *   not need to be. Eviction is not tied to a panel unmounting, so the marker only
 *   has to outlive the clear already on its way to disk.
 *
 * Why the methods are closures rather than class methods
 *   Callers pass them to `useSyncExternalStore` and to plain callbacks, and a
 *   method that needed its receiver would silently break the first time one was
 *   destructured. Identity is stable for the lifetime of a share, which is what
 *   a subscription needs.
 */

/**
 * What is known about one conversation's draft.
 *
 * The three states are documented on {@link DraftShare.get}; `undefined` is not
 * a missing return value, it is the "nothing read or typed yet" state.
 */
export type DraftValue = string | null | undefined;

/**
 * How many drafts with no panel watching them are kept in memory.
 *
 * The bound exists to stop a long session from holding every conversation it
 * ever showed; it is not a cache size to tune. It is comfortably larger than
 * the number of panels a window can show, so the limit only ever bites on
 * conversations nobody is looking at.
 */
export const MAX_IDLE_DRAFTS = 64;

/** The renderer's shared drafts, keyed by conversation id. */
export interface DraftShare {
  /**
   * Read one conversation's draft.
   *
   * Returns a primitive, so "the same value" and "the same reference" are the
   * same question for `useSyncExternalStore`: two reads with nothing in between
   * are equal by `Object.is` without the store having to cache a snapshot
   * object.
   *
   * @param conversationId the conversation whose box this is
   * @returns `undefined` for not read yet, `null` for a known absence, or the
   *   text (possibly empty) the reader has, or the stored draft
   */
  readonly get: (conversationId: string) => DraftValue;

  /**
   * Record what the reader has typed, or what the page is about to send.
   *
   * No notification when the value is unchanged. That is what makes a
   * controlled input's echo -- the same text arriving back from the render --
   * cheap instead of a render loop.
   *
   * This is the reader's handwriting, and only that. A page that has not read
   * the stored draft yet must not call this to seed an empty box: doing so marks
   * the conversation as known and makes the read that is still on its way lose
   * the box, which is how a stored draft disappears.
   *
   * @param conversationId the conversation whose box this is
   * @param text the whole text of the box, not a delta
   */
  readonly set: (conversationId: string, text: string) => void;

  /**
   * Watch one conversation's draft.
   *
   * Listeners for other conversations are never called, which is what keeps a
   * busy conversation from re-rendering every quiet one.
   *
   * @param conversationId the conversation to watch
   * @param listener called after a change to that conversation's draft
   * @returns an idempotent unsubscribe
   */
  readonly subscribe: (conversationId: string, listener: () => void) => () => void;

  /**
   * Install a stored draft, if and only if nothing is known for the conversation.
   *
   * `null` is a real argument, not a stand-in for "no change": it records that
   * the read completed and found no draft. That keeps a completed read of
   * "nothing stored" distinct from a read that never happened.
   *
   * @param conversationId the conversation the read was for
   * @param value the read result: text, or `null` for no stored draft
   * @returns whether the value was written; `false` means a known state won
   */
  readonly hydrate: (conversationId: string, value: string | null) => boolean;

  /**
   * Record that the box is now known to be empty.
   *
   * This is what a send does after the message left. It deliberately leaves a
   * known empty state rather than forgetting the conversation, so a stored draft
   * that is read a moment later cannot bring the just-sent sentence back.
   *
   * A page that is merely closing a panel has not emptied the reader's box and
   * must not call this; `dispose` is the way to let a whole page's drafts go.
   *
   * @param conversationId the conversation whose box was emptied
   */
  readonly clear: (conversationId: string) => void;

  /**
   * Forget every draft and every listener.
   *
   * The share belongs to one renderer page instance; when that instance goes,
   * nothing here should outlive it and keep a listener attached to a page that
   * cannot be re-rendered. Idempotent, and final: later calls are no-ops.
   */
  readonly dispose: () => void;
}

/**
 * Create one share.
 *
 * @returns a store that starts with nothing known and no listeners
 */
export function createDraftShare(): DraftShare {
  /** Known drafts. An absent key is "not read yet"; `null` is "none stored". */
  const drafts = new Map<string, string | null>();

  /** Listeners per conversation. Created on first subscribe, dropped with the last. */
  const listeners = new Map<string, Set<() => void>>();

  /** Whether the owner of this share has gone away. */
  let disposed = false;

  /**
   * Tell one conversation's listeners that its draft moved.
   *
   * The listener set is copied before it is walked: a listener that unsubscribes
   * another one (a panel closing while the page is being torn down) must not
   * change the set while it is being iterated.
   *
   * @param conversationId the conversation whose draft changed
   */
  function emit(conversationId: string): void {
    const set = listeners.get(conversationId);

    if (set === undefined) return;

    for (const listener of [...set]) listener();
  }

  /**
   * Drop the oldest drafts no panel is watching, once the table is too big.
   *
   * The map is in write order, so its front is the least recently written
   * conversation. A watched conversation is stepped over rather than moved: it is
   * the case eviction must never touch, and moving it would only hide that the
   * bound was reached.
   *
   * The conversation being written is never a candidate either, even though it is
   * at the end: a table whose every older entry is watched would otherwise walk all
   * the way through and drop the text it was just handed. That case leaves the
   * table one entry over the bound, which is the right trade -- a bound is a
   * memory rule, not a reason to lose a sentence.
   *
   * Deleting never loses text a reader can see: an entry is gone only when no
   * panel watches it, and the page persists the draft it was showing.
   *
   * @param keeping the conversation just written, which eviction must skip
   */
  function prune(keeping: string): void {
    if (drafts.size <= MAX_IDLE_DRAFTS) return;

    for (const conversationId of drafts.keys()) {
      if (drafts.size <= MAX_IDLE_DRAFTS) return;

      if (conversationId === keeping) continue;

      if (listeners.has(conversationId)) continue;

      drafts.delete(conversationId);
    }
  }

  /**
   * Write one value and notify, unless the value is already the known one.
   *
   * @param conversationId the conversation to write
   * @param value the value to store; never `undefined`, which is reserved for
   *   "nothing known"
   */
  function put(conversationId: string, value: string | null): void {
    if (disposed) return;

    // A known key is the only case where "the same value" is meaningful: an
    // absent key is `undefined`, which is not equal to any storable value, so
    // the first `set(conversationId, "")` still has to be news.
    if (drafts.has(conversationId) && drafts.get(conversationId) === value) return;

    // Re-insert rather than assign so the map stays in write order: `prune` reads
    // its front as "least recently written".
    drafts.delete(conversationId);
    drafts.set(conversationId, value);

    prune(conversationId);
    emit(conversationId);
  }

  return {
    get(conversationId: string): DraftValue {
      if (disposed) return undefined;

      return drafts.get(conversationId);
    },

    set(conversationId: string, text: string): void {
      put(conversationId, text);
    },

    subscribe(conversationId: string, listener: () => void): () => void {
      if (disposed) return () => undefined;

      let set = listeners.get(conversationId);

      if (set === undefined) {
        set = new Set<() => void>();
        listeners.set(conversationId, set);
      }

      set.add(listener);

      // Idempotent on purpose: a component may release in a cleanup that runs
      // twice in a development double-invoke, and the second release must not
      // take out a listener some other component installed.
      let released = false;

      return () => {
        if (released) return;

        released = true;

        const current = listeners.get(conversationId);

        if (current === undefined) return;

        current.delete(listener);

        // Keeping an empty set would keep a conversation alive for every box
        // that was ever drawn; the map is keyed by what is actually watched.
        if (current.size === 0) listeners.delete(conversationId);
      };
    },

    hydrate(conversationId: string, value: string | null): boolean {
      if (disposed) return false;

      // A known state -- including a known empty string, which is the reader's
      // own "I deleted everything" -- wins over a read that started earlier.
      if (drafts.has(conversationId)) return false;

      drafts.set(conversationId, value);
      prune(conversationId);
      emit(conversationId);

      return true;
    },

    clear(conversationId: string): void {
      put(conversationId, "");
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      drafts.clear();
      listeners.clear();
    },
  };
}
