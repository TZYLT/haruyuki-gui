/**
 * Which conversation the live page is showing.
 *
 * Why this is a cell rather than a value
 *   The main process learns the conversation from two directions that can arrive
 *   in either order: a renderer request to send into a conversation, and the
 *   engine's own reply naming the runtime it bound. The page has to be told the
 *   conversation before either of them can be trusted, and a value captured once
 *   would make the second arrival a lie.
 *
 * Why the last write wins
 *   The page shows one conversation at a time. Two writes are not two requests
 *   to keep: the newer one is the conversation the reader asked for last, and the
 *   older one is history nobody is looking at. Keeping a set would mean deciding
 *   which of them is "current" at every read, which is the same decision this
 *   cell makes once.
 *
 * Why nothing here is async or throws
 *   It is read on the frame path, where a throw costs the whole change stream.
 */

/** The single mutable cell both directions write. */
export interface CurrentConversation {
  /** The conversation the page is showing, or `null` before anything named one. */
  get(): string | null;
  /** Record the conversation the reader asked for, or a runtime reported. */
  set(conversationId: string): void;
  /** Forget it, for a disconnect: the next page has no conversation of its own. */
  clear(): void;
  /** Observe changes, so the live path can reset when the conversation moves. */
  subscribe(listener: (conversationId: string | null) => void): () => void;
}

/**
 * Build the cell.
 *
 * @returns the handle every writer and reader shares
 */
export function createCurrentConversation(): CurrentConversation {
  let current: string | null = null;
  const listeners = new Set<(conversationId: string | null) => void>();

  function publish(next: string | null): void {
    if (next === current) return;

    current = next;

    for (const listener of listeners) listener(current);
  }

  return {
    get() {
      return current;
    },
    set(conversationId) {
      // An empty id is not a conversation: treating it as one would address a
      // frame to a conversation no page can draw.
      if (conversationId === "") return;

      publish(conversationId);
    },
    clear() {
      publish(null);
    },
    subscribe(listener) {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
  };
}
