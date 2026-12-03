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
 *
 * Why the key is the agent and the conversation
 *   The engine gives every agent its own implicit conversation called `default`,
 *   so a conversation id alone does not name a conversation. Keyed by the id
 *   alone, the page that ran a commit in one agent's `default` would retire a
 *   block in another agent's `default` -- one unrelated conversation hiding
 *   another's turn. The pair is the smallest thing that is unique, and two panes
 *   of one pair still share it. A page whose host cannot name the owner keeps the
 *   conversation key the shells already used; scoping is therefore on once a host
 *   names the agent, and identical to the old behaviour until then.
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
 * Who one retired verdict belongs to.
 *
 * `agentId` has three states on purpose: a string names the owner, `null` is a
 * page saying it does not know the owner yet, and `undefined` is a caller that
 * has not been taught to pass one. The last two answer the same question -- "no
 * owner to key by" -- and share the conversation key.
 */
export interface RetiredScope {
  /** The agent that owns the conversation, when this page can name it. */
  readonly agentId?: string | null;
  /** The conversation, or `null` before one exists. */
  readonly conversationId: string | null;
}

/**
 * The store key one conversation's verdict lives under.
 *
 * A page that cannot name the owner uses the conversation key it always did, so
 * a shell that never passes an agent sees the old behaviour rather than a store
 * nobody can find. A named pair is a JSON array: stable, unambiguous, and not
 * shaped like an engine conversation id, so the two spellings cannot collide.
 *
 * @param scope the conversation and, when it is known, the agent that owns it
 * @returns the pair's key, or the conversation key while the owner is unknown
 */
export function retiredScopeKey(scope: RetiredScope): string | null {
  if (scope.conversationId === null) return null;

  // An unnamed owner is not a scope of its own: the key is the one the shells
  // already use, so a page that cannot name the owner still finds its verdict.
  if (scope.agentId === null || scope.agentId === undefined) return scope.conversationId;

  return JSON.stringify([scope.agentId, scope.conversationId]);
}

/**
 * @param scope the conversation and, when it is known, the agent that owns it
 * @returns the live ids its pages have retired, or none
 */
export function retiredFor(scope: RetiredScope): ReadonlySet<string> {
  const key = retiredScopeKey(scope);

  if (key === null) return NO_BLOCK_IDS;

  return RETIRED.get(key)?.ids ?? NO_BLOCK_IDS;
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
 * @param scope the conversation and, when it is known, the agent that owns it
 * @returns the release to run when that page stops drawing it
 */
export function holdRetired(scope: RetiredScope): () => void {
  const key = retiredScopeKey(scope);

  if (key === null) return () => undefined;

  const entry = RETIRED.get(key) ?? { ids: NO_BLOCK_IDS, pages: 0 };

  entry.pages += 1;
  RETIRED.set(key, entry);

  return () => {
    const leaving = RETIRED.get(key);

    if (leaving === undefined) return;

    leaving.pages -= 1;

    if (leaving.pages <= 0) RETIRED.delete(key);
  };
}

/**
 * Remember live ids a commit's read replaced, for every page on that conversation.
 *
 * @param scope the conversation and, when it is known, the agent that owns it
 * @param ids the retired blocks
 */
export function publishRetired(scope: RetiredScope, ids: ReadonlySet<string>): void {
  const key = retiredScopeKey(scope);

  if (key === null || ids.size === 0) return;

  const entry = RETIRED.get(key) ?? { ids: NO_BLOCK_IDS, pages: 0 };

  entry.ids = new Set([...entry.ids, ...ids]);
  RETIRED.set(key, entry);
  notifyRetired();
}

/**
 * Forget the ids the live store no longer holds.
 *
 * An id the store dropped can never draw anything again, and remembering it
 * would grow the set for the life of the conversation.
 *
 * @param scope the conversation and, when it is known, the agent that owns it
 * @param present the ids the live store still holds
 */
export function pruneRetired(scope: RetiredScope, present: ReadonlySet<string>): void {
  const key = retiredScopeKey(scope);

  if (key === null) return;

  const entry = RETIRED.get(key);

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
