/**
 * The workspace's commands and the entries it offers.
 *
 * One module, because the command palette, the sidebar, the native tree and a
 * page's own request must agree on three things: which command ids exist, what
 * each one accepts, and which page entries this build can actually draw. A
 * command registered in one file and an entry drawn from a second list is how a
 * row ends up opening the wrong page, or a reason gets written twice.
 *
 * The signed commands
 *   `haruyuki.openConversation`, `haruyuki.newConversation`,
 *   `haruyuki.reconnect` and `haruyuki.openPage`. The first opens one
 *   conversation identified by its home, owner and id, or -- with no argument,
 *   as the palette calls it -- asks the injected normal-open seam to focus the
 *   current conversation or pick one under the current agent. The second creates
 *   (or reuses) that agent's conversation and opens it; the third asks the engine
 *   connection to come up again; the last opens a page or draws its picker.
 *   `haruyuki.openPanel`, `haruyuki.openPanelBeside` and
 *   `haruyuki.openSettings` keep working with their old meaning, because a
 *   keybinding, the status bar and the launcher row already point at them;
 *   `openPanel` forwards to the same normal-open entry once that seam exists.
 *
 * Why opening is one rule rather than one per command
 *   A normal open reveals the panel that already shows the target and creates one
 *   only when none exists -- the panel host owns that rule, and every command
 *   here hands it the same names. A second view of one conversation is therefore
 *   only possible through an explicit editor group (the request's `column`): a
 *   caller that names no column can never make the shell show the same
 *   conversation twice. The native tree converts its own `ViewColumn` values
 *   into that column at call time; a sentinel is not a column and is refused.
 *
 * Why a conversation row names its home
 *   Conversation ids are only meaningful inside one engine home and one agent. A
 *   row read before the home changed and opened afterwards would show one
 *   engine's conversation under another engine's tab -- and an id such as the
 *   agent-direct `default` exists in every home, so the wrong one would look
 *   right. The command therefore compares the row's home with the live
 *   connection's canonical home and refuses a mismatch with its own explanation
 *   instead of guessing.
 *
 * Why the creation, normal-open and reconnect work is injected
 *   All three read the current agent, the adopted engine home and the live
 *   connection generation -- state this command layer does not own. The shell
 *   hands in three narrow functions and, optionally, the announcement of a
 *   confirmed create; this module validates the arguments, calls them, and turns
 *   their answers into the same log lines and unavailable-reason reports every
 *   other entry uses. A build without them says so instead of opening the wrong
 *   conversation.
 *
 * Why the page entries live here
 *   The sidebar provider draws the rows, the page command refuses the unavailable
 *   ones, and the conversation listing shows a search offer past its row limit.
 *   All three need the same ids, names and reason keys. {@link workspacePageEntries}
 *   is that one table, and {@link PAGE_UNAVAILABLE_REASONS} is the one place the
 *   reason objects are built, so a sentence cannot exist twice.
 */

import * as vscode from "vscode";

import type { MessageKey, PageId } from "@haruyuki/ui";

import {
  COMMAND_NEW_CONVERSATION,
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_PAGE,
  COMMAND_OPEN_PANEL,
  COMMAND_OPEN_PANEL_BESIDE,
  COMMAND_OPEN_SETTINGS,
  COMMAND_RECONNECT,
} from "../shared/channels.js";
import {
  CONTEXT_PAGE_DECLARATION,
  DREAM_PAGE_DECLARATION,
  MEMORY_PAGE_DECLARATION,
  SCHEDULE_PAGE_DECLARATION,
  SEARCH_PAGE_DECLARATION,
  TOPICS_PAGE_DECLARATION,
} from "../shared/panel-pages.js";
import { APP_VERSION } from "../shared/version.js";
import type {
  WorkspaceSidebarEntryAvailability,
  WorkspaceSidebarPageEntry,
} from "../shared/workspace-sidebar.js";
import {
  createOpenPageHandler,
  type OpenPageEntry,
  type UnavailableReason,
} from "./open-page-command.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import type { ShellLog } from "./log.js";

/**
 * The published page entry and its availability, re-exported.
 *
 * The types are the sidebar's own, frozen in the shared protocol module: the
 * provider and this command layer read one declaration, so an entry shape cannot
 * drift between the table that draws it and the command that opens it.
 */
export type { WorkspaceSidebarEntryAvailability, WorkspaceSidebarPageEntry };

/** The available arm of a published entry, for the guard below. */
type AvailableSidebarPageEntry = Extract<
  WorkspaceSidebarPageEntry,
  { availability: { status: "available" } }
>;

/**
 * The reasons the entries this build cannot draw carry.
 *
 * One object per feature, built once. Every page row in the table below is
 * drawable now, so no sidebar row carries a reason; the sentences remain the one
 * source for a surface that still keeps an entry it cannot open -- the
 * conversation listing's search offer reads the search sentence past its row
 * limit, and a build that injects its own table refuses through the same object.
 * One object per feature is what stops two surfaces printing two sentences for
 * one missing capability.
 */
export const PAGE_UNAVAILABLE_REASONS = Object.freeze({
  search: Object.freeze({
    code: "PAGE_SEARCH_UNAVAILABLE",
    reasonKey: "page.search.unavailable",
  }),
  schedule: Object.freeze({
    code: "PAGE_SCHEDULE_UNAVAILABLE",
    reasonKey: "page.schedule.unavailable",
  }),
} satisfies Record<string, UnavailableReason>);

/**
 * The reasons a conversation action reports when it cannot proceed.
 *
 * The home reasons live here rather than in the page table because a conversation
 * row is not a page entry: the row exists, it just belongs to another home.
 */
export const CONVERSATION_ACTION_REASONS = Object.freeze({
  reconnectFailed: Object.freeze({
    code: "WORKSPACE_RECONNECT_FAILED",
    reasonKey: "page.workspace.sidebar.reconnectFailed",
  }),
  /** The row names an engine home that is no longer the connected one. */
  homeChanged: Object.freeze({
    code: "CONVERSATION_HOME_CHANGED",
    reasonKey: "page.conversation.homeChanged",
  }),
  /** The row names a home, and this build cannot read the connected one. */
  homeUnconfirmed: Object.freeze({
    code: "CONVERSATION_HOME_UNCONFIRMED",
    reasonKey: "page.conversation.homeUnconfirmed",
  }),
} satisfies Record<string, UnavailableReason>);

/**
 * The reason one unavailable entry reports.
 *
 * The single reading of {@link PAGE_UNAVAILABLE_REASONS}, for a caller that has
 * an id rather than a literal -- the search offer in the conversation listing is
 * the one that matters: it must draw the same sentence a row for that missing
 * feature would.
 *
 * @param pageId the entry id
 * @returns its reason, or `undefined` when the id names no unavailable entry
 */
export function pageUnavailableReason(pageId: string): UnavailableReason | undefined {
  if (pageId === "search" || pageId === "schedule") {
    return PAGE_UNAVAILABLE_REASONS[pageId];
  }

  return undefined;
}

/**
 * The entries the workspace draws.
 *
 * The header row is the conversation; the context, settings, search, schedule,
 * memory, topics and dream rows are page entries, each opening the shared body
 * its page declaration names through the one page command. Nothing here is an
 * external action or an unavailable placeholder: this build registers a body for
 * every declared domain page, so a page it cannot draw has no row at all. A tab
 * can still come back from a reload because restore reads the panel's registry
 * rather than this table.
 */
const WORKSPACE_PAGE_ENTRIES: readonly WorkspaceSidebarPageEntry[] = Object.freeze([
  {
    id: "conversation",
    titleKey: "page.conversation.title",
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PANEL },
    kind: "page",
  },
  {
    id: "context",
    titleKey: CONTEXT_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [CONTEXT_PAGE_DECLARATION.id] },
    kind: "page",
  },
  {
    id: "search",
    titleKey: SEARCH_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [SEARCH_PAGE_DECLARATION.id] },
    kind: "page",
  },
  {
    id: "schedule",
    titleKey: SCHEDULE_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [SCHEDULE_PAGE_DECLARATION.id] },
    kind: "page",
  },
  {
    id: "settings",
    titleKey: "page.settings.title",
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_SETTINGS },
    kind: "page",
  },
  {
    id: "memory",
    titleKey: MEMORY_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [MEMORY_PAGE_DECLARATION.id] },
    kind: "page",
  },
  {
    id: "topics",
    titleKey: TOPICS_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [TOPICS_PAGE_DECLARATION.id] },
    kind: "page",
  },
  {
    id: "dream",
    titleKey: DREAM_PAGE_DECLARATION.titleKey,
    availability: { status: "available" },
    command: { command: COMMAND_OPEN_PAGE, arguments: [DREAM_PAGE_DECLARATION.id] },
    kind: "page",
  },
] satisfies readonly WorkspaceSidebarPageEntry[]);

/**
 * The page entries this shell offers.
 *
 * The table is frozen and nothing here mutates it, so the sidebar provider and a
 * test can hold the same value.
 *
 * @returns the one table of entries
 */
export function workspacePageEntries(): readonly WorkspaceSidebarPageEntry[] {
  return WORKSPACE_PAGE_ENTRIES;
}

/** The connected engine, as far as a conversation row is checked against it. */
export interface WorkspaceConnectionFact {
  /** The canonical home the running child serves. */
  readonly home: string;
}

/** The page opener this layer needs, in the vocabulary of the panel host. */
export interface WorkspacePanelOpener {
  /** Create the default page's panel, or reveal it when it already exists. */
  open(): void;
  /**
   * Create one page instance, or reveal it when it already exists.
   *
   * @param pageId the page to show
   * @param params the instance; an explicit target opens a second view
   * @param column the editor group a second view was explicitly asked for
   * @param home the engine home the instance belongs to, when the caller named one
   */
  openInstance?(
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
    column?: number,
    home?: string,
  ): void;
  /** The selected conversation in the front conversation panel, when there is one. */
  activeConversation?(): Readonly<Record<string, unknown>> | undefined;
}

/** One conversation this shell can vouch for, with the home it belongs to. */
export interface WorkspaceConversationScope {
  /** The engine home the panel was opened under. */
  readonly home: string;
  /** The engine owner. */
  readonly agentId: string;
  /** The conversation id inside that owner. */
  readonly conversationId: string;
}

/** One conversation a command may open. */
export interface WorkspaceConversationTarget {
  /** The engine home the row was read from, when the caller knows it. */
  readonly home?: string;
  /** The engine owner. */
  readonly agentId: string;
  /** The conversation id inside that owner. */
  readonly conversationId: string;
  /** A title for the tab, when the caller has one. */
  readonly title?: string;
}

/** One open request: the target, and the column when the caller asked for one. */
export interface WorkspaceConversationRequest extends WorkspaceConversationTarget {
  /** Whether the row was pinned; carried for callers, not read here. */
  readonly pinned?: boolean;
  /** The explicit editor group; the only way to open a second view of one conversation. */
  readonly column?: number;
}

/**
 * What the palette's no-argument normal open resolved to.
 *
 * `handled` is the quiet ending: the reader dismissed the picker, an empty agent
 * opened the existing settings wizard, or a failure entry answered for itself.
 * The command stops without a reason and without a popup.
 */
export type WorkspaceNormalOpenResult =
  | { readonly kind: "opened"; readonly target: WorkspaceConversationTarget }
  | { readonly kind: "handled" }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason };

/** What one creation attempt did. */
export type WorkspaceCreationResult =
  | { readonly kind: "created"; readonly target: WorkspaceConversationTarget }
  | { readonly kind: "handled" }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason };

/** What one reconnect attempt did. */
export type WorkspaceReconnectResult =
  | { readonly kind: "connected" }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason };

/**
 * The work this command layer does not own.
 *
 * Injected because every function reads the current agent, the adopted engine
 * home or the live connection generation. The shell that knows those supplies
 * them; a build without them reports itself unwired instead of opening a
 * conversation that may belong to another agent.
 */
export interface WorkspaceConversationSeams {
  /** Create or reuse the current agent's conversation. */
  readonly create: () => Promise<WorkspaceCreationResult>;
  /**
   * Announce that the creation seam confirmed a conversation.
   *
   * Called only for a `created` answer, after the engine accepted the write and
   * before the panel opens: the scope's native list was read before the row
   * existed and has to re-read it. A failure here is logged, never turned into
   * a refusal -- the conversation exists whether or not the list caught up.
   */
  readonly created?: (target: WorkspaceConversationTarget) => void | Promise<void>;
  /** Ask the engine connection to come up again. */
  readonly reconnect: () => Promise<WorkspaceReconnectResult>;
  /**
   * Resolve the palette's no-argument open: focus the current conversation or
   * pick one under the current agent. Optional, because a build without a
   * workspace surface has nothing to pick from.
   */
  readonly normalOpen?: () => Promise<WorkspaceNormalOpenResult>;
}

/** What one command call did, for a caller that wants to branch on it. */
export type WorkspaceCommandOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "opened"; readonly target: WorkspaceConversationTarget }
  | { readonly kind: "unavailable"; readonly reason: UnavailableReason }
  | { readonly kind: "refused"; readonly code: string };

/** What the shell hands the command layer. */
export interface WorkspaceCommandOptions {
  /** `vscode.env.language`, exactly as the editor spells it. */
  readonly locale: string;
  /**
   * The installed panel opener.
   *
   * A function rather than the opener itself: activation registers the commands
   * before anything opens a panel, and the shell installs -- or removes -- the
   * opener later. Reading it at call time is what keeps a command from holding a
   * stale handle across a deactivation.
   */
  readonly panel: () => WorkspacePanelOpener | undefined;
  /**
   * The connected engine, read when a conversation row names a home.
   *
   * Optional so a build with no workspace surface can leave it out; a row that
   * names a home cannot be confirmed then, and is refused rather than guessed at.
   */
  readonly connection?: () => WorkspaceConnectionFact | undefined;
  /** The creation, normal-open and reconnect work; absent when this build cannot do them. */
  readonly conversations?: WorkspaceConversationSeams;
  /** Diagnostic sink for every refusal and failure. */
  readonly log?: ShellLog;
  /** Reports one entry's reason to the reader, when a notified reason is wanted. */
  readonly unavailable?: (reason: UnavailableReason) => void;
  /** The entries this build offers; defaults to {@link workspacePageEntries}. */
  readonly pages?: readonly WorkspaceSidebarPageEntry[];
  /** The recent conversation this window can vouch for, when there is one. */
  readonly recentConversation?: () => WorkspaceConversationScope | null;
}

/** What the shell keeps from this module. */
export interface WorkspaceCommands {
  /** Everything the caller must dispose with the activation. */
  readonly disposables: readonly vscode.Disposable[];
  /** Open one conversation, or resolve the palette's no-argument open. */
  readonly openConversation: (requested?: unknown) => Promise<WorkspaceCommandOutcome>;
  /** Create (or reuse) a conversation and open it. */
  readonly newConversation: (requested?: unknown) => Promise<WorkspaceCommandOutcome>;
  /** Ask the engine connection to come up again. */
  readonly reconnect: (requested?: unknown) => Promise<WorkspaceCommandOutcome>;
  /** Open one page, or draw the page picker. */
  readonly openPage: (requested?: unknown) => Promise<void>;
  /** Open the conversation panel, or reveal it; forwards to normal open when wired. */
  readonly openPanel: () => void;
  /** Open a second view of the conversation in a new editor group. */
  readonly openPanelBeside: () => Promise<void>;
  /** Open the settings page, or reveal it. */
  readonly openSettings: () => void;
}

/** The conversation page, as the panel host names it. */
const CONVERSATION_PAGE_ID: PageId = "conversation";

/** The settings page, as the panel host names it. */
const SETTINGS_PAGE_ID: PageId = "settings";

/**
 * The split a second conversation panel asks for.
 *
 * The page's own vocabulary: `split` marks the second view and `splitOf` gives it
 * the stable name that keeps the instance key the same across reopenings. A plain
 * open without it would reveal the first panel instead of creating the second.
 */
const BESIDE_SPLIT = { split: true, splitOf: "right" } as const;

/**
 * Read one untrusted argument as an open request.
 *
 * A conversation is addressed by both halves or not at all: a missing owner would
 * let the page follow whatever agent the window happens to serve, which is a
 * different conversation. The optional column must be a real group number; the
 * editor's `ViewColumn` sentinels are not columns, and passing one through would
 * open the panel somewhere the caller did not ask for.
 *
 * @param raw whatever the command was invoked with
 * @returns the request, or `null` when the value is not one
 */
function readConversationRequest(raw: unknown): WorkspaceConversationRequest | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as {
    readonly home?: unknown;
    readonly agentId?: unknown;
    readonly conversationId?: unknown;
    readonly title?: unknown;
    readonly pinned?: unknown;
    readonly column?: unknown;
  };

  const { agentId, conversationId, home, title, pinned, column } = record;

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (home !== undefined && (typeof home !== "string" || home === "")) return null;
  if (title !== undefined && typeof title !== "string") return null;
  if (pinned !== undefined && typeof pinned !== "boolean") return null;

  if (
    column !== undefined &&
    (typeof column !== "number" || !Number.isSafeInteger(column) || column < 1)
  ) {
    return null;
  }

  return {
    ...(home === undefined ? {} : { home }),
    agentId,
    conversationId,
    ...(title === undefined || title === "" ? {} : { title }),
    ...(pinned === undefined ? {} : { pinned }),
    ...(column === undefined ? {} : { column }),
  };
}

/**
 * Whether one entry is available.
 *
 * The published union discriminates on `availability.status`; this guard names
 * the check once instead of repeating it at each use.
 *
 * @param entry the entry to narrow
 * @returns whether the entry carries the command a click runs
 */
function isAvailableEntry(entry: WorkspaceSidebarPageEntry): entry is AvailableSidebarPageEntry {
  return entry.availability.status === "available";
}

/**
 * Build the page table the page command reads from the entry table.
 *
 * The available half stays typed by catalogue id and catalogue key, because that
 * is what the panel can draw; the unavailable half carries the reason object the
 * refusal reports.
 *
 * @param entries the workspace entries
 * @returns the rows the page command offers or refuses
 */
function openPageEntriesOf(
  entries: readonly WorkspaceSidebarPageEntry[],
): readonly OpenPageEntry[] {
  return entries.map((entry): OpenPageEntry => {
    if (isAvailableEntry(entry)) {
      // The published type widens both fields to strings because it is also a
      // wire shape. This shell publishes only catalogue pages as available -- the
      // table below is the one place that decides it -- so the two casts restate
      // that construction rule rather than re-validate it per call.
      return {
        id: entry.id as PageId,
        titleKey: entry.titleKey as MessageKey,
        available: true,
      };
    }

    return {
      id: entry.id,
      titleKey: entry.titleKey,
      available: false,
      reason: { code: entry.availability.reasonCode, reasonKey: entry.availability.reasonKey },
    };
  });
}

/**
 * Create the workspace command surface.
 *
 * @param options the locale, the late-bound panel opener, the conversation seams
 *   and the diagnostic sink
 * @returns the command handle and the disposables that own its registrations
 */
export function createWorkspaceCommands(options: WorkspaceCommandOptions): WorkspaceCommands {
  const log = options.log;
  const pages = options.pages ?? workspacePageEntries();

  /** The opener installed right now, if any. */
  function opener(): WorkspacePanelOpener | undefined {
    return options.panel();
  }

  /**
   * Open the conversation panel.
   *
   * The compatibility entry: the status bar, the launcher row and the palette all
   * already point here. Once the normal-open seam is installed this forwards to
   * the same entry the palette uses, so the old id cannot drift from the new
   * behaviour; without the seam it keeps the old "show the conversation" call.
   */
  function openPanel(): void {
    // Logged before the seam: when the opener is missing this line is the only
    // thing that tells the user the click was received.
    log?.event("PANEL_OPEN_REQUESTED", { appVersion: APP_VERSION });

    if (options.conversations?.normalOpen !== undefined) {
      void openConversation(undefined);

      return;
    }

    const panel = opener();

    if (panel === undefined) {
      log?.write(
        "the panel is not wired in this build: no panel opener is installed, so the command did nothing",
      );

      return;
    }

    try {
      panel.open();
    } catch (error) {
      log?.failure("PANEL_OPEN_FAILED", error);
    }
  }

  /**
   * The params one page is opened with, with the context row's conversation.
   *
   * The context page reads a conversation without being handed one, so the row
   * supplies the one the reader is looking at; with none vouched for the params
   * name none and the page draws only what it can state without one. The home check
   * lives here, not in the seam: another home, or no confirmed connection, would
   * open the page under a conversation this window is not showing, and a command
   * that named a conversation keeps it.
   *
   * @param pageId the page being opened
   * @param params the params the caller supplied
   * @returns the params to open with
   */
  function pageParamsOf(
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
  ): Readonly<Record<string, unknown>> {
    if (pageId !== CONTEXT_PAGE_DECLARATION.id) return params;
    if (params["conversationId"] !== undefined) return params;

    const scope = options.recentConversation?.();
    const connection = options.connection?.();

    if (scope === undefined || scope === null || connection === undefined) return params;
    if (canonicalHomeKey(scope.home) !== canonicalHomeKey(connection.home)) return params;

    log?.event("PANEL_CONTEXT_SCOPED", {});

    return { ...params, agentId: scope.agentId, conversationId: scope.conversationId };
  }

  /**
   * Open one page through the late-bound opener.
   *
   * @param pageId the page to show
   * @param params the instance and the place inside it
   */
  function openPageThrough(pageId: PageId, params: Readonly<Record<string, unknown>>): void {
    log?.event("PANEL_PAGE_REQUESTED", { page: pageId, appVersion: APP_VERSION });

    const panel = opener();

    if (panel?.openInstance === undefined) {
      log?.write(
        "the page is not wired in this build: no instance-aware panel opener is installed, so the command did nothing",
      );

      return;
    }

    try {
      panel.openInstance(pageId, pageParamsOf(pageId, params));
    } catch (error) {
      log?.failure("PANEL_OPEN_FAILED", error);
    }
  }

  /**
   * Open one conversation, revealing the panel that already shows it.
   *
   * The row's home is checked against the live connection before anything opens:
   * an id such as the agent-direct `default` exists in every home, so opening a
   * stale row would show another engine's conversation under a name that looks
   * right. A home that cannot be confirmed is refused for the same reason.
   *
   * @param target the conversation to show
   * @param column the explicit editor group, when the caller asked for a second view
   * @returns what the call did
   */
  function openConversationTarget(
    target: WorkspaceConversationTarget,
    column?: number,
  ): WorkspaceCommandOutcome {
    let home = target.home;

    if (home !== undefined) {
      const connection = options.connection?.();

      if (connection === undefined) {
        log?.event("OPEN_CONVERSATION_REFUSED", { reason: "unconfirmed-home" });
        options.unavailable?.(CONVERSATION_ACTION_REASONS.homeUnconfirmed);

        return { kind: "refused", code: "UNCONFIRMED_HOME" };
      }

      const wanted = canonicalHomeKey(home);

      if (wanted !== canonicalHomeKey(connection.home)) {
        log?.event("OPEN_CONVERSATION_STALE_HOME", {});
        options.unavailable?.(CONVERSATION_ACTION_REASONS.homeChanged);

        return { kind: "refused", code: "STALE_HOME" };
      }

      home = wanted;
    }

    const panel = opener();

    if (panel?.openInstance === undefined) {
      log?.write(
        "the conversation is not wired in this build: no instance-aware panel opener is installed, so the command did nothing",
      );

      return { kind: "refused", code: "UNWIRED" };
    }

    const params: Record<string, unknown> = {
      agentId: target.agentId,
      conversationId: target.conversationId,
    };

    if (target.title !== undefined) params["title"] = target.title;

    try {
      panel.openInstance(CONVERSATION_PAGE_ID, params, column, home);

      return { kind: "opened", target };
    } catch (error) {
      log?.failure("PANEL_OPEN_FAILED", error);

      return { kind: "refused", code: "FAILED" };
    }
  }

  /**
   * Open one conversation named by a command argument, or resolve the palette's
   * no-argument open through the injected seam.
   *
   * A second view needs the explicit column: without one the panel host reveals
   * the tab already showing that conversation, which is what "open" means.
   *
   * @param requested whatever the command was invoked with
   * @returns what the call did
   */
  async function openConversation(requested?: unknown): Promise<WorkspaceCommandOutcome> {
    log?.event("OPEN_CONVERSATION_REQUESTED", { appVersion: APP_VERSION });

    if (requested === undefined) {
      const normalOpen = options.conversations?.normalOpen;

      if (normalOpen === undefined) {
        log?.write(
          "the conversation cannot open in this build: no normal-open seam is installed, so the command did nothing",
        );

        return { kind: "refused", code: "UNWIRED" };
      }

      let resolved: WorkspaceNormalOpenResult;

      try {
        resolved = await normalOpen();
      } catch (error) {
        log?.failure("OPEN_CONVERSATION_FAILED", error);

        return { kind: "refused", code: "FAILED" };
      }

      if (resolved.kind === "handled") {
        // The user cancelled the picker, an empty agent opened the settings
        // wizard, or the failure entry did its own job. The request is over, and
        // it ended the way the reader chose: nothing to report, no popup.
        return { kind: "done" };
      }

      if (resolved.kind === "unavailable") {
        log?.event("OPEN_CONVERSATION_UNAVAILABLE", { reason: resolved.reason.code });
        options.unavailable?.(resolved.reason);

        return { kind: "unavailable", reason: resolved.reason };
      }

      return openConversationTarget(resolved.target);
    }

    const request = readConversationRequest(requested);

    if (request === null) {
      log?.event("OPEN_CONVERSATION_REFUSED", { reason: "invalid-argument" });

      return { kind: "refused", code: "INVALID_ARGUMENT" };
    }

    return openConversationTarget(request, request.column);
  }

  /**
   * Create or reuse the current agent's conversation and open it.
   *
   * @param requested whatever the command was invoked with
   * @returns what the call did
   */
  async function newConversation(requested?: unknown): Promise<WorkspaceCommandOutcome> {
    log?.event("NEW_CONVERSATION_REQUESTED", { appVersion: APP_VERSION });

    // The command takes no argument: the agent to create for is the current one,
    // which this layer does not choose. An argument would name a different agent
    // without the caller saying so.
    if (requested !== undefined) {
      log?.event("NEW_CONVERSATION_REFUSED", { reason: "unexpected-argument" });

      return { kind: "refused", code: "UNEXPECTED_ARGUMENT" };
    }

    const create = options.conversations?.create;

    if (create === undefined) {
      log?.write(
        "the conversation cannot be created in this build: no creation seam is installed, so the command did nothing",
      );

      return { kind: "refused", code: "UNWIRED" };
    }

    let result: WorkspaceCreationResult;

    try {
      result = await create();
    } catch (error) {
      log?.failure("NEW_CONVERSATION_FAILED", error);

      return { kind: "refused", code: "FAILED" };
    }

    if (result.kind === "handled") return { kind: "done" };

    if (result.kind === "unavailable") {
      log?.event("NEW_CONVERSATION_UNAVAILABLE", { reason: result.reason.code });
      options.unavailable?.(result.reason);

      return { kind: "unavailable", reason: result.reason };
    }

    // The engine confirmed a conversation the loaded list predates. Re-read the
    // scope's list through the shell's seam so the native tree draws the row
    // without a visibility toggle or a reload; the create is already real, so a
    // failed refresh is logged rather than reported as a failed creation.
    if (options.conversations?.created !== undefined) {
      try {
        await options.conversations.created(result.target);
      } catch (error) {
        log?.failure("NEW_CONVERSATION_REFRESH_FAILED", error);
      }
    }

    // No group: a new request means "show me this conversation", and a second
    // view is only ever an explicit request.
    return openConversationTarget(result.target);
  }

  /**
   * Ask the engine connection to come up again.
   *
   * @param requested whatever the command was invoked with
   * @returns what the call did
   */
  async function reconnect(requested?: unknown): Promise<WorkspaceCommandOutcome> {
    log?.event("RECONNECT_REQUESTED", { appVersion: APP_VERSION });

    if (requested !== undefined) {
      log?.event("RECONNECT_REFUSED", { reason: "unexpected-argument" });

      return { kind: "refused", code: "UNEXPECTED_ARGUMENT" };
    }

    const reconnectSeam = options.conversations?.reconnect;

    if (reconnectSeam === undefined) {
      log?.write(
        "the engine cannot reconnect in this build: no reconnect seam is installed, so the command did nothing",
      );

      return { kind: "refused", code: "UNWIRED" };
    }

    let result: WorkspaceReconnectResult;

    try {
      result = await reconnectSeam();
    } catch (error) {
      log?.failure("RECONNECT_FAILED", error);

      return { kind: "refused", code: "FAILED" };
    }

    if (result.kind === "unavailable") {
      log?.event("RECONNECT_UNAVAILABLE", { reason: result.reason.code });
      options.unavailable?.(result.reason);

      return { kind: "unavailable", reason: result.reason };
    }

    return { kind: "done" };
  }

  /**
   * Open the settings page.
   *
   * The compatibility entry: the settings page has a command of its own, and the
   * page picker reaches the same page through {@link openPage}.
   */
  function openSettings(): void {
    log?.event("PANEL_SETTINGS_REQUESTED", { appVersion: APP_VERSION });

    const panel = opener();

    if (panel?.openInstance === undefined) {
      log?.write(
        "the settings panel is not wired in this build: no panel opener is installed, so the command did nothing",
      );

      return;
    }

    try {
      panel.openInstance(SETTINGS_PAGE_ID, {});
    } catch (error) {
      log?.failure("PANEL_OPEN_FAILED", error);
    }
  }

  /**
   * Open a second view of the conversation in a new editor group.
   *
   * The editor's own split command creates the column, and it is awaited before
   * the panel is asked for: opening first and splitting afterwards would create
   * the panel in the old group and then move the reader's focus away from it.
   */
  async function openPanelBeside(): Promise<void> {
    log?.event("PANEL_BESIDE_REQUESTED", { appVersion: APP_VERSION });

    const panel = opener();

    if (panel?.openInstance === undefined) {
      log?.write(
        "the panel cannot open beside itself in this build: no instance-aware panel opener is installed, so the command did nothing",
      );

      return;
    }

    try {
      const selected = panel.activeConversation?.();

      if (selected === undefined) {
        await vscode.commands.executeCommand("workbench.action.splitEditorRight");
        panel.openInstance(CONVERSATION_PAGE_ID, { ...BESIDE_SPLIT });
      } else {
        await vscode.commands.executeCommand("workbench.action.newGroupRight");
        panel.openInstance(
          CONVERSATION_PAGE_ID,
          { ...selected, ...BESIDE_SPLIT },
          vscode.window.tabGroups.activeTabGroup.viewColumn,
        );
      }
    } catch (error) {
      log?.failure("PANEL_BESIDE_FAILED", error);
    }
  }

  const openPage = createOpenPageHandler({
    locale: options.locale,
    pages: openPageEntriesOf(pages),
    open: (pageId, params) => {
      openPageThrough(pageId, params);
    },
    unavailable: (_pageId, reason) => {
      options.unavailable?.(reason);
    },
    ...(log === undefined ? {} : { log }),
  });

  const disposables: vscode.Disposable[] = [
    vscode.commands.registerCommand(COMMAND_OPEN_CONVERSATION, (requested?: unknown) => {
      return openConversation(requested);
    }),
    vscode.commands.registerCommand(COMMAND_NEW_CONVERSATION, (requested?: unknown) => {
      return newConversation(requested);
    }),
    vscode.commands.registerCommand(COMMAND_RECONNECT, (requested?: unknown) => {
      return reconnect(requested);
    }),
    vscode.commands.registerCommand(COMMAND_OPEN_PANEL, () => {
      openPanel();
    }),
    vscode.commands.registerCommand(COMMAND_OPEN_PANEL_BESIDE, () => {
      return openPanelBeside();
    }),
    vscode.commands.registerCommand(COMMAND_OPEN_SETTINGS, () => {
      openSettings();
    }),
    vscode.commands.registerCommand(COMMAND_OPEN_PAGE, openPage),
  ];

  return {
    disposables,
    openConversation,
    newConversation,
    reconnect,
    openPage,
    openPanel,
    openPanelBeside,
    openSettings,
  };
}
