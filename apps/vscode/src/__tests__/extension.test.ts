/**
 * The extension entry: lazy activation, the command registrations, and the seam.
 *
 * The editor is mocked, not launched. Everything `activate` can observe is one
 * of the twelve API members below, so a recording double is the whole fixture.
 *
 * The case this file exists for is the first one: `activate` must start
 * nothing. The double records the opener and every editor member that could
 * spawn, fork or look up an engine, and the assertion is that activation calls
 * none of them -- then that the registered command is what calls the opener.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One recorded call into the editor's API. */
interface Recorded {
  readonly member: string;
  readonly args: readonly unknown[];
}

/**
 * The editor side this test installs in place of `vscode`.
 *
 * A module-scoped object rather than an inline factory so each case can read
 * what the extension did after `activate` returned.
 */
const editor = {
  calls: [] as Recorded[],
  /** Command id -> handler, as `registerCommand` would have wired them. */
  commands: new Map<string, (...args: unknown[]) => unknown>(),
  /** The options `createTreeView` received, so the provider is inspectable. */
  treeView: undefined as unknown,
  /** Every `StatusBarItem` created, in order. */
  statusItems: [] as { text: string; tooltip: unknown; command: unknown }[],
  /** Every `OutputChannel` created, in order. */
  channels: [] as { name: string; lines: string[] }[],
  /**
   * Whether the channels created from now on behave like a closed one.
   *
   * A real extension host tears the output channel down around `deactivate`, and
   * the real `appendLine` then throws `Channel has been closed`. Setting this
   * reproduces that window without an editor.
   */
  channelsClosed: false,
  /** Every `WebviewPanel` created, in order. */
  panels: [] as { viewType: string; title: string }[],
  /** Every `fork` the editor-side code made, so a startup can be counted. */
  forks: 0,
  /**
   * The two steps of the beside command, in the order they happened.
   *
   * Recorded here rather than read off `calls` because the assertion is about
   * ORDER across two different members, and a filtered call log cannot say which
   * came first once one of them is the panel rather than the editor.
   */
  order: [] as string[],
  /**
   * When set, the editor refuses to split, which is what a locked layout or a
   * build without the command looks like to the extension.
   */
  splitFailure: undefined as Error | undefined,
  /** The last modal this window was asked to show, and the answer it gives. */
  dialog: { message: "", detail: "", accept: "", answer: undefined as string | undefined },

  reset(): void {
    editor.calls.length = 0;
    editor.commands.clear();
    editor.treeView = undefined;
    editor.statusItems.length = 0;
    editor.channels.length = 0;
    editor.panels.length = 0;
    editor.forks = 0;
    editor.channelsClosed = false;
    editor.order.length = 0;
    editor.splitFailure = undefined;
    editor.dialog.message = "";
    editor.dialog.detail = "";
    editor.dialog.accept = "";
    editor.dialog.answer = undefined;
  },
};

vi.mock("../host/maintenance-command-wiring.js", { spy: true });
vi.mock("../host/panel-command-chain.js", { spy: true });

vi.mock("vscode", () => {
  class TreeItem {
    label: string;
    collapsibleState: number;
    id?: string;
    tooltip?: string;
    command?: { command: string; title: string };

    constructor(label: string, collapsibleState: number) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }

  /** As much of a `Uri` as the panel host reads. */
  function makeUri(value: string): {
    fsPath: string;
    toString(): string;
  } {
    return { fsPath: value, toString: () => `file://${value}` };
  }

  return {
    TreeItem,
    Disposable: class Disposable {
      constructor(readonly dispose: () => void) {}

      static from(...items: { dispose(): void }[]): Disposable {
        return new Disposable(() => {
          for (const item of items) item.dispose();
        });
      }
    },
    EventEmitter: class {
      readonly event = () => ({ dispose: () => undefined });
      fire(): void {}
      dispose(): void {}
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, One: 1 },
    Uri: {
      joinPath(base: { fsPath: string }, ...segments: string[]): unknown {
        editor.calls.push({ member: "Uri.joinPath", args: [base, ...segments] });

        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
      file(absolutePath: string): unknown {
        editor.calls.push({ member: "Uri.file", args: [absolutePath] });

        return makeUri(absolutePath);
      },
    },
    // The engine search reads one setting through this and nothing else here.
    // Answering the declared default keeps the search's first rung a refusal, so
    // these cases never touch the real filesystem.
    workspace: {
      workspaceFolders: undefined as { uri: { fsPath: string } }[] | undefined,
      getConfiguration(section: string) {
        editor.calls.push({ member: "getConfiguration", args: [section] });

        return {
          get: <T>(_key: string, defaultValue: T): T => defaultValue,
          update: async () => undefined,
        };
      },
    },
    env: {
      // A language the panel writes verbatim; the value itself is not the
      // subject of this file, only that it reaches the document untouched.
      language: "zh-cn",
    },
    window: {
      async showWarningMessage(
        message: string,
        options: { readonly modal?: boolean; readonly detail?: string } | undefined,
        ...items: readonly string[]
      ): Promise<string | undefined> {
        editor.calls.push({ member: "showWarningMessage", args: [message, options, ...items] });
        editor.dialog.message = message;
        editor.dialog.detail = options?.detail ?? "";
        editor.dialog.accept = items[0] ?? "";

        return editor.dialog.answer;
      },
      tabGroups: {
        all: [],
        activeTabGroup: { viewColumn: 1 },
        onDidChangeTabs: () => ({ dispose: () => undefined }),
        onDidChangeTabGroups: () => ({ dispose: () => undefined }),
      },
      registerWebviewViewProvider(viewId: string, provider: unknown) {
        editor.calls.push({ member: "registerWebviewViewProvider", args: [viewId, provider] });
        return { dispose: () => undefined };
      },
      registerWebviewPanelSerializer(viewType: string, serializer: unknown) {
        editor.calls.push({
          member: "registerWebviewPanelSerializer",
          args: [viewType, serializer],
        });
        return { dispose: () => undefined };
      },
      createOutputChannel(name: string) {
        editor.calls.push({ member: "createOutputChannel", args: [name] });

        const channel = { name, lines: [] as string[] };

        editor.channels.push(channel);

        return {
          appendLine: (value: string) => {
            if (editor.channelsClosed) throw new Error("Channel has been closed");

            channel.lines.push(value);
          },
          show: () => {
            if (editor.channelsClosed) throw new Error("Channel has been closed");
          },
          dispose: () => undefined,
        };
      },
      createStatusBarItem(alignment: number, priority: number) {
        editor.calls.push({ member: "createStatusBarItem", args: [alignment, priority] });

        const item = {
          text: "",
          tooltip: undefined as unknown,
          command: undefined as unknown,
          show: () => undefined,
          hide: () => undefined,
          dispose: () => undefined,
        };

        editor.statusItems.push(item);

        return item;
      },
      createTreeView(viewId: string, options: unknown) {
        editor.calls.push({ member: "createTreeView", args: [viewId, options] });
        editor.treeView = options;

        return {
          visible: false,
          onDidChangeVisibility: () => ({ dispose: () => undefined }),
          dispose: () => undefined,
        };
      },
      createWebviewPanel(viewType: string, title: string, showOptions: unknown, options: unknown) {
        editor.calls.push({
          member: "createWebviewPanel",
          args: [viewType, title, showOptions, options],
        });

        editor.panels.push({ viewType, title });

        return {
          webview: {
            cspSource: "https://panel.vscode-cdn.net",
            html: "",
            postMessage: () => undefined,
            asWebviewUri: (uri: { fsPath: string }) => makeUri(uri.fsPath),
          },
          visible: true,
          reveal: () => undefined,
          dispose: () => undefined,
          onDidDispose: () => ({ dispose: () => undefined }),
          onDidChangeViewState: () => ({ dispose: () => undefined }),
        };
      },
    },
    commands: {
      registerCommand(command: string, callback: (...args: unknown[]) => unknown) {
        editor.calls.push({ member: "registerCommand", args: [command] });
        editor.commands.set(command, callback);

        return { dispose: () => undefined };
      },
      async executeCommand(command: string, ...args: unknown[]): Promise<unknown> {
        editor.calls.push({ member: "executeCommand", args: [command, ...args] });

        if (editor.splitFailure !== undefined) throw editor.splitFailure;

        if (command === "workbench.action.splitEditorRight") editor.order.push("split");

        return undefined;
      },
    },
  };
});

import * as extension from "../extension.js";
import { createMaintenanceCommandWiring } from "../host/maintenance-command-wiring.js";
import { createPanelCommandChain } from "../host/panel-command-chain.js";
import { workspacePageEntries } from "../host/workspace-commands.js";

/** A `context` as far as the extension reads it. */
function context(): {
  subscriptions: { dispose(): void }[];
  extensionUri: { fsPath: string; toString(): string };
  globalStorageUri: { fsPath: string; toString(): string };
  globalState: {
    get<T>(key: string, defaultValue?: T): T | undefined;
    update(key: string, value: unknown): Promise<void>;
  };
  secrets: {
    get(key: string): Promise<string | undefined>;
    store(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
  };
} {
  // The two roots reach the host port, which composes four directories under the
  // storage root; the secrets store is where the capability token round-trips.
  return {
    subscriptions: [],
    extensionUri: { fsPath: "/extension", toString: () => "file:///extension" },
    globalStorageUri: { fsPath: "/storage", toString: () => "file:///storage" },
    // The display switches live in this memento; nothing stored is the state a
    // fresh editor has, and a publish must read it without throwing.
    globalState: { get: () => undefined, update: async () => undefined },
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  };
}

/** Every recorded call named one of these. */
function called(members: readonly string[]): Recorded[] {
  return editor.calls.filter((call) => members.includes(call.member));
}

describe("extension entry: activation", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
  });

  it("starts nothing: activation registers and returns", () => {
    // The spy is installed before activation, so a call made during it lands on
    // this function instead of the controller `activate` installs at the end.
    // The recorded editor calls cannot answer this question: none of the names
    // the panel is reached through is a member the double records.
    const open = vi.fn();

    extension.setPanelOpener({ open });

    extension.activate(context() as never);

    expect(open).toHaveBeenCalledTimes(0);

    // Installing a panel host is not opening one: activation must not have
    // created a webview, or the cost it exists to avoid is paid on every start.
    expect(editor.panels).toHaveLength(0);

    // Positive half: it did register the entry points, so "nothing" is not the
    // vacuous reading of an empty call log.
    expect(editor.commands.has("haruyuki.openPanel")).toBe(true);
    expect(editor.commands.has("haruyuki.openPage")).toBe(true);
    expect(editor.commands.has("haruyuki.openSettings")).toBe(true);
    // The conflict command is the palette's way into the takeover flow; it is
    // registered at activation and asks its questions only when invoked.
    expect(editor.commands.has("haruyuki.takeOverHome")).toBe(true);
    expect(called(["createTreeView"])).toHaveLength(1);
    expect(called(["registerWebviewViewProvider"])[0]?.args[0]).toBe("haruyuki.workspace");
    expect(called(["registerWebviewPanelSerializer"])[0]?.args[0]).toBe("haruyuki.panel");
  });

  it("routes the settings command to the settings page", () => {
    extension.activate(context() as never);

    const open = vi.fn();
    const openInstance = vi.fn();

    extension.setPanelOpener({ open, openInstance });

    editor.commands.get("haruyuki.openSettings")?.();

    expect(openInstance).toHaveBeenCalledWith("settings", {});
    expect(open).not.toHaveBeenCalled();
  });

  it("answers the conflict command with one sentence when nobody holds the home", async () => {
    extension.activate(context() as never);

    const handler = editor.commands.get("haruyuki.takeOverHome");

    expect(handler).toBeDefined();
    // The claim is read with the real inspection over a home that does not
    // exist, so the flow asks nothing and the command reports the free directory
    // in the editor's own chrome instead of opening a dialog.
    await expect(handler?.()).resolves.toBeUndefined();
    expect(called(["showWarningMessage"]).map((call) => call.args[0])).toEqual([
      "No other Haruyuki is using this engine directory.",
    ]);
  });

  it("does not open the panel until the command is invoked", () => {
    extension.activate(context() as never);

    // Installed after activation so this case observes the command rather than
    // the host activation installs; both are the same seam.
    const open = vi.fn();

    extension.setPanelOpener({ open });

    expect(open).toHaveBeenCalledTimes(0);

    editor.commands.get("haruyuki.openPanel")?.();

    expect(open).toHaveBeenCalledTimes(1);
  });

  it("keeps page entries out of the native conversation tree", () => {
    extension.activate(context() as never);

    const provider = (editor.treeView as { treeDataProvider: TreeDataProviderLike })
      .treeDataProvider;
    const items = provider.getChildren(undefined);

    expect(items.map((item) => provider.getTreeItem(item).command?.command)).not.toContain(
      "haruyuki.openPage",
    );
  });

  it("offers every declared domain page as an entry a reader can open", () => {
    for (const id of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const entry = workspacePageEntries().find((candidate) => candidate.id === id);

      expect(entry?.availability.status, id).toBe("available");

      if (entry === undefined || !("command" in entry)) {
        throw new Error(`the ${id} entry is not openable in this build`);
      }

      // A click runs the page command by id, like a context row does: the entry
      // itself is not a second opener, it is a name for the one the palette uses.
      expect(entry.command).toEqual({ command: "haruyuki.openPage", arguments: [id] });
    }
  });

  it("opens memory as a page row instead of a desktop-shell action", () => {
    const memory = workspacePageEntries().find((entry) => entry.id === "memory");

    if (memory === undefined || !("command" in memory)) {
      throw new Error("the memory entry must be openable once its page is registered");
    }

    expect(memory.availability.status).toBe("available");
    expect(memory.kind).toBe("page");

    // The row names the page body the panel registers, and its title is the same
    // catalogue sentence the page and the palette use: a reader sees one name for
    // one page, not a folder action that goes somewhere else.
    expect(memory.titleKey).toBe("page.memory.title");
    expect(memory.command).toEqual({ command: "haruyuki.openPage", arguments: ["memory"] });
  });

  it("opens a page a document asked for, at the place its params name", async () => {
    extension.activate(context() as never);

    const openInstance = vi.fn();

    extension.setPanelOpener({ open: vi.fn(), openInstance });

    // A document posts this message when a page asks for another page; the
    // command is what turns it into a tab, so the params have to survive the
    // whole way from the message to the opener.
    await editor.commands.get("haruyuki.openPage")?.({
      kind: "page.open",
      pageId: "context",
      params: { conversationId: "conv-1", section: "usage" },
    });

    expect(openInstance).toHaveBeenCalledWith("context", {
      conversationId: "conv-1",
      section: "usage",
    });
  });

  it("points the status bar at the same command", () => {
    extension.activate(context() as never);

    expect(editor.statusItems).toHaveLength(1);
    expect(editor.statusItems[0]?.command).toBe("haruyuki.openPanel");
  });

  it("registers everything it creates for disposal", () => {
    const ctx = context();

    extension.activate(ctx as never);

    // Two panel commands, the page picker, settings, the tree's own pieces, and
    // subscriptions.
    expect(ctx.subscriptions.length).toBeGreaterThanOrEqual(12);
    expect(
      ctx.subscriptions.every((subscription) => typeof subscription.dispose === "function"),
    ).toBe(true);
    expect(editor.channels).toHaveLength(1);
  });

  it("logs the activation so a support request can name the build", () => {
    extension.activate(context() as never);

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("EXTENSION_ACTIVATED");
    expect(lines).toContain("1.0.1-preview");
  });

  it("builds the maintenance channel beside the agent and session paths", () => {
    extension.activate(context() as never);

    const maintenance = extension.maintenancePanelCommands();

    // The three canonical paths are what the panel's action list must carry for
    // a doctor, reflect or recompile line to reach the child at all.
    expect(maintenance).toBeDefined();
    expect(maintenance?.handles("doctor")).toBe(true);
    expect(maintenance?.handles("reflect")).toBe(true);
    expect(maintenance?.handles("recompile")).toBe(true);

    // It carries only the maintenance paths; the agent and session halves stay
    // their own owners instead of being answered twice.
    expect(maintenance?.handles("agent describe")).toBe(false);
    expect(maintenance?.handles("session rename")).toBe(false);
  });

  it("registers the dream and schedule owners in the panel command chain", () => {
    extension.activate(context() as never);

    // The action table carries a row for every dream and schedule word, and each
    // row names its owner. A build that declared the rows but registered no owner
    // would answer every one of them with the composer's unknown refusal, so the
    // chain is asked the two paths a reader would type first.
    const chain = vi.mocked(createPanelCommandChain).mock.results.at(-1)?.value;

    expect(chain?.handles("dream status")).toBe(true);
    expect(chain?.handles("schedule list")).toBe(true);

    const deps = vi.mocked(createPanelCommandChain).mock.calls.at(-1)?.[0];
    const owners = deps?.owners ?? [];
    const dream = owners.find((entry) => entry.owner === "dream")?.current();
    const schedule = owners.find((entry) => entry.owner === "schedule")?.current();

    // Each reader answers with its own dispatcher, so the words this chain routes
    // are the ones that owner carries -- and neither domain answers the other's.
    expect(dream?.handles("dream status")).toBe(true);
    expect(dream?.handles("schedule list")).toBe(false);
    expect(schedule?.handles("schedule list")).toBe(true);
    expect(schedule?.handles("dream status")).toBe(false);
  });

  it("registers the search owner in the panel command chain", () => {
    extension.activate(context() as never);

    // The action table carries the row, but a row whose owner nobody registered
    // is answered with the composer's unknown refusal. The registration is the
    // other half of wiring the word, so the activation's own owner list is asked.
    const deps = vi.mocked(createPanelCommandChain).mock.calls.at(-1)?.[0];
    const search = (deps?.owners ?? []).find((entry) => entry.owner === "search")?.current();

    expect(search?.handles("search")).toBe(true);
    expect(search?.handles("dream status")).toBe(false);

    const chain = vi.mocked(createPanelCommandChain).mock.results.at(-1)?.value;

    expect(chain?.handles("search")).toBe(true);
  });

  it("registers the two record paths and the two native acts", () => {
    extension.activate(context() as never);

    const maintenance = extension.maintenancePanelCommands();

    expect(maintenance?.handles("maintenance bg")).toBe(true);
    expect(maintenance?.handles("maintenance sessions")).toBe(true);

    // The activation is what hands the wiring its two native acts: the stop
    // confirmation and the hidden-record entry. A build without them would let
    // the paths answer, but neither a stop nor a page could ever happen.
    const deps = vi.mocked(createMaintenanceCommandWiring).mock.calls.at(-1)?.[0];

    expect(deps).toBeDefined();
    expect(typeof deps?.confirmStop).toBe("function");
    expect(typeof deps?.openRecords).toBe("function");
  });

  it("asks the editor's own modal before a stop, and reads a dismissal as a cancel", async () => {
    extension.activate(context() as never);

    const confirmStop = vi
      .mocked(createMaintenanceCommandWiring)
      .mock.calls.at(-1)?.[0]?.confirmStop;

    expect(confirmStop).toBeDefined();

    const request = {
      agentId: "agent-ada",
      conversationId: "conv-1",
      processId: "monitor-1",
      ending: {
        kind: "monitor" as const,
        description: "watch the build",
        source: "command",
        persistent: true,
      },
    };

    editor.dialog.answer = "Stop";

    await expect(Promise.resolve(confirmStop?.(request))).resolves.toBe(true);
    expect(editor.dialog.message).toBe("Stop background process monitor-1?");
    expect(editor.dialog.detail).toContain("watch the build");

    // A dismissed modal answers nothing, which the wiring reads as a cancel.
    editor.dialog.answer = undefined;

    await expect(Promise.resolve(confirmStop?.(request))).resolves.toBe(false);
  });

  it("registers a hidden-record entry that fails closed before a pane is open", async () => {
    extension.activate(context() as never);

    const openRecords = vi
      .mocked(createMaintenanceCommandWiring)
      .mock.calls.at(-1)?.[0]?.openRecords;

    expect(openRecords).toBeDefined();

    // No conversation pane is on screen, so the settings page has no subject to
    // match: the entry refuses instead of opening the page for a pair nobody
    // confirmed.
    await expect(Promise.resolve(openRecords?.("agent-ada", "conv-1"))).resolves.toBe(false);
    expect(called(["showWarningMessage"])).toHaveLength(0);
  });

  it("releases the maintenance channel on deactivate", async () => {
    extension.activate(context() as never);

    expect(extension.maintenancePanelCommands()).toBeDefined();

    await extension.deactivate();

    // A frame subscription that outlived the activation would read a child the
    // next window did not start, which is why the handle is cleared here.
    expect(extension.maintenancePanelCommands()).toBeUndefined();
  });
});

describe("extension entry: the panel seam", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
    extension.setCoreHost(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
    extension.setCoreHost(undefined);
  });

  it("says so when no opener is installed instead of failing silently", () => {
    extension.activate(context() as never);
    // The entry installs the real host during activation; removing it is how a
    // build with no panel module behind the seam behaves.
    extension.setPanelOpener(undefined);

    extension.openPanel();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("PANEL_OPEN_REQUESTED");
    expect(lines).toContain("no panel opener is installed");
  });

  it("opens the panel the entry itself installed", () => {
    extension.activate(context() as never);
    extension.openPanel();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    // The wiring this change added: the click no longer falls through to the
    // "no opener" sentence, so it reached the panel module. Whether a document
    // could be built depends on a build artifact this test does not ship, and
    // that failure is the panel's own reported one.
    expect(lines).toContain("PANEL_OPEN_REQUESTED");
    expect(lines).not.toContain("no panel opener is installed");
  });

  it("survives a throwing opener and leaves the status bar failed", () => {
    extension.activate(context() as never);
    extension.setPanelOpener({
      open: () => {
        throw new Error("the panel document is missing");
      },
    });

    expect(() => extension.openPanel()).not.toThrow();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("PANEL_OPEN_FAILED");
    // The editor's language is `zh-cn` in this double, so the item speaks it:
    // the five states come from the catalogue now, not from a hardcoded table.
    // Asserting the English word is absent is the half that fails if the label
    // goes back to being a literal.
    expect(editor.statusItems[0]?.text).toContain("失败");
    expect(editor.statusItems[0]?.text).not.toContain("Failed");
    // The message is summarised, not interpolated into a line that also carries
    // a frame payload the panel might have handed over.
    expect(lines).toContain("the panel document is missing");
  });

  it("closes an installed panel on deactivate and clears the seam", async () => {
    const close = vi.fn(async () => undefined);

    extension.activate(context() as never);
    extension.setPanelOpener({ open: vi.fn(), close });

    await extension.deactivate();

    expect(close).toHaveBeenCalledTimes(1);
    expect(editor.channels[0]?.lines.join("\n")).toContain("EXTENSION_DEACTIVATED");

    // The seam is empty afterwards: a reopened window must not reuse the
    // previous opener, which owned a disposed webview.
    extension.openPanel();

    expect(editor.channels[0]?.lines.join("\n")).toContain("no panel opener is installed");
  });

  it("swallows a failing close, because the editor waits on deactivate", async () => {
    extension.activate(context() as never);
    extension.setPanelOpener({
      open: vi.fn(),
      close: async () => {
        throw new Error("already disposed");
      },
    });

    await expect(extension.deactivate()).resolves.toBeUndefined();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("PANEL_CLOSE_FAILED");
  });

  it("is a no-op when nothing was ever opened", async () => {
    extension.activate(context() as never);

    await expect(extension.deactivate()).resolves.toBeUndefined();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("EXTENSION_DEACTIVATED");
  });

  it("deactivates when the editor has already closed the output channel", async () => {
    // The real order on shutdown: VS Code tears the channel down around
    // `deactivate`, so the line this extension writes last has nowhere to go.
    // Letting that escape is what a window that closes itself looks like.
    extension.activate(context() as never);
    extension.setPanelOpener({ open: vi.fn(), close: vi.fn(async () => undefined) });
    editor.channelsClosed = true;

    await expect(extension.deactivate()).resolves.toBeUndefined();
  });

  it("opens no panel and starts no core until the command is invoked", async () => {
    extension.activate(context() as never);

    // Activation installed the assembly; it must not have opened the panel or
    // started the child, because that is the cost lazy activation exists to
    // avoid, and it is paid by the command rather than by the window appearing.
    expect(editor.panels).toHaveLength(0);

    extension.openPanel();

    // Positive half: the first open reached the panel host, so "nothing before"
    // is not the vacuous reading of an opener that never ran.
    expect(editor.panels).toHaveLength(1);
  });
});

describe("extension entry: the second column", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
  });

  it("registers the command the manifest declares", () => {
    extension.activate(context() as never);

    // The id has to be the one `contributes.commands` names, or the palette
    // entry is a command nobody answers.
    expect(editor.commands.has("haruyuki.openPanelBeside")).toBe(true);
  });

  it("splits the editor before asking for the panel", async () => {
    extension.activate(context() as never);

    extension.setPanelOpener({
      open: vi.fn(),
      openInstance: () => {
        editor.order.push("panel");
      },
    });

    await extension.openPanelBeside();

    // The panel is created into `ViewColumn.Active`, so the column has to exist
    // first: opening into the old group and splitting afterwards would create
    // the panel and then move the reader's focus away from it.
    expect(editor.order).toEqual(["split", "panel"]);
  });

  it("asks for the conversation's named split, not a bare reopen", async () => {
    const openInstance = vi.fn();

    extension.activate(context() as never);
    extension.setPanelOpener({ open: vi.fn(), openInstance });

    await extension.openPanelBeside();

    // The params are what the panel host reads its instance key out of. Without
    // `split` and `splitOf` the host would resolve the page's default instance
    // and reveal the panel that is already on screen.
    expect(openInstance).toHaveBeenCalledWith("conversation", { split: true, splitOf: "right" });
  });

  it("says so instead of opening the wrong panel when no instance opener is installed", async () => {
    const open = vi.fn();

    extension.activate(context() as never);
    extension.setPanelOpener({ open });

    await extension.openPanelBeside();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    // A bare `open` here would silently show the first panel and look like the
    // command worked, which is worse than a line saying it did not.
    expect(open).not.toHaveBeenCalled();
    expect(lines).toContain("PANEL_BESIDE_REQUESTED");
    expect(lines).toContain("no instance-aware panel opener is installed");
  });

  it("logs a refused split rather than throwing out of the command", async () => {
    const openInstance = vi.fn();

    extension.activate(context() as never);
    extension.setPanelOpener({ open: vi.fn(), openInstance });
    editor.splitFailure = new Error("the group is locked");

    // The editor refusing to split is a real case -- a locked layout, a build
    // without the command -- and this runs from a palette entry, so the failure
    // has to become a log line rather than an unhandled rejection.
    await expect(extension.openPanelBeside()).resolves.toBeUndefined();

    const lines = editor.channels[0]?.lines.join("\n") ?? "";

    expect(lines).toContain("PANEL_BESIDE_FAILED");
    // And no panel: a second view opened into the old group is the wrong thing.
    expect(openInstance).not.toHaveBeenCalled();
  });
});

/** The parts of `TreeDataProvider` this test calls. */
interface TreeDataProviderLike {
  getTreeItem(element: unknown): {
    readonly label: string;
    readonly command?: { command: string; arguments?: unknown[] };
  };
  getChildren(element: unknown): unknown[];
}
