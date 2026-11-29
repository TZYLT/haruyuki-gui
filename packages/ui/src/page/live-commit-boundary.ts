/**
 * The live ids a commit's own read replaced, per conversation.
 *
 * Why this is not page state
 *   Two pages can draw one conversation at once -- a second pane, a restored tab
 *   -- and only the page that asked for the compaction ever sees its phase. The
 *   other page reads the same history and the same live store, so the verdict is
 *   a fact about the conversation, not about the page that computed it: it has to
 *   be visible to every page drawing that conversation, and it has to disappear
 *   when the last of them goes away.
 *
 * Why an entry has a lifetime rather than growing forever
 *   A conversation keeps its entry only while a page draws it: each mount counts
 *   itself in, the last one out deletes the entry, and the set is also pruned to
 *   the ids the live store still holds. A closed conversation therefore keeps
 *   nothing, and a page mounted later never inherits a verdict it did not earn.
 *
 * Why pages subscribe instead of reading once
 *   The page that commits publishes after its read lands, which can be after the
 *   other page's last render. Subscription is what lets that page redraw without
 *   either of them guessing from the history.
 */

/** The empty set, so an idle page allocates no per-render container. */
export const NO_BLOCK_IDS: ReadonlySet<string> = new Set();

/** What one conversation remembers, and how many pages are drawing it. */
interface RetiredEntry {
  ids: ReadonlySet<string>;
  pages: number;
}

const RETIRED = new Map<string, RetiredEntry>();
const RETIRED_WATCHERS = new Set<() => void>();

/**
 * @param conversationId the conversation to read
 * @returns the live ids its pages have retired, or none
 */
export function retiredFor(conversationId: string | null): ReadonlySet<string> {
  if (conversationId === null) return NO_BLOCK_IDS;

  return RETIRED.get(conversationId)?.ids ?? NO_BLOCK_IDS;
}

/**
 * Subscribe to any conversation's verdict moving.
 *
 * @param listener called after a set grows, shrinks or appears
 * @returns the unsubscribe
 */
export function subscribeRetired(listener: () => void): () => void {
  RETIRED_WATCHERS.add(listener);

  return () => {
    RETIRED_WATCHERS.delete(listener);
  };
}

/** Tell every page drawing a conversation that its verdict moved. */
function notifyRetired(): void {
  for (const listener of RETIRED_WATCHERS) listener();
}

/**
 * Count one page in as a reader of the conversation.
 *
 * @param conversationId the conversation, or `null` for a page that has none
 * @returns the release to run when that page stops drawing it
 */
export function holdRetired(conversationId: string | null): () => void {
  if (conversationId === null) return () => undefined;

  const entry = RETIRED.get(conversationId) ?? { ids: NO_BLOCK_IDS, pages: 0 };

  entry.pages += 1;
  RETIRED.set(conversationId, entry);

  return () => {
    const leaving = RETIRED.get(conversationId);

    if (leaving === undefined) return;

    leaving.pages -= 1;

    if (leaving.pages <= 0) RETIRED.delete(conversationId);
  };
}

/**
 * Remember live ids a commit's read replaced, for every page on that conversation.
 *
 * @param conversationId the conversation, or `null` for a page that has none
 * @param ids the retired blocks
 */
export function publishRetired(conversationId: string | null, ids: ReadonlySet<string>): void {
  if (conversationId === null || ids.size === 0) return;

  const entry = RETIRED.get(conversationId) ?? { ids: NO_BLOCK_IDS, pages: 0 };

  entry.ids = new Set([...entry.ids, ...ids]);
  RETIRED.set(conversationId, entry);
  notifyRetired();
}

/**
 * Forget the ids the live store no longer holds.
 *
 * An id the store dropped can never draw anything again, and remembering it
 * would grow the set for the life of the conversation.
 *
 * @param conversationId the conversation to prune
 * @param present the ids the live store still holds
 */
export function pruneRetired(conversationId: string | null, present: ReadonlySet<string>): void {
  if (conversationId === null) return;

  const entry = RETIRED.get(conversationId);

  if (entry === undefined || entry.ids.size === 0) return;

  const kept = new Set([...entry.ids].filter((id) => present.has(id)));

  if (kept.size === entry.ids.size) return;

  entry.ids = kept;
  notifyRetired();
}

/**
 * Both verdicts as one set.
 *
 * @param mine the ids this page retired
 * @param shared the ids another page on the conversation retired
 * @returns one set, or `mine` when the other is empty
 */
export function unionOf(
  mine: ReadonlySet<string>,
  shared: ReadonlySet<string>,
): ReadonlySet<string> {
  if (shared.size === 0) return mine;
  if (mine.size === 0) return shared;

  return new Set([...mine, ...shared]);
}
