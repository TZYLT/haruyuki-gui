/**
 * One workspace's conversation pages: which engine home and agent they belong
 * to, and what the next real cursor is.
 *
 * Why the scope is a value, not a flag
 *   The engine's conversation ids are strings that are only meaningful inside
 *   one home and one agent. A page read before the home changed and applied
 *   afterwards would show one engine's rows under another engine's tab. The
 *   scope is therefore captured with every request, and the generation counter
 *   is bumped whenever the scope moves, a refresh starts, or the connection is
 *   replaced. An answer whose generation is no longer current is discarded
 *   rather than merged: stale rows are not repaired by newer rows, they are a
 *   different domain.
 *
 * Why pages are appended, never sorted here
 *   The engine's listing is ordered by the activity rule this module does not
 *   own (`last_message_at`, then `updated_at`, then `created_at`), and its
 *   cursor walks that same order. Re-sorting a page in the shell would silently
 *   become a second ordering rule -- one that cannot see rows on later pages.
 *   This module keeps the engine's order and only removes duplicates: a row
 *   that arrives twice (an engine that repeats its cursor row, or a refresh
 *   landing between pages) is kept once, at its first position.
 *
 * Why an unreadable cursor reloads the first page
 *   A cursor is opaque and can name a row the engine has since removed, or a
 *   page boundary the engine no longer accepts. There is no way to repair such
 *   a cursor; the only sound recovery is to start again from the first page.
 *   The recovery is skipped when the channel is not connected, because a dead
 *   channel is not a bad cursor and retrying the listing would only fail twice.
 *
 *   A second, quieter failure gets the same reset. An engine can answer a cursor
 *   it no longer honours with its first page instead of refusing the read: no
 *   row is added and the cursor it names is the one it was asked with, so the
 *   list looks finished while every row past the page on screen is still there.
 *   A page that leaves no cursor only ends the listing when it added rows; any
 *   other page that adds nothing is reset from the top. One reset per pagination
 *   is allowed, so an engine that keeps stalling costs one extra read rather
 *   than a loop between the top and a cursor it will not take. A page that
 *   added rows and named no next cursor is the tail, and is left alone.
 *
 * Why pagination stops at a row limit
 *   Reading further is not always the useful answer: past the limit the list
 *   stops paging and the surface offers search instead. This module owns that
 *   fact -- the cumulative count and the boolean -- because it is the only
 *   place that sees how many rows the pages have added. It does not own the
 *   sentence shown next to the offer: the reason key is injected by the module
 *   that owns page availability, and this module only carries it while the
 *   threshold is reached.
 *
 * What this module does not own
 *   Starting the child or adopting a home (the controller's workspace does
 *   that), pinning (see `workspace-conversation-pins.ts`), and any rendering.
 *   The one ordering rule that mentions pins -- a pinned row is lifted within
 *   its own home and agent -- lives with the pins, next to the domain key.
 */

import {
  listConversationPage,
  type CommandCall,
  type CommandReply,
  type ConversationListRow,
} from "@haruyuki/core";

/**
 * How many rows one workspace lists before it offers search instead.
 *
 * Exported because the surface that draws the offer and the tests that pin the
 * threshold need one number, not two copies. It is a row count, not a page
 * count: every loaded page contributes its rows, and the last page is cut to
 * end exactly here.
 */
export const WORKSPACE_CONVERSATION_ROW_LIMIT = 500;

/**
 * How many times one pagination may reset itself after a page that made no
 * progress.
 *
 * One attempt is enough for the failure this module repairs: a cursor minted
 * before an engine restart. A second stall inside the same walk is not reset a
 * second time -- the reset would discard the rows the first one had re-read, and
 * the engine has shown it cannot keep a cursor across the walk.
 */
const STALLED_PAGE_RECOVERIES = 1;

/** The two values every conversation listing and lock is addressed by. */
export interface WorkspaceConversationScope {
  /** Absolute engine home directory; the child that owns the rows. */
  readonly home: string;
  /** The agent whose conversations are listed. */
  readonly agentId: string;
}

/**
 * What the page state is doing.
 *
 * `idle` is the state after a scope is set and before its first page is asked
 * for; `loading` is a read in flight; `ready` is a page on screen; `failed` is
 * a read that did not answer. A refresh that fails keeps the previous rows on
 * screen with `failed`, because showing nothing would be a second, invented
 * answer.
 */
export type WorkspaceNavigationStatus = "idle" | "loading" | "ready" | "failed";

/** One immutable look at the list. */
export interface WorkspaceNavigationState {
  /** The domain the rows belong to, or `null` when no scope is set. */
  readonly scope: WorkspaceConversationScope | null;
  /** Increments on every scope change, refresh, or connection replacement. */
  readonly generation: number;
  readonly status: WorkspaceNavigationStatus;
  /** Rows in engine order, already de-duplicated by conversation id. */
  readonly rows: readonly ConversationListRow[];
  /** The engine cursor for the next page, or `null` when there is none. */
  readonly next: string | null;
  /** `next !== null` as a field, because a picker binds to it directly. */
  readonly hasMore: boolean;
  /**
   * Whether the row limit was reached, so the surface offers search instead of
   * another page. Once true, {@link WorkspaceConversationNavigation.loadMore}
   * answers `search-required` and no listing request is made.
   */
  readonly searchRequired: boolean;
  /**
   * The reason key the search offer is drawn with, or `null` when the threshold
   * is not reached. The value is injected by the module that owns page
   * availability; this module never spells a user-facing sentence.
   */
  readonly searchReasonKey: string | null;
  /** The failed read's sentence, or `null`; never reused as a branch key. */
  readonly error: string | null;
}

/**
 * The slice of the workspace runtime this module reads.
 *
 * Structural on purpose: the composition root's `WorkspaceRuntime` satisfies
 * it, and a test can satisfy it without a child. `invoke` takes the home so the
 * one call this module makes cannot silently use a previously adopted home.
 */
export interface WorkspaceNavigationRuntime {
  connection(): {
    readonly home: string;
    readonly generation: number;
    readonly phase: string;
  };
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
  onConnectionChanged(listener: () => void): () => void;
}

/** What one load attempt did. */
export type WorkspaceNavigationResult =
  | { readonly kind: "loaded"; readonly added: number }
  | { readonly kind: "recovered"; readonly reason: string }
  | { readonly kind: "exhausted" }
  | { readonly kind: "search-required" }
  | { readonly kind: "busy" }
  | { readonly kind: "no-scope" }
  | { readonly kind: "stale" }
  | { readonly kind: "failed"; readonly reason: string };

/** The handle a page keeps for one workspace. */
export interface WorkspaceConversationNavigation {
  /** The current state; a plain snapshot, safe to hand around. */
  state(): WorkspaceNavigationState;
  /**
   * Set the domain. A different scope clears every row immediately and bumps
   * the generation; the rows are then loaded by {@link refresh} or {@link enter}.
   *
   * @param scope the domain, or `null` to clear
   * @returns whether the scope was accepted; an incomplete scope changes nothing
   */
  setScope(scope: WorkspaceConversationScope | null): boolean;
  /**
   * Set the scope and load its first page.
   *
   * @param scope the domain to enter
   * @returns what the first page did
   */
  enter(scope: WorkspaceConversationScope): Promise<WorkspaceNavigationResult>;
  /**
   * Re-read the first page of the current scope and reset the cursor.
   *
   * The rows on screen stay until the answer lands, so a failed refresh leaves
   * a readable list plus an error instead of an empty workspace.
   *
   * @returns what the refresh did
   */
  refresh(): Promise<WorkspaceNavigationResult>;
  /**
   * Read the page after the current cursor.
   *
   * A failure of a cursor read is recovered by re-reading the first page, as
   * long as the channel is still connected. A page that adds no row and leaves
   * no cursor to spend is recovered the same way, once per pagination.
   *
   * @returns what the read did
   */
  loadMore(): Promise<WorkspaceNavigationResult>;
  /** Observe state changes; returns the unsubscribe function. */
  subscribe(listener: (state: WorkspaceNavigationState) => void): () => void;
  /** Stop observing the connection and refuse further answers. Idempotent. */
  dispose(): void;
}

/**
 * The stable key of one pin domain.
 *
 * The two values are encoded as a JSON pair rather than joined by a delimiter,
 * because a home path can contain any character a delimiter could use. The key
 * is opaque to a reader and must never be parsed outside this module and the
 * pins module.
 *
 * @param scope the domain
 * @returns a stable string key
 */
export function conversationScopeKey(scope: WorkspaceConversationScope): string {
  return JSON.stringify([scope.home, scope.agentId]);
}

/**
 * Whether a scope can address a listing.
 *
 * @param scope the candidate domain
 * @returns whether both values are non-empty strings
 */
export function isValidWorkspaceScope(scope: WorkspaceConversationScope): boolean {
  return (
    typeof scope.home === "string" &&
    scope.home.trim() !== "" &&
    typeof scope.agentId === "string" &&
    scope.agentId.trim() !== ""
  );
}

/**
 * Build the page state for one workspace.
 *
 * @param options the runtime slice the listing goes through
 * @returns the handle the workspace surface keeps
 */
export function createWorkspaceConversationNavigation(options: {
  readonly runtime: WorkspaceNavigationRuntime;
  /**
   * The page-availability reason key for the search offer. Production wiring
   * passes the one constant the page-entry module exports; a test passes a
   * stand-in. Left out, the threshold is still reported and the key is `null`.
   */
  readonly searchReasonKey?: string;
}): WorkspaceConversationNavigation {
  const listeners = new Set<(state: WorkspaceNavigationState) => void>();

  let scope: WorkspaceConversationScope | null = null;
  let generation = 0;
  let status: WorkspaceNavigationStatus = "idle";
  let rows: readonly ConversationListRow[] = [];
  let next: string | null = null;
  let error: string | null = null;
  let searchRequired = false;
  let disposed = false;
  let seenIds = new Set<string>();
  /** Every cursor this pagination has already spent; a repeat means "stop". */
  let usedCursors = new Set<string>();
  /** How many stalled pages this pagination has reset itself for. */
  let stalledPageRecoveries = 0;
  let connectionGeneration = options.runtime.connection().generation;

  /** @returns the current state as a fresh snapshot */
  function state(): WorkspaceNavigationState {
    return {
      scope,
      generation,
      status,
      rows,
      next,
      hasMore: next !== null,
      searchRequired,
      searchReasonKey: searchRequired ? (options.searchReasonKey ?? null) : null,
      error,
    };
  }

  /** Tell every listener the current state. */
  function notify(): void {
    if (disposed) return;

    const snapshot = state();

    for (const listener of listeners) listener(snapshot);
  }

  /**
   * Forget all pagination, keeping the scope.
   *
   * @param clearRows whether the rows on screen belong to the old pagination too
   */
  function resetPagination(clearRows: boolean): void {
    seenIds = new Set<string>();
    usedCursors = new Set<string>();
    stalledPageRecoveries = 0;
    next = null;
    error = null;
    searchRequired = false;

    if (clearRows) {
      rows = [];
      status = "idle";
    }
  }

  /**
   * The captured request identity. An answer is only applied when this is
   * still true; everything else (home moved, agent moved, refresh started,
   * connection replaced, handle disposed) changes the generation.
   *
   * @param captured the values read before the request
   * @returns whether the answer still belongs to the current list
   */
  function isCurrent(captured: {
    readonly generation: number;
    readonly home: string;
    readonly agentId: string;
  }): boolean {
    return (
      !disposed &&
      generation === captured.generation &&
      scope !== null &&
      scope.home === captured.home &&
      scope.agentId === captured.agentId
    );
  }

  /**
   * Keep an incoming page in order, dropping ids already shown.
   *
   * @param incoming rows in engine order
   * @param replace whether this is a first page (replace) or a later page (append)
   * @returns how many rows were added
   */
  function mergeRows(incoming: readonly ConversationListRow[], replace: boolean): number {
    const accepted: ConversationListRow[] = [];
    const acceptedIds = new Set<string>();
    // An append stops at the row limit; the last page is cut to the count the
    // list promised, so "500 rows" is exact rather than "500 and whatever the
    // crossing page happened to carry".
    const capacity = replace
      ? Number.POSITIVE_INFINITY
      : Math.max(0, WORKSPACE_CONVERSATION_ROW_LIMIT - rows.length);

    for (const row of incoming) {
      if (accepted.length >= capacity) break;
      if (replace ? acceptedIds.has(row.conversationId) : seenIds.has(row.conversationId)) continue;

      acceptedIds.add(row.conversationId);
      accepted.push(row);
    }

    if (replace) {
      rows = accepted;
      seenIds = acceptedIds;
      searchRequired = false;
      return accepted.length;
    }

    for (const row of accepted) seenIds.add(row.conversationId);

    rows = [...rows, ...accepted];

    if (rows.length >= WORKSPACE_CONVERSATION_ROW_LIMIT) searchRequired = true;

    return accepted.length;
  }

  /**
   * Advance the cursor, unless the engine repeated one this pagination already
   * spent. A repeated cursor would make "more" mean "the same page forever".
   *
   * @param candidate the engine's next cursor
   * @param requested the cursor this page was asked with
   */
  function advanceCursor(candidate: string | null, requested: string | null): void {
    next =
      candidate === null || candidate === requested || usedCursors.has(candidate)
        ? null
        : candidate;
  }

  /**
   * Ask for one page through the core's shared listing mapping.
   *
   * @param captured the request identity
   * @param after the cursor, or `null` for the first page
   * @returns the core's page reading
   */
  function readPage(
    captured: {
      readonly generation: number;
      readonly home: string;
      readonly agentId: string;
    },
    after: string | null,
  ) {
    return listConversationPage(
      (call: CommandCall) => options.runtime.invoke(captured.home, call),
      { agentId: captured.agentId },
      after,
    );
  }

  /** Capture the current request identity, or `null` when there is no scope. */
  function capture() {
    if (scope === null) return null;

    return { generation, home: scope.home, agentId: scope.agentId };
  }

  /** Load the first page of the current scope. The caller owns the generation bump. */
  async function loadFirstPage(): Promise<WorkspaceNavigationResult> {
    const captured = capture();

    if (captured === null) return { kind: "no-scope" };

    const page = await readPage(captured, null);

    if (!isCurrent(captured)) return { kind: "stale" };

    if (!page.ok) {
      status = "failed";
      error = page.reason;
      notify();
      return { kind: "failed", reason: page.reason };
    }

    const added = mergeRows(page.rows, true);

    next = null;
    usedCursors = new Set<string>();
    advanceCursor(page.next, null);
    status = "ready";
    error = null;
    notify();

    return { kind: "loaded", added };
  }

  async function refresh(): Promise<WorkspaceNavigationResult> {
    if (disposed) return { kind: "stale" };
    if (scope === null) return { kind: "no-scope" };

    generation += 1;
    resetPagination(false);
    status = "loading";
    notify();

    return loadFirstPage();
  }

  async function enter(
    scopeToEnter: WorkspaceConversationScope,
  ): Promise<WorkspaceNavigationResult> {
    if (!setScope(scopeToEnter))
      return { kind: "failed", reason: "The workspace scope is incomplete." };

    return refresh();
  }

  /**
   * Reset a pagination whose page made no progress, by reading the first page
   * again.
   *
   * The generation is bumped exactly as a refresh bumps it: an answer still in
   * flight was tagged with the pagination that just stalled, not with the one
   * this reset starts. The attempt is counted, so a listing that stalls again is
   * not reset a second time inside the same walk.
   *
   * @param reason what the reset is answering, for the log
   * @returns what the reset did; the reload's own result when it did not load
   */
  async function recoverFromStalledPage(reason: string): Promise<WorkspaceNavigationResult> {
    stalledPageRecoveries += 1;
    generation += 1;

    const reloaded = await loadFirstPage();

    return reloaded.kind === "loaded" ? { kind: "recovered", reason } : reloaded;
  }

  async function loadMore(): Promise<WorkspaceNavigationResult> {
    if (disposed) return { kind: "stale" };
    if (scope === null) return { kind: "no-scope" };
    if (status === "loading") return { kind: "busy" };
    if (searchRequired) return { kind: "search-required" };
    if (next === null) return { kind: "exhausted" };

    const captured = capture();

    if (captured === null) return { kind: "no-scope" };

    const cursor = next;

    usedCursors.add(cursor);
    status = "loading";
    error = null;
    notify();

    const page = await readPage(captured, cursor);

    if (!isCurrent(captured)) return { kind: "stale" };

    if (page.ok) {
      const added = mergeRows(page.rows, false);

      // At the row limit the cursor is not carried forward: the next action is
      // the search offer, not another page.
      if (searchRequired) next = null;
      else advanceCursor(page.next, cursor);

      // A page that added rows and named no next cursor is the tail of the
      // listing. Any other page that carried rows and left no cursor to spend
      // did not move the list: the engine answered the cursor with rows this
      // pagination had already read, so every row past the page on screen is
      // still unreachable and stopping here would hide it.
      const endedTheListing = page.next === null && added > 0;
      const stalled = !searchRequired && page.rows.length > 0 && next === null && !endedTheListing;

      if (stalled && stalledPageRecoveries < STALLED_PAGE_RECOVERIES) {
        return recoverFromStalledPage(
          "The engine answered the page after this cursor with one that was already loaded.",
        );
      }

      status = "ready";
      error = null;
      notify();

      // A stall with no reset left ends the walk rather than looping: the rows
      // on screen stay, and no cursor is invented to read past them.
      return stalled ? { kind: "exhausted" } : { kind: "loaded", added };
    }

    // A cursor the engine no longer accepts cannot be repaired. A connected
    // channel is asked for the first page again; a disconnected one is not,
    // because the failure is not the cursor's.
    const connection = options.runtime.connection();

    if (connection.phase !== "connected" || connection.home !== captured.home) {
      status = "failed";
      error = page.reason;
      notify();
      return { kind: "failed", reason: page.reason };
    }

    const recovery = await readPage(captured, null);

    if (!isCurrent(captured)) return { kind: "stale" };

    if (!recovery.ok) {
      status = "failed";
      error = recovery.reason;
      notify();
      return { kind: "failed", reason: recovery.reason };
    }

    mergeRows(recovery.rows, true);
    next = null;
    usedCursors = new Set<string>();
    advanceCursor(recovery.next, null);
    status = "ready";
    error = null;
    notify();

    return { kind: "recovered", reason: page.reason };
  }

  function setScope(scopeToSet: WorkspaceConversationScope | null): boolean {
    if (disposed) return false;

    if (scopeToSet === null) {
      if (scope === null) return true;

      scope = null;
      generation += 1;
      resetPagination(true);
      notify();
      return true;
    }

    if (!isValidWorkspaceScope(scopeToSet)) return false;

    const same = scope !== null && conversationScopeKey(scope) === conversationScopeKey(scopeToSet);

    if (same) return true;

    scope = { home: scopeToSet.home, agentId: scopeToSet.agentId };
    generation += 1;
    resetPagination(true);
    connectionGeneration = options.runtime.connection().generation;
    notify();

    return true;
  }

  const offConnection = options.runtime.onConnectionChanged(() => {
    if (disposed) return;

    const connection = options.runtime.connection();

    if (scope === null) {
      connectionGeneration = connection.generation;
      return;
    }

    if (connection.home !== scope.home) {
      // The rows name conversations in a home the child no longer serves. They
      // are not stale rows of the same list; they are another engine's list.
      scope = null;
      generation += 1;
      resetPagination(true);
      notify();
      return;
    }

    if (connection.generation === connectionGeneration) return;

    // The same home was connected again. The rows still belong to it, but an
    // answer from before the reconnect can describe a runtime that is gone.
    connectionGeneration = connection.generation;
    generation += 1;

    if (status === "loading") status = rows.length === 0 ? "idle" : "ready";

    notify();
  });

  return {
    state,
    setScope,
    enter,
    refresh,
    loadMore,
    subscribe(listener: (state: WorkspaceNavigationState) => void): () => void {
      if (disposed) return () => undefined;

      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      listeners.clear();
      offConnection();
    },
  };
}
