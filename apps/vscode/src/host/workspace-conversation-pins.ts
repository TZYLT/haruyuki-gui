/**
 * The workspace's pinned conversations: one list per home and agent, and the
 * rows a list needs when a pin is not on the page it just read.
 *
 * Why the domain is the pair
 *   A pin names a conversation id, and that id only means something inside one
 *   engine home and one agent. Storing ids per home and per agent -- not one
 *   flat list -- is what keeps an agent's pin from surfacing another agent's
 *   row, or a pin from a previous home from being read against the new engine.
 *   The key is the same JSON pair the navigation uses for its scope, so the two
 *   modules cannot disagree about what "the same domain" means. The document
 *   itself, including its delayed first read, lives in `workspace-pin-storage.ts`.
 *
 * Why a pinned row outside the page is fetched on its own
 *   Re-entering a workspace shows the first page, and a pinned conversation may
 *   be older than that page. The row is therefore fetched by id, once, instead
 *   of re-listing pages until it happens to appear. The fetched row carries the
 *   same activity rule as a listed row (`last_message_at`, then `updated_at`,
 *   then `created_at`); a timestamp the engine does not state is left empty
 *   rather than invented.
 *
 * Why the primary conversation is not fetched by id
 *   An agent's direct `default` conversation is a local key per agent, and the
 *   retrieve call takes only a conversation id. Asking for `default` without an
 *   agent cannot say which agent's conversation is meant -- and the listing does
 *   not carry it. Such a pin is therefore handed to an injected reader that
 *   knows the home and agent (the panel's scoped conversation read), never to
 *   the unscoped retrieve.
 *
 * Why a failed read does not delete a pin
 *   "The engine did not answer" and "the conversation is gone" are different
 *   facts. A transient failure (no channel, a timeout, a closed runtime) keeps
 *   the pin so a later entry can show it again. A named conversation the engine
 *   answered with a refusal, or a record that is hidden or owned by another
 *   agent, is a target that no longer belongs in this workspace and its pin is
 *   dropped.
 *
 * What this module does not own
 *   The page state, the cursor and the generation (see
 *   `workspace-conversation-navigation.ts`), the file the pins live in (see
 *   `workspace-pin-storage.ts`), and any rendering.
 */

import {
  CONVERSATION_ACTION_CAPABILITIES,
  type CommandCall,
  type CommandReply,
  type ConversationListRow,
  type ConversationTarget,
} from "@haruyuki/core";

import {
  conversationScopeKey,
  isValidWorkspaceScope,
  type WorkspaceConversationScope,
} from "./workspace-conversation-navigation.js";
import {
  createWorkspacePinDocument,
  type WorkspacePinStorage,
  type WorkspacePinsState,
} from "./workspace-pin-storage.js";

export {
  WORKSPACE_PIN_PREFS_KEY,
  WORKSPACE_PIN_STATE_VERSION,
  createPrefsWorkspacePinStorage,
} from "./workspace-pin-storage.js";
export type {
  PinPrefsPort,
  WorkspacePinStorage,
  WorkspacePinsState,
  WorkspacePinWrite,
} from "./workspace-pin-storage.js";

/** The conversation id of an agent's direct conversation, which the listing omits. */
const PRIMARY_CONVERSATION_ID = "default";

/** The handle the workspace surface keeps for one activation. */
export interface WorkspaceConversationPins {
  /**
   * Resolves once the backing store's first read has landed and its document is
   * published. Never rejects: a read failure is an empty list, not a refused
   * start. A change made before it resolves is kept in memory and re-applied to
   * the loaded document, so an early click cannot overwrite another domain.
   */
  readonly ready: Promise<void>;
  /** The current document; a fresh object after every change. */
  state(): WorkspacePinsState;
  /** Pinned ids in this home and agent, most recently pinned first. */
  ids(scope: WorkspaceConversationScope): readonly string[];
  /** Whether this conversation is pinned in this domain. */
  isPinned(scope: WorkspaceConversationScope, conversationId: string): boolean;
  /**
   * Pin a conversation once.
   *
   * @returns whether this call changed the list (`false` when already pinned)
   */
  pin(scope: WorkspaceConversationScope, conversationId: string): boolean;
  /**
   * Remove a pin.
   *
   * @returns whether this call changed the list (`false` when not pinned)
   */
  unpin(scope: WorkspaceConversationScope, conversationId: string): boolean;
  /**
   * Pin when absent, unpin when present.
   *
   * @returns whether the conversation is pinned after the call
   */
  toggle(scope: WorkspaceConversationScope, conversationId: string): boolean;
  /**
   * Apply an explicit pin or unpin command and read the result back.
   *
   * Idempotent: asking for the state the domain already has succeeds without a
   * change. The returned `pinned` is read from the document after the attempt,
   * so a command can report what is now true rather than what it asked for.
   * A request for an incomplete domain or an empty id is refused with a reason;
   * a document that changed but could not be written says so in `persisted`
   * and `reason`.
   *
   * @param scope the valid home and agent the command was issued for
   * @param conversationId the conversation the command names
   * @param pinned `true` for pin, `false` for unpin
   * @returns what the request did and what the document now says
   */
  setPinned(
    scope: WorkspaceConversationScope,
    conversationId: string,
    pinned: boolean,
  ): WorkspacePinChange;
  /** Drop a pin whose target no longer exists; never reports a change. */
  forget(scope: WorkspaceConversationScope, conversationId: string): void;
  /** Observe document changes; returns the unsubscribe function. */
  subscribe(listener: (state: WorkspacePinsState) => void): () => void;
  /** Stop notifying and saving. Idempotent. */
  dispose(): void;
}

/** What an explicit pin or unpin command did. */
export interface WorkspacePinChange {
  /** Whether the request was accepted (a usable domain and a non-empty id). */
  readonly ok: boolean;
  /** The state read back from the document after the attempt. */
  readonly pinned: boolean;
  /** Whether the document changed. */
  readonly changed: boolean;
  /**
   * Whether a change reached the injected storage. A change made before the
   * store's first read landed is kept in memory and saved by the merge, so this
   * is `false` until then and accompanies the "still loading" reason.
   */
  readonly persisted: boolean;
  /** Why the request was refused, or why a changed document could not be saved. */
  readonly reason?: string;
}

/**
 * Build the pin lists over an injected store.
 *
 * The document starts empty and publishes the stored lists after the store's
 * first read; see {@link WorkspaceConversationPins.ready} for that timing.
 *
 * @param options the storage and an optional diagnostic sink
 * @returns the handle the workspace surface keeps
 */
export function createWorkspaceConversationPins(options: {
  readonly storage: WorkspacePinStorage;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): WorkspaceConversationPins {
  const document = createWorkspacePinDocument(options);
  let disposed = false;

  /** @returns the ids for one domain, or an empty list for an unusable scope */
  function ids(scope: WorkspaceConversationScope): readonly string[] {
    if (!isValidWorkspaceScope(scope)) return [];

    return document.ids(conversationScopeKey(scope));
  }

  /** @param scope a usable domain @returns its opaque document key */
  function domainOf(scope: WorkspaceConversationScope): string {
    return conversationScopeKey(scope);
  }

  /** @returns whether this conversation is pinned in this domain */
  function isPinned(scope: WorkspaceConversationScope, conversationId: string): boolean {
    return ids(scope).includes(conversationId);
  }

  /** @returns whether this call changed the list */
  function pin(scope: WorkspaceConversationScope, conversationId: string): boolean {
    if (disposed || !isValidWorkspaceScope(scope) || conversationId.trim() === "") return false;

    return document.setPinned(domainOf(scope), conversationId, true).changed;
  }

  /** @returns whether this call changed the list */
  function unpin(scope: WorkspaceConversationScope, conversationId: string): boolean {
    if (disposed || !isValidWorkspaceScope(scope)) return false;

    return document.setPinned(domainOf(scope), conversationId, false).changed;
  }

  return {
    ready: document.ready,
    state(): WorkspacePinsState {
      return document.state();
    },
    ids,
    isPinned,
    pin,
    unpin,
    toggle(scope: WorkspaceConversationScope, conversationId: string): boolean {
      if (isPinned(scope, conversationId)) {
        unpin(scope, conversationId);
        return false;
      }

      return pin(scope, conversationId);
    },
    setPinned(
      scope: WorkspaceConversationScope,
      conversationId: string,
      pinned: boolean,
    ): WorkspacePinChange {
      if (disposed)
        return {
          ok: false,
          pinned: false,
          changed: false,
          persisted: false,
          reason: "The workspace pins are closed.",
        };

      if (!isValidWorkspaceScope(scope))
        return {
          ok: false,
          pinned: false,
          changed: false,
          persisted: false,
          reason: "The workspace scope is incomplete.",
        };

      if (conversationId.trim() === "")
        return {
          ok: false,
          pinned: false,
          changed: false,
          persisted: false,
          reason: "The conversation id is empty.",
        };

      const write = document.setPinned(domainOf(scope), conversationId, pinned);

      return {
        ok: true,
        pinned: ids(scope).includes(conversationId),
        changed: write.changed,
        persisted: write.persisted,
        ...(write.reason === undefined ? {} : { reason: write.reason }),
      };
    },
    forget(scope: WorkspaceConversationScope, conversationId: string): void {
      if (disposed || !isValidWorkspaceScope(scope)) return;

      document.setPinned(domainOf(scope), conversationId, false);
    },
    subscribe(listener: (state: WorkspacePinsState) => void): () => void {
      return document.subscribe(listener);
    },
    dispose(): void {
      if (disposed) return;

      disposed = true;
      document.dispose();
    },
  };
}

/** One failed read of a pinned target, kept so a surface can explain itself. */
export interface WorkspacePinnedReadFailure {
  readonly conversationId: string;
  /** The client's or engine's sentence; never parsed for control flow. */
  readonly reason: string;
}

/**
 * What one pinned target read answered.
 *
 * `missing` is a decision about the target (the engine answered and the record
 * is not a visible conversation of this agent); `failed` is a decision about
 * the call and leaves the pin in place.
 */
export type WorkspacePinRead =
  | { readonly kind: "found"; readonly row: ConversationListRow }
  | { readonly kind: "missing"; readonly hidden?: true }
  | { readonly kind: "failed"; readonly reason: string };

/** A scoped reader of one conversation, used for the direct `default` conversation. */
export type WorkspacePinRowReader = (
  home: string,
  target: ConversationTarget,
) => Promise<WorkspacePinRead>;

/** The slice of the workspace runtime the retrieve path reads. */
export interface WorkspacePinReaderRuntime {
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param error a thrown value @returns a sentence that can be drawn */
function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;

  const text = String(error);

  return text === "" ? "The conversation could not be read." : text;
}

/**
 * The activity value of a retrieved record, using the listing's one rule.
 *
 * The first stated value is the rule's input even when it cannot be parsed; a
 * later value is not substituted, because that would be a second ordering rule.
 *
 * @param conversation the engine's record, narrowed to a record
 * @returns the timestamp, or `undefined` when it is absent or unparseable
 */
function activityAtOf(conversation: Record<string, unknown>): string | undefined {
  const stated =
    conversation["last_message_at"] ?? conversation["updated_at"] ?? conversation["created_at"];

  return typeof stated === "string" && Number.isFinite(Date.parse(stated)) ? stated : undefined;
}

/**
 * Project one retrieved record into the row shape a listing uses.
 *
 * @param target the domain and id that were asked for
 * @param conversation the engine's record, narrowed to a record
 * @returns a listed row for that target
 */
function rowOf(
  target: ConversationTarget,
  conversation: Record<string, unknown>,
): ConversationListRow {
  const title = [conversation["title"], conversation["summary"]].find(
    (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== "",
  );
  const activityAt = activityAtOf(conversation);

  return {
    agentId: target.agentId,
    conversationId: target.conversationId,
    title: title ?? null,
    ...(activityAt === undefined ? {} : { activityAt }),
  };
}

/**
 * Build the reader the pin resolver uses for named conversations.
 *
 * Named ids go through the retrieve capability and are checked against the
 * target: a record that is hidden, owned by another agent, or names another id
 * is not this workspace's conversation. The direct `default` conversation is
 * refused here unless the wiring supplies `readPrimary`, because retrieve
 * carries no agent and the listing does not carry that row.
 *
 * @param options the runtime and the scoped reader for a direct conversation
 * @returns the reader the resolver and the surface call
 */
export function createConversationRowReader(options: {
  readonly runtime: WorkspacePinReaderRuntime;
  readonly readPrimary?: WorkspacePinRowReader;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}): WorkspacePinRowReader {
  return async (home, target) => {
    if (target.conversationId === PRIMARY_CONVERSATION_ID) {
      if (options.readPrimary === undefined) {
        return {
          kind: "failed",
          reason: "The direct conversation is read through its history, not by id.",
        };
      }

      const primary = await options.readPrimary(home, target);

      if (primary.kind === "found") {
        if (
          primary.row.agentId !== target.agentId ||
          primary.row.conversationId !== target.conversationId
        )
          return { kind: "failed", reason: "The primary conversation changed." };
      }

      return primary;
    }

    let reply: CommandReply;

    try {
      reply = await options.runtime.invoke(home, {
        capability: CONVERSATION_ACTION_CAPABILITIES.readConversation,
        body: { conversation_id: target.conversationId },
      });
    } catch (error) {
      return { kind: "failed", reason: messageOf(error) };
    }

    if (!reply.ok) {
      // The engine's words are never parsed. The closed code is the only
      // branch: a rejection means this id is not a conversation the engine can
      // read, while the transport codes mean the question did not get through.
      if (reply.code === "REJECTED") return { kind: "missing" };

      return { kind: "failed", reason: reply.engineText ?? reply.detail ?? reply.code };
    }

    if (reply.completion !== "answered")
      return { kind: "failed", reason: "The engine did not answer the conversation read." };

    const data = isRecord(reply.data) ? reply.data : null;
    const conversation = data?.["conversation"];

    if (conversation === null) return { kind: "missing" };

    if (!isRecord(conversation))
      return { kind: "failed", reason: "The engine returned an unreadable conversation." };

    if (conversation["id"] !== target.conversationId)
      return { kind: "failed", reason: "The engine returned a different conversation." };

    if (conversation["agent_id"] !== target.agentId) return { kind: "missing" };

    if (conversation["hidden"] === true) return { kind: "missing", hidden: true };

    return { kind: "found", row: rowOf(target, conversation) };
  };
}

/** One pinned target that could not be shown, and why. */
export interface WorkspacePinnedResolution {
  /** Rows for the pins that exist, in pin order; the caller orders them for display. */
  readonly rows: readonly ConversationListRow[];
  /** Ids whose target no longer exists; their pins were removed. */
  readonly missing: readonly string[];
  /** Ids whose read failed; their pins were kept. */
  readonly failed: readonly WorkspacePinnedReadFailure[];
  /** Whether the scope moved while a read was in flight; nothing should be applied. */
  readonly stale: boolean;
}

/**
 * Resolve every pin of one domain into a row, reading only the pins the loaded
 * pages do not already carry.
 *
 * @param options the domain, the pins, the loaded rows, the reader and a
 *   currency check the caller ties to its own generation
 * @returns the resolved rows plus the targets that were dropped or kept
 */
export async function resolvePinnedConversationRows(options: {
  readonly scope: WorkspaceConversationScope;
  readonly pins: WorkspaceConversationPins;
  readonly knownRows: readonly ConversationListRow[];
  readonly read: WorkspacePinRowReader;
  readonly isCurrent?: () => boolean;
}): Promise<WorkspacePinnedResolution> {
  const current = options.isCurrent ?? ((): boolean => true);

  const stale = (): WorkspacePinnedResolution => ({
    rows: [],
    missing: [],
    failed: [],
    stale: true,
  });

  if (!isValidWorkspaceScope(options.scope) || !current()) return stale();

  const known = new Map<string, ConversationListRow>();

  for (const row of options.knownRows) {
    if (row.agentId !== options.scope.agentId) continue;
    if (!known.has(row.conversationId)) known.set(row.conversationId, row);
  }

  const rows: ConversationListRow[] = [];
  const missing: string[] = [];
  const failed: WorkspacePinnedReadFailure[] = [];

  for (const conversationId of options.pins.ids(options.scope)) {
    const knownRow = known.get(conversationId);

    if (knownRow !== undefined) {
      rows.push(knownRow);
      continue;
    }

    if (!current()) return stale();

    const reading = await options.read(options.scope.home, {
      agentId: options.scope.agentId,
      conversationId,
    });

    if (!current()) return stale();

    if (reading.kind === "found") {
      if (
        reading.row.agentId !== options.scope.agentId ||
        reading.row.conversationId !== conversationId
      ) {
        failed.push({ conversationId, reason: "The engine returned a different conversation." });
        continue;
      }

      rows.push(reading.row);
      continue;
    }

    if (reading.kind === "missing") {
      options.pins.forget(options.scope, conversationId);
      missing.push(conversationId);
      continue;
    }

    failed.push({ conversationId, reason: reading.reason });
  }

  return { rows, missing, failed, stale: false };
}

/** One row as the visible list draws it: the listed fields plus the pin flag. */
export interface WorkspaceVisibleConversationRow extends ConversationListRow {
  readonly pinned: boolean;
}

/** @param row a listed row @returns its activity time, or `null` when unknown */
function activityTime(row: ConversationListRow): number | null {
  if (row.activityAt === undefined) return null;

  const parsed = Date.parse(row.activityAt);

  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Build the visible order: the same domain's pins first, then the pages in
 * engine order.
 *
 * Pins are ordered by the same activity rule the listing uses; a pin whose time
 * is unknown keeps its place after the timed pins, in pin order. Rows of another
 * agent are dropped, and a pinned row already present in the pages is not
 * duplicated. No other reordering happens -- the unpinned rows stay exactly in
 * the order the engine's pages returned them.
 *
 * @param options the domain, the page rows, the resolved pin rows and the pin order
 * @returns the visible rows, pinned flag included
 */
export function orderConversationRows(options: {
  readonly scope: WorkspaceConversationScope;
  readonly baseRows: readonly ConversationListRow[];
  readonly pinnedRows: readonly ConversationListRow[];
  readonly pinOrder?: readonly string[];
}): readonly WorkspaceVisibleConversationRow[] {
  const baseRows = options.baseRows.filter((row) => row.agentId === options.scope.agentId);
  const pinnedRows = options.pinnedRows.filter((row) => row.agentId === options.scope.agentId);
  const pinOrder = options.pinOrder ?? pinnedRows.map((row) => row.conversationId);
  const orderIndex = new Map<string, number>();

  pinOrder.forEach((id, index) => {
    if (!orderIndex.has(id)) orderIndex.set(id, index);
  });

  const baseById = new Map<string, ConversationListRow>();

  for (const row of baseRows)
    if (!baseById.has(row.conversationId)) baseById.set(row.conversationId, row);

  const pinnedById = new Map<string, ConversationListRow>();

  for (const row of pinnedRows)
    if (!pinnedById.has(row.conversationId)) pinnedById.set(row.conversationId, row);

  const lifted: {
    readonly row: ConversationListRow;
    readonly index: number;
    readonly time: number | null;
  }[] = [];
  const liftedIds = new Set<string>();

  for (const id of pinOrder) {
    if (liftedIds.has(id)) continue;

    const row = pinnedById.get(id) ?? baseById.get(id);

    if (row === undefined) continue;

    liftedIds.add(id);
    lifted.push({
      row,
      index: orderIndex.get(id) ?? Number.MAX_SAFE_INTEGER,
      time: activityTime(row),
    });
  }

  lifted.sort((left, right) => {
    if (left.time !== null && right.time === null) return -1;
    if (left.time === null && right.time !== null) return 1;

    if (left.time !== null && right.time !== null && left.time !== right.time)
      return right.time - left.time;

    if (left.index !== right.index) return left.index - right.index;

    if (left.row.conversationId < right.row.conversationId) return -1;
    if (left.row.conversationId > right.row.conversationId) return 1;

    return 0;
  });

  const visible: WorkspaceVisibleConversationRow[] = lifted.map(({ row }) => ({
    ...row,
    pinned: true,
  }));
  const emitted = new Set(liftedIds);

  for (const row of baseRows) {
    if (emitted.has(row.conversationId)) continue;

    emitted.add(row.conversationId);
    visible.push({ ...row, pinned: false });
  }

  return visible;
}
