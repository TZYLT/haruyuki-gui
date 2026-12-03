/**
 * The sidebar's conversation list: the active agent's conversations, the
 * notices that explain the list's state, and the live marks a row carries.
 *
 * What it owns, and what it only reads
 *   Rows come from the navigation's state -- never from a listing read here --
 *   so the row a click opens and the row the panel shows are the same row,
 *   addressed by the same home, agent and generation. The domain itself is the
 *   workspace scope's: this module reads its snapshot and asks for a refresh or
 *   a page, but never sets a scope, because two owners of one scope would
 *   invalidate each other on every switch. The write verbs and their dialogs
 *   live in `workspace-tree-actions.ts`.
 *
 * Why a row id is scoped
 *   Conversation ids only mean something inside one home and one agent, and
 *   every agent owns a `default` conversation. Keyed by the id alone, two
 *   agents' primary conversations would be one row to the editor -- selection,
 *   expansion and update events would land on the wrong one. The id is the
 *   home, the agent and the conversation together.
 *
 * Why a row is updated, not the tree
 *   A live mark changes on every token. Rebuilding would throw away the
 *   reader's selection, scroll and expansion on every frame, so the root event
 *   is reserved for a change in which rows exist or in their order, and one row
 *   fires for a change in what that row says.
 *
 * Why pinned rows are lifted and nothing else moves
 *   The engine's order is the one ordering this view does not own; the pins
 *   module owns the single derived rule. `activityAt` is read for the relative
 *   time only -- it is never a second sort key. The row limit the navigation
 *   stops paging at bounds this whole tree, not only the pages behind it, so a
 *   pin read outside them takes one of the places instead of adding one.
 */

import type { ConversationListRow } from "@haruyuki/core";
import type { MessageKey } from "@haruyuki/ui";
import { createTranslator } from "@haruyuki/ui";
import * as vscode from "vscode";

import { COMMAND_OPEN_CONVERSATION, COMMAND_RECONNECT, VIEW_LAUNCHER } from "../shared/channels.js";
import { WORKSPACE_CONVERSATION_ROW_LIMIT } from "./workspace-conversation-navigation.js";
import type {
  WorkspaceConversationNavigation,
  WorkspaceConversationScope,
  WorkspaceNavigationState,
} from "./workspace-conversation-navigation.js";
import type {
  WorkspaceConversationPins,
  WorkspacePinRowReader,
} from "./workspace-conversation-pins.js";
import {
  orderConversationRows,
  resolvePinnedConversationRows,
  type WorkspaceVisibleConversationRow,
} from "./workspace-conversation-pins.js";

/** The paging entries' command; an internal identifier, not a palette entry. */
const LOAD_CONVERSATIONS = "haruyuki.loadConversations";

/** The engine's id for an agent's primary conversation, which the listing omits. */
const PRIMARY_CONVERSATION_ID = "default";

/** The context value a plain conversation row carries. */
const CONTEXT_CONVERSATION = "haruyuki.conversation";

/** The context value a pinned conversation row carries. */
const CONTEXT_CONVERSATION_PINNED = "haruyuki.conversation.pinned";

/** Every conversation row's element id starts with this, so a lookup can tell one apart. */
const ROW_ID_PREFIX = "conversation:";

/** The stable element ids of the rows that are not conversations. */
const NOTICE_AGENT = "notice:agent";
const NOTICE_CONNECTION = "notice:connection";
const NOTICE_FAILED = "notice:failed";
const NOTICE_LOADING = "notice:loading";
const NOTICE_SEARCH = "notice:search";
const NOTICE_EMPTY = "notice:empty";
const NOTICE_MORE = "notice:more";

/**
 * Why a write verb on the primary conversation does not run.
 *
 * One sentence for every verb: the limit is one limit, and three sentences
 * would make it look like three problems.
 */
const LEGACY_EXPLANATION =
  "This is the agent's primary conversation. The engine cannot prove which agent's record a change would write, so this action only explains the limit.";

/** One step of {@link formatRelativeTime}'s unit ladder. */
interface RelativeStep {
  readonly unit: "second" | "minute" | "hour" | "day" | "week" | "month" | "year";
  /** How many of this unit make the next one. */
  readonly size: number;
}

/** Seconds, minutes, hours, days, weeks, months; the last step absorbs the rest. */
const RELATIVE_STEPS: readonly RelativeStep[] = [
  { unit: "second", size: 60 },
  { unit: "minute", size: 60 },
  { unit: "hour", size: 24 },
  { unit: "day", size: 7 },
  { unit: "week", size: 4.348 },
  { unit: "month", size: 12 },
  { unit: "year", size: Number.POSITIVE_INFINITY },
];

/** One formatter per locale; the wording is the platform's. */
const RELATIVE_FORMATS = new Map<string, Intl.RelativeTimeFormat>();

/** The connection facts this view reads; structurally the runtime's publication. */
export interface ConversationTreeConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
  readonly detail?: string;
}

/**
 * One conversation's live facts, as another module publishes them.
 *
 * `streaming` is the fact a source has today. `unread` is optional and absent
 * in this build: no source counts unread messages per conversation (the session
 * store's badges are per agent or a sum), so an absent count draws nothing --
 * it is not zero. The field stays for a source that can count it later.
 */
export interface ConversationLiveRow {
  readonly agentId: string;
  readonly conversationId: string;
  /** Unread messages, when a source can count them per conversation. */
  readonly unread?: number;
  /** Whether this conversation is streaming a turn right now. */
  readonly streaming?: boolean;
}

/** The live facts, pushed in rather than read from the engine here. */
export interface ConversationLiveSource {
  /** The current rows; called on every notification. */
  rows(): readonly ConversationLiveRow[];
  /** Observe changes; returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
}

/** One conversation as this view draws it, addressed by the scope it was read in. */
export interface ConversationTreeRow {
  /** The home and agent the engine answered for. */
  readonly scope: WorkspaceConversationScope;
  readonly agentId: string;
  readonly conversationId: string;
  /** The navigation generation the row was projected under. */
  readonly generation: number;
  /** The engine's title, when it stated one. */
  readonly title: string | null;
  readonly pinned: boolean;
  /** The engine's activity instant, for the relative-time description only. */
  readonly activityAt?: string;
  /** Whether this is the agent's primary conversation, whose writes only explain. */
  readonly legacy: boolean;
}

/**
 * The argument `haruyuki.openConversation` accepts from a row.
 *
 * The home travels with the row because ids only mean something inside one
 * engine home: a row read before the home moved must not open the new engine's
 * conversation that shares the id. A column is the only way to ask for a second
 * view; without one the command reveals the conversation that is already open.
 */
export interface ConversationOpenRequest {
  readonly home?: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly title?: string;
  readonly pinned?: boolean;
  readonly column?: number;
}

/**
 * Which agent the workspace scope chose.
 *
 * Narrow on purpose: the scope's owner publishes the choice and drives the
 * navigation's scope, so this view only reads the reading and pages the list.
 */
export interface ConversationTreeSelection {
  snapshot(): { readonly scope: { readonly agentId: string | null } };
  subscribe(listener: () => void): () => void;
}

/** Everything the tree needs; the composition root supplies each collaborator. */
export interface ConversationTreeOptions {
  /** The list's state, cursor and generation. The only source of rows. */
  readonly navigation: WorkspaceConversationNavigation;
  /** The workspace scope's choice; read for the notice when there is none. */
  readonly selection: ConversationTreeSelection;
  /** The pin lists and the visible order they produce. */
  readonly pins: WorkspaceConversationPins;
  /** The scoped reader a pin needs when its row is not on the loaded pages. */
  readonly read: WorkspacePinRowReader;
  /** The live connection; read for the disconnected notice and stale decisions. */
  readonly connection: () => ConversationTreeConnection;
  /**
   * Observe the connection's phase and home.
   *
   * A phase change is not a listing change, so the notice that explains it has
   * no other way to reach the tree.
   */
  readonly onConnectionChanged?: (listener: () => void) => () => void;
  /** The live facts; absent means unread is unknown and no mark is drawn. */
  readonly live?: ConversationLiveSource;
  /**
   * The page-availability reason key for the search offer, used when this view
   * cuts rows the navigation did not: the tree's row limit counts every row it
   * draws, and the same one sentence explains both stops.
   */
  readonly searchReasonKey?: string;
  /** The editor's language; defaults to `vscode.env.language`. */
  readonly locale?: string;
  /** The clock the relative times are computed from; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Diagnostic sink: codes and ids, never message text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle the extension keeps for one activation. */
export interface ConversationTree {
  /** The provider; exposed so a suite can drive the real reconciliation. */
  readonly provider: vscode.TreeDataProvider<vscode.TreeItem>;
  /**
   * Resolve the row a command was invoked with.
   *
   * A context-menu command receives the tree item, so the argument's `id` is the
   * row's element id. A row that is no longer on screen resolves to `null`: an
   * old element must not act in the new scope.
   */
  rowOf(argument: unknown): ConversationTreeRow | null;
  /**
   * Show a title a rename read back, before the engine's listing carries it.
   *
   * The listing replaces it as soon as it states the same value, so the row is
   * never a local guess for longer than the engine takes to say it.
   */
  applyTitle(row: ConversationTreeRow, title: string): void;
  /** Everything to dispose with the activation. */
  readonly disposables: readonly vscode.Disposable[];
}

/**
 * The stable key of one row's element id.
 *
 * Encoded as a JSON triple rather than joined by a delimiter, because a home
 * path can contain any character a delimiter could use.
 *
 * @param scope the home and agent the row was read in
 * @param conversationId the engine's conversation id
 * @returns a string no two domains share
 */
export function conversationRowId(
  scope: WorkspaceConversationScope,
  conversationId: string,
): string {
  return JSON.stringify([scope.home, scope.agentId, conversationId]);
}

/**
 * Render one activity instant as a relative time.
 *
 * The wording is the platform's: `Intl.RelativeTimeFormat` already speaks every
 * locale the editor can run in, so the catalogue needs no sentence per unit.
 *
 * @param activityAt the engine's instant, when it stated one
 * @param nowMs the clock to compare it to
 * @param locale the editor's language
 * @returns the relative reading, or `null` when the instant is absent or unusable
 */
export function formatRelativeTime(
  activityAt: string | undefined,
  nowMs: number,
  locale: string,
): string | null {
  if (activityAt === undefined || activityAt === "") return null;

  const parsed = Date.parse(activityAt);

  if (!Number.isFinite(parsed)) return null;

  let delta = (parsed - nowMs) / 1000;

  for (const step of RELATIVE_STEPS) {
    if (Math.abs(delta) < step.size)
      return relativeFormat(locale).format(Math.round(delta), step.unit);

    delta /= step.size;
  }

  return null;
}

/** @param locale a locale tag @returns a cached formatter for it */
function relativeFormat(locale: string): Intl.RelativeTimeFormat {
  const cached = RELATIVE_FORMATS.get(locale);

  if (cached !== undefined) return cached;

  const created = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });

  RELATIVE_FORMATS.set(locale, created);

  return created;
}

/** One tree row as it is rendered; the reconciliation compares these values. */
interface ItemSpec {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly tooltip: string;
  readonly contextValue?: string;
  readonly command?: vscode.Command;
  /** A codicon id, when the row carries a live or pinned mark. */
  readonly icon?: string;
}

/**
 * Build the sidebar's conversation tree.
 *
 * @param options the scope, the pins, the reader, the live source and the clock
 * @returns the provider, the row resolver and everything to dispose
 */
export function createConversationTree(options: ConversationTreeOptions): ConversationTree {
  const locale = options.locale ?? vscode.env.language;
  const t = createTranslator(locale);
  const now = options.now ?? ((): number => Date.now());
  const log = options.log ?? ((): void => undefined);

  const changes = new vscode.EventEmitter<vscode.TreeItem | undefined>();
  /** The item objects currently on screen, by element id. */
  const items = new Map<string, vscode.TreeItem>();
  /** The rendered content last fired per element id, to tell a change from a repeat. */
  const signatures = new Map<string, string>();
  /** The element ids in view order, to tell a structure change from a row change. */
  let order: readonly string[] = [];
  /** The row behind each element id, so a command's argument can be resolved. */
  let rowsById = new Map<string, ConversationTreeRow>();
  /** Titles proved by a rename's read-back; dropped when the listing catches up. */
  const titleOverrides = new Map<string, string>();
  /** Pinned rows read back by id, when they are older than the loaded pages. */
  let pinnedRows: readonly ConversationListRow[] = [];
  /** The domain the caches above belong to, so a move clears them. */
  let domainKey: string | null = null;
  let pinReadInFlight = false;
  let pinReadAgain = false;
  let refreshing = false;
  let disposed = false;

  /** @returns the live connection, or `null` when reading it failed */
  function liveConnection(): ConversationTreeConnection | null {
    try {
      return options.connection();
    } catch {
      return null;
    }
  }

  /** Read the first page again, unless a page read is already in flight. */
  async function refresh(): Promise<void> {
    if (disposed || refreshing) return;

    refreshing = true;

    try {
      const result = await options.navigation.refresh();

      if (result.kind === "failed") log("CONVERSATION_TREE_LOAD_FAILED", { reason: result.reason });
    } finally {
      refreshing = false;
      void resolvePins();
      rebuild();
    }
  }

  /** Read the page after the cursor through the navigation's production path. */
  async function loadMore(): Promise<void> {
    if (disposed || refreshing) return;

    refreshing = true;

    try {
      const result = await options.navigation.loadMore();

      if (result.kind === "failed") log("CONVERSATION_TREE_PAGE_FAILED", { reason: result.reason });
      if (result.kind === "recovered")
        log("CONVERSATION_TREE_PAGE_RECOVERED", { reason: result.reason });
    } finally {
      refreshing = false;
      void resolvePins();
      rebuild();
    }
  }

  /**
   * Resolve the pins the loaded pages do not already carry.
   *
   * A read is issued only for a pinned id outside the page, and applied only
   * while the scope and generation it was read under are current. A request
   * made while one is in flight is folded into one repeat rather than racing it.
   */
  async function resolvePins(): Promise<void> {
    const state = options.navigation.state();
    const scope = state.scope;

    if (disposed) return;

    if (scope === null) {
      pinnedRows = [];
      rebuild();

      return;
    }

    if (pinReadInFlight) {
      pinReadAgain = true;

      return;
    }

    pinReadInFlight = true;

    try {
      const generation = state.generation;
      const reading = await resolvePinnedConversationRows({
        scope,
        pins: options.pins,
        knownRows: state.rows,
        read: options.read,
        isCurrent: () => {
          const current = options.navigation.state();

          return (
            current.generation === generation &&
            current.scope !== null &&
            current.scope.home === scope.home &&
            current.scope.agentId === scope.agentId
          );
        },
      });

      if (disposed || reading.stale) return;

      pinnedRows = reading.rows;

      if (reading.failed.length > 0) {
        log("CONVERSATION_TREE_PIN_READ_FAILED", {
          agentId: scope.agentId,
          count: reading.failed.length,
        });
      }
    } finally {
      pinReadInFlight = false;

      if (pinReadAgain) {
        pinReadAgain = false;
        void resolvePins();
      }

      rebuild();
    }
  }

  /**
   * The visible rows of one domain: the pins lifted by the pins module, then the
   * navigation's rows in exactly the order the engine returned them, cut to the
   * row limit the whole tree shares.
   *
   * The limit counts the tree's rows, not the navigation's pages: a pin read
   * outside the loaded pages is a row on screen like any other, so it takes one
   * of the 500 places instead of making the list longer than its promise. The
   * cut is a view decision only -- the navigation keeps the cursor and the page
   * it would read next, so a later load still continues where the engine was.
   *
   * @param scope the current domain
   * @param state the navigation's state
   * @returns the rows as this view draws them, and whether the limit left rows out
   */
  function visibleRows(
    scope: WorkspaceConversationScope,
    state: WorkspaceNavigationState,
  ): { readonly rows: readonly ConversationTreeRow[]; readonly truncated: boolean } {
    const base = state.rows.filter((row) => row.agentId === scope.agentId);
    const ordered = orderConversationRows({
      scope,
      baseRows: base,
      pinnedRows,
      pinOrder: options.pins.ids(scope),
    });
    // Deduplicate on the same stable identity the element id uses: a pin and a
    // page row naming one conversation are one row, and two agents' rows are
    // never one row.
    const unique: WorkspaceVisibleConversationRow[] = [];
    const seen = new Set<string>();

    for (const row of ordered) {
      const key = conversationRowId(scope, row.conversationId);

      if (seen.has(key)) continue;

      seen.add(key);
      unique.push(row);
    }

    const shown = unique.slice(0, WORKSPACE_CONVERSATION_ROW_LIMIT);

    return {
      rows: shown.map((row) => toTreeRow(scope, row, state.generation)),
      truncated: shown.length < unique.length,
    };
  }

  /**
   * Project one visible row, applying a proved title the listing has not carried
   * yet and dropping that title as soon as it does.
   *
   * @param scope the current domain
   * @param row the ordered row
   * @returns the row this view draws
   */
  function toTreeRow(
    scope: WorkspaceConversationScope,
    row: WorkspaceVisibleConversationRow,
    generation: number,
  ): ConversationTreeRow {
    const key = conversationRowId(scope, row.conversationId);
    const override = titleOverrides.get(key);

    if (override !== undefined && override === row.title) titleOverrides.delete(key);

    return {
      scope,
      agentId: row.agentId,
      conversationId: row.conversationId,
      generation,
      title: titleOverrides.get(key) ?? row.title,
      pinned: row.pinned,
      ...(row.activityAt === undefined ? {} : { activityAt: row.activityAt }),
      legacy: row.conversationId === PRIMARY_CONVERSATION_ID,
    };
  }

  /** @param scope the current domain @returns the live facts of its rows, by conversation id */
  function liveIndex(scope: WorkspaceConversationScope): Map<string, ConversationLiveRow> {
    const index = new Map<string, ConversationLiveRow>();
    const source = options.live;

    if (source === undefined) return index;

    for (const row of source.rows()) {
      if (row.agentId !== scope.agentId) continue;

      index.set(row.conversationId, row);
    }

    return index;
  }

  /** @param row a conversation row @returns the label drawn for it */
  function labelOf(row: ConversationTreeRow): string {
    if (row.title !== null && row.title !== "") return row.title;

    return row.legacy ? t("page.frame.conversations.primary") : row.conversationId;
  }

  /**
   * Render one conversation row.
   *
   * @param id the element id
   * @param row the row
   * @param live the row's live facts, when a source publishes any
   * @returns the specification the reconciliation draws
   */
  function rowSpec(
    id: string,
    row: ConversationTreeRow,
    live: ConversationLiveRow | undefined,
  ): ItemSpec {
    const label = labelOf(row);
    const relative = formatRelativeTime(row.activityAt, now(), locale);
    const unread = live?.unread;
    const streaming = live?.streaming === true;
    const parts: string[] = [];

    if (relative !== null) parts.push(relative);
    if (unread !== undefined && unread > 0) parts.push(`${unread} ${t("page.workspace.unread")}`);
    if (streaming) parts.push(t("page.workspace.active"));

    return {
      id,
      label,
      ...(parts.length === 0 ? {} : { description: parts.join(" · ") }),
      tooltip: row.legacy ? `${label}\n${LEGACY_EXPLANATION}` : label,
      contextValue: row.pinned ? CONTEXT_CONVERSATION_PINNED : CONTEXT_CONVERSATION,
      command: {
        command: COMMAND_OPEN_CONVERSATION,
        title: label,
        arguments: [openRequest(row)],
      },
      ...(streaming ? { icon: "sync~spin" } : row.pinned ? { icon: "pin" } : {}),
    };
  }

  /** @param row a conversation row @returns what the open command is asked for */
  function openRequest(row: ConversationTreeRow): ConversationOpenRequest {
    return {
      home: row.scope.home,
      agentId: row.agentId,
      conversationId: row.conversationId,
      ...(row.title === null ? {} : { title: row.title }),
      ...(row.pinned ? { pinned: true } : {}),
    };
  }

  /** @param id an element id @param label the row's sentence @returns a command-less row */
  function noticeSpec(
    id: string,
    label: string,
    extra: {
      readonly description?: string;
      readonly tooltip?: string;
      readonly command?: vscode.Command;
    } = {},
  ): ItemSpec {
    return {
      id,
      label,
      tooltip: extra.tooltip ?? label,
      ...(extra.description === undefined ? {} : { description: extra.description }),
      ...(extra.command === undefined ? {} : { command: extra.command }),
    };
  }

  /**
   * Translate a reason key another module injected.
   *
   * The key is a catalogue key, not a sentence, so it must be translated here --
   * but a catalogue that does not carry it yet must not put a raw identifier on
   * screen, which is why an unknown key renders nothing at all.
   *
   * @param key the injected key, or `null`
   * @returns the sentence, or `undefined` when this build cannot say it
   */
  function translatedReason(key: string | null): string | undefined {
    if (key === null || key.trim() === "") return undefined;

    try {
      return t(key as MessageKey);
    } catch {
      log("CONVERSATION_TREE_REASON_UNTRANSLATED", { key });

      return undefined;
    }
  }

  /**
   * Build every element the view should show, in order.
   *
   * @returns the specifications and the row behind each conversation element
   */
  function buildSpecs(): {
    readonly specs: readonly ItemSpec[];
    readonly rows: Map<string, ConversationTreeRow>;
  } {
    const specs: ItemSpec[] = [];
    const rows = new Map<string, ConversationTreeRow>();
    const state = options.navigation.state();
    const connection = liveConnection();
    const agentId = options.selection.snapshot().scope.agentId;

    if (connection !== null && connection.phase !== "connected") {
      specs.push(
        noticeSpec(NOTICE_CONNECTION, t("page.workspace.sidebar.unavailable"), {
          ...(connection.detail === undefined ? {} : { description: connection.detail }),
          command: { command: COMMAND_RECONNECT, title: t("page.workspace.sidebar.unavailable") },
        }),
      );
    }

    const scope = state.scope;

    if (agentId === null || agentId.trim() === "" || scope === null) {
      specs.push(noticeSpec(NOTICE_AGENT, t("page.workspace.agentSelect")));

      return { specs, rows };
    }

    const live = liveIndex(scope);
    const visible = visibleRows(scope, state);

    for (const row of visible.rows) {
      const id = ROW_ID_PREFIX + conversationRowId(row.scope, row.conversationId);

      rows.set(id, row);
      specs.push(rowSpec(id, row, live.get(row.conversationId)));
    }

    if (state.status === "failed") {
      const reason = state.error;

      specs.push(
        noticeSpec(NOTICE_FAILED, t("page.frame.conversations.retry"), {
          ...(reason === null || reason === "" ? {} : { description: reason, tooltip: reason }),
          command: {
            command: LOAD_CONVERSATIONS,
            title: t("page.frame.conversations.retry"),
            arguments: ["retry"],
          },
        }),
      );
    } else if (state.status === "loading" && state.rows.length === 0) {
      specs.push(noticeSpec(NOTICE_LOADING, t("page.frame.conversations.loading")));
    } else if (
      state.searchRequired ||
      visible.truncated ||
      (visible.rows.length === WORKSPACE_CONVERSATION_ROW_LIMIT && state.hasMore)
    ) {
      // Both pagination and the pinned tree use the same search explanation.
      const reason = translatedReason(state.searchReasonKey ?? options.searchReasonKey ?? null);

      specs.push(
        noticeSpec(NOTICE_SEARCH, t("page.workspace.search"), {
          ...(reason === undefined ? {} : { description: reason, tooltip: reason }),
        }),
      );
    } else if (state.status === "ready" && state.rows.length === 0) {
      specs.push(noticeSpec(NOTICE_EMPTY, t("page.frame.conversations.empty")));
    } else if (state.hasMore) {
      specs.push(
        noticeSpec(NOTICE_MORE, t("page.frame.conversations.more"), {
          command: {
            command: LOAD_CONVERSATIONS,
            title: t("page.frame.conversations.more"),
            arguments: ["more"],
          },
        }),
      );
    }

    return { specs, rows };
  }

  /**
   * Render one specification into a cached item.
   *
   * A field the specification does not state is removed rather than set to
   * `undefined`, so a row that stops streaming also loses its icon.
   *
   * @param item the cached item
   * @param spec what the row now says
   */
  function renderItem(item: vscode.TreeItem, spec: ItemSpec): void {
    item.label = spec.label;

    if (spec.description === undefined) delete item.description;
    else item.description = spec.description;

    item.tooltip = spec.tooltip;

    if (spec.contextValue === undefined) delete item.contextValue;
    else item.contextValue = spec.contextValue;

    if (spec.command === undefined) delete item.command;
    else item.command = spec.command;

    if (spec.icon === undefined) delete item.iconPath;
    else item.iconPath = new vscode.ThemeIcon(spec.icon);
  }

  /**
   * Reconcile the cached items with the state.
   *
   * The element list is compared first: a difference in which ids exist or in
   * their order is a structure change and fires the root event once. Otherwise
   * only the rows whose rendered content changed fire, one event per row.
   */
  function rebuild(): void {
    if (disposed) return;

    const state = options.navigation.state();
    const key =
      state.scope === null ? null : JSON.stringify([state.scope.home, state.scope.agentId]);

    if (key !== domainKey) {
      // Another domain's pins and proved titles are not this list's readings.
      domainKey = key;
      pinnedRows = [];
      titleOverrides.clear();
    }

    const { specs, rows } = buildSpecs();

    rowsById = rows;

    const ids = specs.map((spec) => spec.id);
    const structural = ids.length !== order.length || ids.some((id, index) => id !== order[index]);
    const present = new Set(ids);

    for (const id of [...items.keys()]) {
      if (present.has(id)) continue;

      items.delete(id);
      signatures.delete(id);
    }

    const changed: vscode.TreeItem[] = [];

    for (const spec of specs) {
      let item = items.get(spec.id);

      if (item === undefined) {
        item = new vscode.TreeItem(spec.label, vscode.TreeItemCollapsibleState.None);
        item.id = spec.id;
        items.set(spec.id, item);
      }

      renderItem(item, spec);

      const signature = JSON.stringify(spec);

      if (!structural && signatures.get(spec.id) !== signature) changed.push(item);

      signatures.set(spec.id, signature);
    }

    order = ids;

    if (structural) {
      changes.fire(undefined);

      return;
    }

    for (const item of changed) changes.fire(item);
  }

  /** @returns every element, in view order */
  function children(): vscode.TreeItem[] {
    const listed: vscode.TreeItem[] = [];

    for (const id of order) {
      const item = items.get(id);

      if (item !== undefined) listed.push(item);
    }

    return listed;
  }

  const provider: vscode.TreeDataProvider<vscode.TreeItem> = {
    onDidChangeTreeData: changes.event,
    getTreeItem: (element: vscode.TreeItem): vscode.TreeItem => element,
    getChildren: (element?: vscode.TreeItem): vscode.TreeItem[] =>
      element === undefined ? children() : [],
  };

  /**
   * Resolve the row a command was invoked on.
   *
   * A context-menu command receives the tree item, so the argument's `id` is the
   * row's element id. A row that is no longer on screen resolves to `null`.
   *
   * @param argument whatever the command was invoked with
   * @returns the row, or `null` when it names no row this view still draws
   */
  function rowOf(argument: unknown): ConversationTreeRow | null {
    if (argument === null || typeof argument !== "object") return null;

    const id = (argument as { readonly id?: unknown }).id;

    if (typeof id !== "string" || !id.startsWith(ROW_ID_PREFIX)) return null;

    return rowsById.get(id) ?? null;
  }

  /**
   * Show the title a rename proved.
   *
   * @param row the row the verb ran on
   * @param title the title the engine read back
   */
  function applyTitle(row: ConversationTreeRow, title: string): void {
    titleOverrides.set(conversationRowId(row.scope, row.conversationId), title);
    rebuild();
  }

  const loadCommand = vscode.commands.registerCommand(LOAD_CONVERSATIONS, (mode?: unknown) =>
    mode === "more" ? loadMore() : refresh(),
  );

  const view = vscode.window.createTreeView(VIEW_LAUNCHER, { treeDataProvider: provider });

  const visibility = view.onDidChangeVisibility(() => {
    // A list first shown after the scope settled still has to read its first
    // page; an idle navigation is the one state that has never answered.
    if (view.visible && options.navigation.state().status === "idle") void refresh();
  });

  const offNavigation = options.navigation.subscribe(() => {
    if (disposed) return;

    rebuild();
    void resolvePins();
  });

  const offSelection = options.selection.subscribe(() => {
    if (!disposed) rebuild();
  });

  const offPins = options.pins.subscribe(() => {
    if (!disposed) void resolvePins();
  });

  const offLive = options.live?.subscribe(() => {
    if (!disposed) rebuild();
  });

  const offConnection = options.onConnectionChanged?.(() => {
    if (!disposed) rebuild();
  });

  rebuild();

  if (options.navigation.state().status === "idle") void refresh();

  function dispose(): void {
    if (disposed) return;

    disposed = true;

    offConnection?.();
    offLive?.();
    offSelection();
    offPins();
    offNavigation();
    visibility.dispose();
    view.dispose();
    loadCommand.dispose();
    changes.dispose();
  }

  return { provider, rowOf, applyTitle, disposables: [{ dispose }] };
}
