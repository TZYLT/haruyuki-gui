/**
 * The per-tab badge.
 *
 * Deliberately outside React: a page may publish a count many times a second (a
 * streaming terminal, an approval queue), and routing that through the frame's
 * state would re-render every tab in the group. A tab subscribes to its own id;
 * the frame never re-renders for a badge.
 *
 * One number, not a record of concerns. A host draws exactly one indicator, so
 * handing it streaming, approvals and unread separately published data it could
 * not render faithfully; the page folds its own state into one count and this
 * store holds the result. `null` is the only clear signal -- zero is a count the
 * page chose to publish, not an absence.
 */

/** What the frame and its tabs share. */
export interface BadgeStore {
  get(tabId: string): number | null;
  set(tabId: string, count: number | null): void;
  subscribe(tabId: string, listener: () => void): () => void;
}

/** Create a badge store with no tabs. */
export function createBadgeStore(): BadgeStore {
  const counts = new Map<string, number>();
  const listeners = new Map<string, Set<() => void>>();

  const emit = (tabId: string): void => {
    for (const listener of listeners.get(tabId) ?? []) listener();
  };

  return {
    get(tabId) {
      return counts.get(tabId) ?? null;
    },
    set(tabId, count) {
      const current = counts.get(tabId) ?? null;

      if (current === count) return;

      if (count === null) counts.delete(tabId);
      else counts.set(tabId, count);

      emit(tabId);
    },
    subscribe(tabId, listener) {
      const set = listeners.get(tabId) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(tabId, set);

      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(tabId);
      };
    },
  };
}

/**
 * Render one count as tab text.
 *
 * A count above the tab's room becomes `99+` rather than a clipped number: the
 * tab has to stay readable, and a user who needs the exact figure gets it from
 * the page the tab belongs to.
 *
 * @param count the published badge count, or null for no badge
 * @returns the visible text, or null when the tab should draw nothing
 */
export function badgeText(count: number | null): string | null {
  if (count === null) return null;

  return count > 99 ? "99+" : String(count);
}
