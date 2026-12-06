/**
 * The workspace command surface: what it registers, what it opens, what it
 * refuses, and what the sidebar reads from it.
 *
 * The editor is doubled, not launched: two API members register the commands and
 * four create the panels, so a recording double is the whole fixture for the
 * command layer. The panel host itself is real. The last group of cases drives
 * the command table, through this module's open path, into `createPanelHost` and
 * asserts the document the editor would have shown -- a mocked opener would only
 * prove that a function was called, not that a panel exists and is revealed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PageId } from "@haruyuki/ui";

import type { UnavailableReason } from "../open-page-command.js";

/** One created panel, with what a case reads back from it. */
interface FakePanel {
  readonly viewType: string;
  readonly title: string;
  readonly showOptions: unknown;
  readonly options: Record<string, unknown>;
  readonly webview: {
    readonly cspSource: string;
    html: string;
    postMessage(message: unknown): void;
    asWebviewUri(uri: { fsPath: string; toString(): string }): unknown;
    onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
  };
  visible: boolean;
  active: boolean;
  readonly viewColumn: number;
  reveal(): void;
  dispose(): void;
  onDidDispose(listener: () => void): { dispose(): void };
  onDidChangeViewState(listener: (event: { webviewPanel: { visible: boolean } }) => void): {
    dispose(): void;
  };
  /** How many times the editor would have brought this tab to the front. */
  revealed: number;
}

/** One recorded call into the editor's API. */
interface Recorded {
  readonly member: string;
  readonly args: readonly unknown[];
}

/** The editor side this file installs in place of `vscode`. */
const editor = vi.hoisted(() => ({
  /** Command id -> handler, as `registerCommand` wired them. */
  handlers: new Map<string, (...args: never[]) => unknown>(),
  /** Every call that went through the command table. */
  executed: [] as { command: string; args: readonly unknown[] }[],
  /** What the next quick pick answers; `undefined` means the user dismissed it. */
  answer: undefined as unknown,
  /** Every quick pick the page command opened, in order. */
  picks: [] as { items: readonly unknown[]; options: unknown }[],
  /** Every webview panel the editor created, in order. */
  panels: [] as FakePanel[],
  /** Every call recorded by the double. */
  calls: [] as Recorded[],

  reset(): void {
    editor.handlers.clear();
    editor.executed.length = 0;
    editor.answer = undefined;
    editor.picks.length = 0;
    editor.panels.length = 0;
    editor.calls.length = 0;
  },
}));

vi.mock("vscode", () => {
  /** @param value a posix path this double uses as the URI's whole identity */
  function makeUri(value: string): { fsPath: string; toString(): string } {
    return { fsPath: value, toString: () => `file://${value}` };
  }

  return {
    ViewColumn: { Active: -1, One: 1 },
    Uri: {
      joinPath(base: { fsPath: string }, ...segments: string[]): unknown {
        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
    },
    window: {
      async showQuickPick(items: readonly unknown[], options?: unknown) {
        editor.picks.push({ items, options });

        return editor.answer;
      },

      createWebviewPanel(
        viewType: string,
        title: string,
        showOptions: unknown,
        options: Record<string, unknown>,
      ): FakePanel {
        editor.calls.push({ member: "createWebviewPanel", args: [viewType, title] });

        const disposeListeners = new Set<() => void>();
        const viewStateListeners = new Set<
          (event: { webviewPanel: { visible: boolean } }) => void
        >();
        const messageListeners = new Set<(raw: unknown) => void>();

        const panel: FakePanel = {
          viewType,
          title,
          showOptions,
          options,
          webview: {
            cspSource: "https://panel.vscode-cdn.net",
            html: "",
            postMessage: () => undefined,
            asWebviewUri: (uri) => uri,
            onDidReceiveMessage(listener) {
              messageListeners.add(listener);

              return { dispose: () => messageListeners.delete(listener) };
            },
          },
          visible: true,
          active: true,
          // `ViewColumn.Active` means "the front group", which this double models
          // as the first group; an explicit number is the group it names.
          viewColumn: typeof showOptions === "number" && showOptions > 0 ? showOptions : 1,
          revealed: 0,
          reveal() {
            this.revealed += 1;
          },
          dispose() {
            for (const listener of [...disposeListeners]) listener();
          },
          onDidDispose(listener) {
            disposeListeners.add(listener);

            return { dispose: () => disposeListeners.delete(listener) };
          },
          onDidChangeViewState(listener) {
            viewStateListeners.add(listener);

            return { dispose: () => viewStateListeners.delete(listener) };
          },
        };

        editor.panels.push(panel);

        return panel;
      },

      tabGroups: {
        activeTabGroup: { viewColumn: 2 },
      },
    },
    commands: {
      registerCommand(id: string, handler: (...args: never[]) => unknown) {
        editor.handlers.set(id, handler);

        return { dispose: () => editor.handlers.delete(id) };
      },

      async executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
        editor.executed.push({ command, args });

        return undefined;
      },
    },
  };
});

import {
  COMMAND_NEW_CONVERSATION,
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_PAGE,
  COMMAND_OPEN_PANEL,
  COMMAND_OPEN_PANEL_BESIDE,
  COMMAND_OPEN_SETTINGS,
  COMMAND_RECONNECT,
} from "../../shared/channels.js";
import {
  CONTEXT_PAGE_DECLARATION,
  DREAM_PAGE_DECLARATION,
  MEMORY_PAGE_DECLARATION,
  SCHEDULE_PAGE_DECLARATION,
  SEARCH_PAGE_DECLARATION,
  TOPICS_PAGE_DECLARATION,
} from "../../shared/panel-pages.js";
import type { WorkspaceSidebarPageEntry } from "../../shared/workspace-sidebar.js";
import { createPanelHost, type PanelHost } from "../panel.js";
import type { ShellLog } from "../log.js";
import {
  createWorkspaceCommands,
  CONVERSATION_ACTION_REASONS,
  PAGE_UNAVAILABLE_REASONS,
  workspacePageEntries,
  type WorkspaceCommands,
  type WorkspaceConnectionFact,
  type WorkspaceConversationScope,
  type WorkspaceConversationSeams,
  type WorkspaceCreationResult,
  type WorkspaceNormalOpenResult,
  type WorkspacePanelOpener,
  type WorkspaceReconnectResult,
} from "../workspace-commands.js";

/** The home every context-row case connects to. */
const HOME = "/engine";
const SELF: { home: string; agentId: string } = { home: HOME, agentId: "agent-1" };

function contextHarness(scoped: (typeof SELF & { conversationId: string }) | null) {
  const seams = {
    create: async () => ({ kind: "unavailable" as const, reason: unavailable() }),
    reconnect: async () => ({ kind: "connected" as const }),
    ...(scoped === null
      ? {}
      : { normalOpen: async () => ({ kind: "opened" as const, target: scoped }) }),
  };
  return harness(
    seams,
    () => ({ home: HOME }),
    undefined,
    () => scoped,
  );
}

/** A log that records codes and lines rather than writing a channel. */
function recordingLog(): ShellLog & {
  readonly events: [string, Record<string, unknown> | undefined][];
  readonly lines: string[];
} {
  const events: [string, Record<string, unknown> | undefined][] = [];
  const lines: string[] = [];

  return {
    events,
    lines,
    write: (line) => {
      lines.push(line);
    },
    event: (code, fields) => {
      events.push([code, fields]);
    },
    failure: (code) => {
      events.push([code, undefined]);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** A stand-in reason for a seam that is not the subject of a case. */
function unavailable(): UnavailableReason {
  return { code: "TEST_UNAVAILABLE", reasonKey: "page.conversation.unavailable" };
}

/** The template the panel host fills; the build tree is not needed here. */
const TEMPLATE =
  '<html><head></head><body><div id="root"></div>' +
  '<script type="module" src="./assets/index.js"></script></body></html>';

/** The one page-title table a panel host needs. */
const TITLES = { conversation: "Conversation", context: "Context and cost", settings: "Settings" };

/**
 * Build the workspace commands over a real panel host.
 *
 * The panel host is wrapped in the two names this layer speaks (`open` and
 * `openInstance`) rather than replaced: everything below the seam -- one panel
 * per instance, reveal on a repeat, the document the editor receives -- is the
 * production implementation.
 *
 * @param seams the creation, normal-open and reconnect work, when a case needs them
 * @param connection the connected engine, when a case names a home
 * @param pages the entries the command offers, when a case needs its own table
 * @returns the command handle, its log, and the panel host behind it
 */
function harness(
  seams?: WorkspaceConversationSeams,
  connection?: () => WorkspaceConnectionFact | undefined,
  pages?: readonly WorkspaceSidebarPageEntry[],
  recentConversation?: () => WorkspaceConversationScope | null,
): {
  readonly commands: WorkspaceCommands;
  readonly log: ReturnType<typeof recordingLog>;
  readonly host: PanelHost;
  readonly reasons: UnavailableReason[];
} {
  const log = recordingLog();
  const reasons: UnavailableReason[] = [];
  const host = createPanelHost({
    extensionUri: { fsPath: "/extension" } as never,
    language: "en",
    titles: TITLES,
    readTemplate: () => TEMPLATE,
    log: () => undefined,
  });

  const opener: WorkspacePanelOpener = {
    open: () => host.open(),
    openInstance: (pageId: PageId, params, column, home) => host.open(pageId, params, column, home),
    activeConversation: () => host.activeConversation?.(),
  };

  const commands = createWorkspaceCommands({
    locale: "en",
    panel: () => opener,
    log,
    unavailable: (reason) => reasons.push(reason),
    ...(connection === undefined ? {} : { connection }),
    ...(seams === undefined ? {} : { conversations: seams }),
    ...(pages === undefined ? {} : { pages }),
    ...(recentConversation === undefined ? {} : { recentConversation }),
  });

  return { commands, log, host, reasons };
}

/** Press one registered command the way the palette would. */
async function press(command: string, ...args: unknown[]): Promise<unknown> {
  const handler = editor.handlers.get(command);

  if (handler === undefined) throw new Error(`the command ${command} was not registered`);

  return await handler(...(args as never[]));
}

/** The document one panel received. */
function htmlOf(index = 0): string {
  return editor.panels[index]?.webview.html ?? "";
}

/** Every log code the harness recorded. */
function codes(log: ReturnType<typeof recordingLog>): string[] {
  return log.events.map(([code]) => code);
}

describe("the workspace command surface", () => {
  beforeEach(() => {
    editor.reset();
  });

  it("registers the signed commands and the compatibility entries", () => {
    harness();

    for (const id of [
      COMMAND_OPEN_CONVERSATION,
      COMMAND_NEW_CONVERSATION,
      COMMAND_RECONNECT,
      COMMAND_OPEN_PAGE,
      COMMAND_OPEN_PANEL,
      COMMAND_OPEN_PANEL_BESIDE,
      COMMAND_OPEN_SETTINGS,
    ]) {
      expect(editor.handlers.has(id), id).toBe(true);
    }
  });

  it("removes every registration when its disposables are disposed", () => {
    const { commands } = harness();

    for (const disposable of commands.disposables) disposable.dispose();

    expect(editor.handlers.size).toBe(0);
  });

  it("offers every page row this build draws through one command table", () => {
    const entries = workspacePageEntries();

    expect(entries.map((entry) => entry.id)).toEqual([
      "conversation",
      "context",
      "search",
      "schedule",
      "settings",
      "memory",
      "topics",
      "dream",
    ]);

    // No row is unavailable now: a page this build cannot draw has no entry at
    // all, so a reader never sees a row whose click can only explain itself.
    for (const entry of entries) {
      expect(entry.availability.status).toBe("available");
    }
  });

  it("draws no row for a page id this build does not offer", () => {
    const ids = workspacePageEntries().map((entry) => entry.id);

    // The palette, the sidebar and a document's request all read this table: an
    // id missing from it is refused by the page command instead of drawn as a
    // row that opens nothing.
    expect(ids).not.toContain("patterns");
    expect(ids).not.toContain("terminal");
  });

  it("opens each declared page row as the page its declaration names", () => {
    for (const declaration of [
      CONTEXT_PAGE_DECLARATION,
      SEARCH_PAGE_DECLARATION,
      SCHEDULE_PAGE_DECLARATION,
      MEMORY_PAGE_DECLARATION,
      TOPICS_PAGE_DECLARATION,
      DREAM_PAGE_DECLARATION,
    ]) {
      const entry = workspacePageEntries().find((candidate) => candidate.id === declaration.id);

      expect(entry?.availability.status, declaration.id).toBe("available");

      if (entry === undefined || !("command" in entry)) {
        throw new Error(`the ${declaration.id} row is not openable in this build`);
      }

      // The row runs the same command the palette and a document's request use,
      // and it names the page by id: a row that ran a different command would be
      // a second way to open one page, which is what this table exists to stop.
      // The title key is the declaration's, so a row and its tab cannot be named
      // two ways.
      expect(entry.titleKey, declaration.id).toBe(declaration.titleKey);
      expect(entry.command, declaration.id).toEqual({
        command: COMMAND_OPEN_PAGE,
        arguments: [declaration.id],
      });
    }
  });

  it("lists only the drawable entries in the picker and opens the one picked", async () => {
    harness();

    editor.answer = { label: "Context and cost", description: "context", pageId: "context" };

    await press(COMMAND_OPEN_PAGE);

    const rows = editor.picks[0]?.items as { pageId?: string }[] | undefined;

    expect(rows?.map((row) => row.pageId)).toEqual([
      "conversation",
      "context",
      "search",
      "schedule",
      "settings",
      "memory",
      "topics",
      "dream",
    ]);
    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain('data-page-id="context"');
  });

  it("opens a page named by a sidebar row without drawing the picker", async () => {
    harness();

    await press(COMMAND_OPEN_PAGE, "context");

    expect(editor.picks).toHaveLength(0);
    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain('data-page-id="context"');
  });

  it("opens the sidebar context row for the conversation already opened in this scope", async () => {
    contextHarness({ ...SELF, conversationId: "conv-verified" });
    await press(COMMAND_OPEN_CONVERSATION);
    await press(COMMAND_OPEN_PAGE, "context");

    expect(htmlOf(1)).toContain('data-page-id="context"');
    expect(htmlOf(1)).toContain("conv-verified");
  });

  it("opens the context row cost-only when no conversation can be vouched for", async () => {
    for (const scoped of [
      null,
      { ...SELF, home: "/elsewhere", conversationId: "conv-elsewhere" },
    ]) {
      const h = contextHarness(scoped);
      await press(COMMAND_OPEN_PAGE, "context");

      // No conversation is named, so no instance key that belongs to one is used.
      expect(htmlOf()).toContain('data-page-id="context"');
      expect(htmlOf()).not.toContain("conv-elsewhere");
      expect(codes(h.log)).not.toContain("PANEL_CONTEXT_SCOPED");
    }
  });

  it("keeps a conversation the command named instead of replacing it", async () => {
    contextHarness({ ...SELF, conversationId: "conv-verified" });
    const named = {
      kind: "page.open",
      pageId: "context",
      params: { conversationId: "conv-named" },
    };
    await press(COMMAND_OPEN_PAGE, named);
    expect(htmlOf()).toContain("conv-named");
    expect(htmlOf()).not.toContain("conv-verified");
  });

  it("keeps the document params the caller sent", async () => {
    harness();

    await press(COMMAND_OPEN_PAGE, {
      kind: "page.open",
      pageId: "context",
      params: { conversationId: "conv-1", section: "usage" },
    });

    expect(htmlOf()).toContain("conv-1");
    expect(htmlOf()).toContain("usage");
  });

  it("reveals the page a second click names instead of opening a second tab", async () => {
    harness();

    await press(COMMAND_OPEN_PAGE, "context");
    await press(COMMAND_OPEN_PAGE, "context");

    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("refuses an injected row the table marks unavailable and reports its reason", async () => {
    const { reasons } = harness(undefined, undefined, [
      {
        id: "search",
        titleKey: "page.search.title",
        availability: {
          status: "unavailable",
          reasonKey: PAGE_UNAVAILABLE_REASONS.search.reasonKey,
          reasonCode: PAGE_UNAVAILABLE_REASONS.search.code,
        },
      },
    ]);

    // The workspace table keeps no such row now, but a host may inject its own
    // table, and the refusal is what keeps a missing body from opening a blank
    // tab. The reason travels as the object the table carries, not a re-wording.
    await press(COMMAND_OPEN_PAGE, "search");

    expect(editor.panels).toHaveLength(0);
    expect(reasons).toEqual([PAGE_UNAVAILABLE_REASONS.search]);
  });

  it("refuses an argument that names no offered page", async () => {
    const { log } = harness();

    await press(COMMAND_OPEN_PAGE, "terminal");

    expect(editor.panels).toHaveLength(0);
    expect(codes(log)).toContain("OPEN_PAGE_REFUSED");
  });

  it("refuses a params value JSON cannot carry under its own code", async () => {
    const { log } = harness();
    const params: Record<string, unknown> = {};

    params["self"] = params;

    await press(COMMAND_OPEN_PAGE, { kind: "page.open", pageId: "context", params });

    expect(editor.panels).toHaveLength(0);
    expect(codes(log)).toContain("OPEN_PAGE_PARAMS_UNSERIALIZABLE");
  });

  it("keeps the old panel command: opens the conversation and reveals it on repeat", async () => {
    harness();

    await press(COMMAND_OPEN_PANEL);
    await press(COMMAND_OPEN_PANEL);

    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain('data-page-id="conversation"');
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("keeps the old settings command: opens the settings page and reveals it", async () => {
    harness();

    await press(COMMAND_OPEN_SETTINGS);
    await press(COMMAND_OPEN_SETTINGS);

    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain('data-page-id="settings"');
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("opens the conversation beside itself only after splitting the editor", async () => {
    harness();

    await press(COMMAND_OPEN_PANEL);
    await press(COMMAND_OPEN_PANEL_BESIDE);

    expect(editor.executed.map((call) => call.command)).toEqual([
      "workbench.action.splitEditorRight",
    ]);
    expect(editor.panels).toHaveLength(2);
    expect(htmlOf(1)).toContain("split");
  });

  it("opens the selected conversation into a new group when one is active", async () => {
    harness();

    await press(COMMAND_OPEN_CONVERSATION, { agentId: "agent-1", conversationId: "conv-1" });
    await press(COMMAND_OPEN_PANEL_BESIDE);

    // The active conversation is passed through, so the second view is the same
    // session rather than the window's default one, and the group is explicit.
    expect(editor.executed.map((call) => call.command)).toContain("workbench.action.newGroupRight");
    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.showOptions).toBe(2);
    expect(htmlOf(1)).toContain("conv-1");
    expect(htmlOf(1)).toContain("split");
  });

  it("reveals an existing second view instead of opening a third", async () => {
    harness();

    await press(COMMAND_OPEN_PANEL);
    await press(COMMAND_OPEN_PANEL_BESIDE);
    await press(COMMAND_OPEN_PANEL_BESIDE);

    expect(editor.panels).toHaveLength(2);
  });

  it("opens a conversation and reveals it when no group is named", async () => {
    harness();

    const target = { agentId: "agent-1", conversationId: "conv-1", title: "First chat" };

    await press(COMMAND_OPEN_CONVERSATION, target);
    await press(COMMAND_OPEN_CONVERSATION, target);

    expect(editor.panels).toHaveLength(1);
    expect(editor.panels[0]?.title).toBe("First chat");
    expect(htmlOf()).toContain("conv-1");
    expect(editor.panels[0]?.revealed).toBe(1);
  });

  it("opens a second view only when an explicit editor group is named", async () => {
    harness();

    const target = { agentId: "agent-1", conversationId: "conv-1" };

    await press(COMMAND_OPEN_CONVERSATION, target);
    await press(COMMAND_OPEN_CONVERSATION, { ...target, column: 2 });

    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.showOptions).toBe(2);

    // The second view is focused rather than duplicated, so the explicit group is
    // the only way a conversation is ever on screen twice.
    await press(COMMAND_OPEN_CONVERSATION, { ...target, column: 2 });

    expect(editor.panels).toHaveLength(2);
    expect(editor.panels[1]?.revealed).toBe(1);
  });

  it("resolves the palette's no-argument open through the injected seam", async () => {
    const normalOpen = vi.fn(async (): Promise<WorkspaceNormalOpenResult> => {
      return {
        kind: "opened",
        target: { agentId: "agent-1", conversationId: "conv-current" },
      };
    });

    harness({
      create: async () => ({ kind: "unavailable", reason: unavailable() }),
      reconnect: async () => ({ kind: "connected" }),
      normalOpen,
    });

    const outcome = await press(COMMAND_OPEN_CONVERSATION);

    expect(normalOpen).toHaveBeenCalledTimes(1);
    expect(outcome).toEqual({
      kind: "opened",
      target: { agentId: "agent-1", conversationId: "conv-current" },
    });
    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain("conv-current");
  });

  it("reports a normal-open refusal with its reason and opens nothing", async () => {
    const reason = unavailable();
    const { reasons, log } = harness({
      create: async () => ({ kind: "unavailable", reason }),
      reconnect: async () => ({ kind: "connected" }),
      normalOpen: async () => ({ kind: "unavailable", reason }),
    });

    await press(COMMAND_OPEN_CONVERSATION);

    expect(editor.panels).toHaveLength(0);
    expect(reasons).toEqual([reason]);
    expect(codes(log)).toContain("OPEN_CONVERSATION_UNAVAILABLE");
  });

  it("ends quietly when the no-argument open was already handled", async () => {
    const { reasons, log } = harness({
      create: async () => ({ kind: "unavailable", reason: unavailable() }),
      reconnect: async () => ({ kind: "connected" }),
      // The reader dismissed the picker, or an empty agent opened the settings
      // wizard: either way the entry point did its own job.
      normalOpen: async () => ({ kind: "handled" }),
    });

    const outcome = await press(COMMAND_OPEN_CONVERSATION);

    expect(outcome).toEqual({ kind: "done" });
    expect(editor.panels).toHaveLength(0);
    expect(reasons).toHaveLength(0);
    expect(codes(log)).not.toContain("OPEN_CONVERSATION_UNAVAILABLE");
  });

  it("says so when no normal-open seam is installed", async () => {
    const { log } = harness();

    const outcome = await press(COMMAND_OPEN_CONVERSATION);

    expect(outcome).toEqual({ kind: "refused", code: "UNWIRED" });
    expect(log.lines.join("\n")).toContain("no normal-open seam is installed");
  });

  it("refuses a conversation request that does not name both halves", async () => {
    const { log } = harness();

    for (const bad of [{}, { agentId: "agent-1" }, { conversationId: "conv-1" }]) {
      await press(COMMAND_OPEN_CONVERSATION, bad);
    }

    await press(COMMAND_OPEN_CONVERSATION, {
      agentId: "agent-1",
      conversationId: "conv-1",
      column: 0,
    });

    await press(COMMAND_OPEN_CONVERSATION, {
      agentId: "agent-1",
      conversationId: "conv-1",
      home: 42,
    });

    expect(editor.panels).toHaveLength(0);
    expect(codes(log).filter((code) => code === "OPEN_CONVERSATION_REFUSED")).toHaveLength(5);
  });

  it("opens a row whose home is the connected one, canonicalized", async () => {
    harness(undefined, () => ({ home: "/homes/alpha" }));

    await press(COMMAND_OPEN_CONVERSATION, {
      home: "/homes/alpha/",
      agentId: "agent-1",
      conversationId: "default",
    });

    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain("default");
  });

  it("refuses a row from another engine home instead of opening a same-named id", async () => {
    const { reasons, log } = harness(undefined, () => ({ home: "/homes/beta" }));

    const outcome = await press(COMMAND_OPEN_CONVERSATION, {
      home: "/homes/alpha",
      agentId: "agent-1",
      conversationId: "default",
    });

    // `default` exists in every home, so opening this row would show another
    // engine's conversation under a name that looks right.
    expect(editor.panels).toHaveLength(0);
    expect(outcome).toEqual({ kind: "refused", code: "STALE_HOME" });
    expect(reasons).toEqual([CONVERSATION_ACTION_REASONS.homeChanged]);
    expect(codes(log)).toContain("OPEN_CONVERSATION_STALE_HOME");
  });

  it("refuses a row naming a home when the connected engine cannot be read", async () => {
    const { reasons } = harness();

    const outcome = await press(COMMAND_OPEN_CONVERSATION, {
      home: "/homes/alpha",
      agentId: "agent-1",
      conversationId: "default",
    });

    expect(editor.panels).toHaveLength(0);
    expect(outcome).toEqual({ kind: "refused", code: "UNCONFIRMED_HOME" });
    expect(reasons).toEqual([CONVERSATION_ACTION_REASONS.homeUnconfirmed]);
  });

  it("forwards the old panel command to the normal-open entry once it is wired", async () => {
    const normalOpen = vi.fn(async (): Promise<WorkspaceNormalOpenResult> => {
      return { kind: "opened", target: { agentId: "agent-1", conversationId: "conv-current" } };
    });

    harness({
      create: async () => ({ kind: "unavailable", reason: unavailable() }),
      reconnect: async () => ({ kind: "connected" }),
      normalOpen,
    });

    await press(COMMAND_OPEN_PANEL);

    expect(normalOpen).toHaveBeenCalledTimes(1);
    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain("conv-current");
  });

  it("turns a throwing normal-open seam into a refusal rather than a rejection", async () => {
    const { log } = harness({
      create: async () => ({ kind: "unavailable", reason: unavailable() }),
      reconnect: async () => ({ kind: "connected" }),
      normalOpen: async () => {
        throw new Error("the engine refused");
      },
    });

    const outcome = await press(COMMAND_OPEN_CONVERSATION);

    expect(outcome).toEqual({ kind: "refused", code: "FAILED" });
    expect(codes(log)).toContain("OPEN_CONVERSATION_FAILED");
  });

  it("opens the conversation a creation seams creates", async () => {
    const create = vi.fn(async (): Promise<WorkspaceCreationResult> => {
      return { kind: "created", target: { agentId: "agent-1", conversationId: "conv-new" } };
    });

    harness({ create, reconnect: async () => ({ kind: "connected" }) });

    await press(COMMAND_NEW_CONVERSATION);

    expect(create).toHaveBeenCalledTimes(1);
    expect(editor.panels).toHaveLength(1);
    expect(htmlOf()).toContain("conv-new");
  });

  it("re-reads the scope's list once the engine confirmed a conversation", async () => {
    const created = vi.fn();
    const create = vi.fn(async (): Promise<WorkspaceCreationResult> => {
      return { kind: "created", target: { agentId: "agent-1", conversationId: "conv-new" } };
    });

    harness({ create, created, reconnect: async () => ({ kind: "connected" }) });

    await press(COMMAND_NEW_CONVERSATION);

    expect(created).toHaveBeenCalledTimes(1);
    expect(created).toHaveBeenCalledWith({ agentId: "agent-1", conversationId: "conv-new" });
    expect(editor.panels).toHaveLength(1);
  });

  it("does not re-read the list when no conversation was confirmed", async () => {
    const created = vi.fn();
    const reason: UnavailableReason = {
      code: "NEW_CONVERSATION_NO_AGENT",
      reasonKey: "page.conversation.unavailable",
    };

    harness({
      create: async () => ({ kind: "unavailable", reason }),
      created,
      reconnect: async () => ({ kind: "connected" }),
    });

    await press(COMMAND_NEW_CONVERSATION);

    expect(created).not.toHaveBeenCalled();
    expect(editor.panels).toHaveLength(0);
  });

  it("keeps the opened conversation when the list refresh fails", async () => {
    const { log } = harness({
      create: async () => ({
        kind: "created",
        target: { agentId: "agent-1", conversationId: "conv-new" },
      }),
      created: () => {
        throw new Error("the listing refused");
      },
      reconnect: async () => ({ kind: "connected" }),
    });

    await expect(press(COMMAND_NEW_CONVERSATION)).resolves.toEqual({
      kind: "opened",
      target: { agentId: "agent-1", conversationId: "conv-new" },
    });
    expect(editor.panels).toHaveLength(1);
    expect(codes(log)).toContain("NEW_CONVERSATION_REFRESH_FAILED");
  });

  it("reports a creation refusal with the seam's reason and opens nothing", async () => {
    const reason: UnavailableReason = {
      code: "NEW_CONVERSATION_NO_AGENT",
      reasonKey: "page.conversation.unavailable",
    };
    const { log, reasons } = harness({
      create: async () => ({ kind: "unavailable", reason }),
      reconnect: async () => ({ kind: "connected" }),
    });

    await press(COMMAND_NEW_CONVERSATION);

    expect(editor.panels).toHaveLength(0);
    expect(reasons).toEqual([reason]);
    expect(codes(log)).toContain("NEW_CONVERSATION_UNAVAILABLE");
  });

  it("says so when no creation seam is installed", async () => {
    const { log } = harness();

    await press(COMMAND_NEW_CONVERSATION);

    expect(log.lines.join("\n")).toContain("no creation seam is installed");
  });

  it("refuses an argument to the commands that take none", async () => {
    const create = vi.fn(async (): Promise<WorkspaceCreationResult> => {
      return { kind: "created", target: { agentId: "agent-1", conversationId: "conv-new" } };
    });
    const reconnect = vi.fn(async (): Promise<WorkspaceReconnectResult> => {
      return { kind: "connected" };
    });
    const { log } = harness({ create, reconnect });

    await press(COMMAND_NEW_CONVERSATION, { column: 2 });
    await press(COMMAND_RECONNECT, { force: true });

    expect(create).not.toHaveBeenCalled();
    expect(reconnect).not.toHaveBeenCalled();
    expect(codes(log)).toContain("NEW_CONVERSATION_REFUSED");
    expect(codes(log)).toContain("RECONNECT_REFUSED");
  });

  it("reconnects through the seam and reports its refusal", async () => {
    const reason: UnavailableReason = {
      code: "RECONNECT_UNAVAILABLE",
      reasonKey: "page.conversation.unavailable",
    };
    let answer: WorkspaceReconnectResult = { kind: "connected" };
    const { reasons, log } = harness({
      create: async () => ({ kind: "unavailable", reason }),
      reconnect: async () => answer,
    });

    await press(COMMAND_RECONNECT);

    expect(codes(log)).toContain("RECONNECT_REQUESTED");
    expect(reasons).toHaveLength(0);

    answer = { kind: "unavailable", reason };
    await press(COMMAND_RECONNECT);

    expect(reasons).toEqual([reason]);
    expect(codes(log)).toContain("RECONNECT_UNAVAILABLE");
  });

  it("turns a throwing seam into a refusal rather than a rejected command", async () => {
    const { log } = harness({
      create: async () => {
        throw new Error("the engine refused");
      },
      reconnect: async () => {
        throw new Error("the engine refused");
      },
    });

    await expect(press(COMMAND_NEW_CONVERSATION)).resolves.toEqual({
      kind: "refused",
      code: "FAILED",
    });
    await expect(press(COMMAND_RECONNECT)).resolves.toEqual({
      kind: "refused",
      code: "FAILED",
    });

    expect(codes(log)).toContain("NEW_CONVERSATION_FAILED");
    expect(codes(log)).toContain("RECONNECT_FAILED");
  });

  it("reports itself unwired when no panel opener is installed", async () => {
    const log = recordingLog();
    const commands = createWorkspaceCommands({
      locale: "en",
      panel: () => undefined,
      log,
    });

    commands.openPanel();
    commands.openSettings();
    await commands.openConversation({ agentId: "agent-1", conversationId: "conv-1" });
    await commands.openPage("context");
    await commands.openPanelBeside();

    expect(editor.panels).toHaveLength(0);
    expect(log.lines.join("\n")).toContain("no panel opener is installed");
    expect(log.lines.join("\n")).toContain("no instance-aware panel opener is installed");
  });
});
