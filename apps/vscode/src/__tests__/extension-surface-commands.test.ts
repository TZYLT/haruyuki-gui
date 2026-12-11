/**
 * The six commands this window adds beyond the page entries: the terminal, the
 * memory folder, the two native file views, the release page and the manual
 * update check.
 *
 * The editor is mocked, not launched. What the command modules decide is pinned
 * in their own suites and in `../host/__tests__/native-surface-commands.test.ts`;
 * this file pins the last mile the modules cannot see -- that activation registers
 * the ids the manifest declares, and that the bindings this file makes reach the
 * editor calls a reader's click would.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One command handler, as the editor registered it. */
type Handler = (...args: unknown[]) => unknown;

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Only the members activation and these commands can reach are here. The
 * registered commands and the messages shown are recorded; everything else
 * answers the shape activation touches.
 */
const editor = {
  /** Command id -> handler, as `registerCommand` wired them. */
  commands: new Map<string, Handler>(),
  /** Every message shown, in order, with the level the surface used. */
  messages: [] as { level: "info" | "warn"; text: string }[],
  /** Every URL handed to `env.openExternal`, in order. */
  external: [] as string[],
  /** Every terminal the shell created, in order. */
  terminals: [] as { name: string; cwd: string }[],

  reset(): void {
    editor.commands.clear();
    editor.messages.length = 0;
    editor.external.length = 0;
    editor.terminals.length = 0;
  },
};

vi.mock("vscode", () => {
  class TreeItem {
    label: string;
    collapsibleState: number;

    constructor(label: string, collapsibleState: number) {
      this.label = label;
      this.collapsibleState = collapsibleState;
    }
  }

  /** As much of a `Uri` as the panel host, the file commands and the opener read. */
  function makeUri(value: string): { fsPath: string; toString(): string } {
    return { fsPath: value, toString: () => `file://${value}` };
  }

  /** Every registration is one disposable. */
  function disposable(): { dispose: () => void } {
    return { dispose: () => undefined };
  }

  return {
    TreeItem,
    Disposable: class Disposable {
      constructor(readonly dispose: () => void) {}

      static from(...items: { dispose(): void }[]): { dispose: () => void } {
        return {
          dispose: () => {
            for (const item of items) item.dispose();
          },
        };
      }
    },
    EventEmitter: class {
      readonly event = () => disposable();
      fire(): void {}
      dispose(): void {}
    },
    TreeItemCollapsibleState: { None: 0, Collapsed: 1, Expanded: 2 },
    StatusBarAlignment: { Left: 1, Right: 2 },
    ViewColumn: { Active: -1, One: 1 },
    Uri: {
      joinPath(base: { fsPath: string }, ...segments: string[]): unknown {
        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
      file(absolutePath: string): unknown {
        return makeUri(absolutePath);
      },
      parse(value: string): unknown {
        return makeUri(value);
      },
    },
    workspace: {
      // No folder is open: the terminal command's session directory is the only
      // answer there could be, and this cold window has none of either.
      workspaceFolders: undefined,
      getConfiguration(): unknown {
        return {
          get: <T>(_key: string, defaultValue: T): T => defaultValue,
          update: async () => undefined,
        };
      },
    },
    env: {
      language: "en",
      async openExternal(uri: { toString(): string }): Promise<boolean> {
        editor.external.push(uri.toString());

        return true;
      },
    },
    window: {
      tabGroups: {
        all: [],
        activeTabGroup: { viewColumn: 1 },
        onDidChangeTabs: () => disposable(),
        onDidChangeTabGroups: () => disposable(),
      },
      registerWebviewViewProvider: () => disposable(),
      registerWebviewPanelSerializer: () => disposable(),
      createOutputChannel() {
        return { appendLine: () => undefined, show: () => undefined, dispose: () => undefined };
      },
      createStatusBarItem() {
        return {
          text: "",
          tooltip: undefined as unknown,
          command: undefined as unknown,
          show: () => undefined,
          hide: () => undefined,
          dispose: () => undefined,
        };
      },
      createTreeView() {
        return {
          visible: false,
          onDidChangeVisibility: () => disposable(),
          dispose: () => undefined,
        };
      },
      createWebviewPanel() {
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
          onDidDispose: () => disposable(),
          onDidChangeViewState: () => disposable(),
        };
      },
      showWarningMessage(message: string): undefined {
        editor.messages.push({ level: "warn", text: message });

        return undefined;
      },
      showInformationMessage(message: string): undefined {
        editor.messages.push({ level: "info", text: message });

        return undefined;
      },
      createTerminal(options: { readonly name: string; readonly cwd: string }) {
        editor.terminals.push({ name: options.name, cwd: options.cwd });

        return {
          name: options.name,
          creationOptions: options,
          show: () => undefined,
          dispose: () => undefined,
        };
      },
      get terminals(): unknown[] {
        return [];
      },
      showTextDocument: async () => undefined,
    },
    commands: {
      registerCommand(command: string, callback: Handler): { dispose: () => void } {
        editor.commands.set(command, callback);

        return disposable();
      },
      async executeCommand(): Promise<undefined> {
        return undefined;
      },
    },
  };
});

import * as extension from "../extension.js";
import {
  COMMAND_OPEN_MEMORY_FOLDER,
  MEMORY_FOLDER_NOTICES,
} from "../host/memory-folder-command.js";
import {
  COMMAND_OPEN_DIFF,
  COMMAND_OPEN_FILE_IN_EDITOR,
  nativeDiffNotice,
  nativeFileNotice,
} from "../host/native-file-commands.js";
import { COMMAND_OPEN_TERMINAL } from "../host/terminal-command.js";
import { COMMAND_CHECK_FOR_UPDATES, UPDATE_PAGE_URL } from "../host/update-check-command.js";
import { COMMAND_OPEN_RELEASE_PAGE } from "../host/notifications.js";

/** `apps/vscode/src/__tests__` -> `apps/vscode`. */
const PACKAGE_DIR = path.resolve(import.meta.dirname, "..", "..");

/** The extension manifest: the declaration these ids have to match. */
const MANIFEST = JSON.parse(readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8")) as {
  activationEvents: string[];
  contributes: {
    commands: { command: string }[];
    configuration: { properties: Record<string, { default: unknown }> };
  };
};

/** Every command this file covers, in the order the activation registers them. */
const COMMANDS: readonly string[] = [
  COMMAND_OPEN_TERMINAL,
  COMMAND_OPEN_MEMORY_FOLDER,
  COMMAND_OPEN_FILE_IN_EDITOR,
  COMMAND_OPEN_DIFF,
  COMMAND_OPEN_RELEASE_PAGE,
  COMMAND_CHECK_FOR_UPDATES,
];

/** A `context` as far as activation reads it. */
function context(): Record<string, unknown> {
  return {
    subscriptions: [],
    extensionUri: { fsPath: "/extension", toString: () => "file:///extension" },
    globalStorageUri: { fsPath: "/storage", toString: () => "file:///storage" },
    globalState: { get: () => undefined, update: async () => undefined },
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  };
}

describe("the editor-surface commands: registration and the manifest", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
    vi.unstubAllGlobals();
  });

  it("declares every command and its activation event in the manifest", () => {
    const declared = MANIFEST.contributes.commands.map((entry) => entry.command);

    for (const command of COMMANDS) {
      expect(declared).toContain(command);
      expect(MANIFEST.activationEvents).toContain(`onCommand:${command}`);
    }
  });

  it("registers every command when activation runs", () => {
    expect(editor.commands.size).toBe(0);

    extension.activate(context() as never);

    for (const command of COMMANDS) expect(editor.commands.has(command)).toBe(true);
  });

  it("grants the capability the release-page command needs", () => {
    // The port reports `canOpenExternal` as a promise to the core that the action
    // exists; this file asserts the other half of that promise.
    expect(MANIFEST.activationEvents).toContain(`onCommand:${COMMAND_OPEN_RELEASE_PAGE}`);
  });

  it("opens the release page through the editor's external opener", async () => {
    extension.activate(context() as never);

    await editor.commands.get(COMMAND_OPEN_RELEASE_PAGE)?.();

    expect(editor.external).toEqual([`file://${UPDATE_PAGE_URL}`]);
    expect(editor.messages).toEqual([]);
  });

  it("shows the terminal's own sentence for a window with no directory", async () => {
    extension.activate(context() as never);

    await editor.commands.get(COMMAND_OPEN_TERMINAL)?.();

    expect(editor.terminals).toEqual([]);
    expect(editor.messages).toEqual([
      {
        level: "warn",
        text: "Cannot open a terminal: no working directory is available. Open a folder, or start a conversation whose working directory the window can read.",
      },
    ]);
  });

  it("shows the memory folder's sentence for a window with no engine", async () => {
    extension.activate(context() as never);

    await editor.commands.get(COMMAND_OPEN_MEMORY_FOLDER)?.();

    expect(editor.messages).toEqual([{ level: "warn", text: MEMORY_FOLDER_NOTICES.NO_ENGINE }]);
  });

  it("refuses a file open with no path, naming the argument", async () => {
    extension.activate(context() as never);

    await editor.commands.get(COMMAND_OPEN_FILE_IN_EDITOR)?.();

    expect(editor.messages).toEqual([
      { level: "warn", text: nativeFileNotice("INVALID_PATH", "") },
    ]);
  });

  it("refuses a diff with no two sides, naming the request", async () => {
    extension.activate(context() as never);

    await editor.commands.get(COMMAND_OPEN_DIFF)?.();

    expect(editor.messages).toEqual([
      { level: "warn", text: nativeDiffNotice("INVALID_REQUEST", null, "") },
    ]);
  });
});

describe("the notification settings: the declared defaults", () => {
  it("delivers by default and leaves each family unmuted", () => {
    const properties = MANIFEST.contributes.configuration.properties;

    expect(properties["haruyuki.notifications.enabled"]?.default).toBe(true);

    for (const family of [
      "approvalPending",
      "scheduleRunFailed",
      "dreamCompleted",
      "engineUnavailable",
      "updateAvailable",
    ]) {
      expect(properties[`haruyuki.notifications.${family}`]?.default).toBe(false);
    }
  });
});

describe("the manual update check: one click, one answer", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
    vi.unstubAllGlobals();
  });

  it("announces a newer release and offers its page", async () => {
    // A canned releases answer: the check itself is the update module's subject,
    // and the editor must not be what changes the result.
    vi.stubGlobal("fetch", async () => ({
      ok: true,
      status: 200,
      json: async () => ({ tag_name: "v99.0.0" }),
    }));

    extension.activate(context() as never);

    const result = await editor.commands.get(COMMAND_CHECK_FOR_UPDATES)?.();

    expect(result).toMatchObject({ state: "available", latest: "99.0.0" });
    expect(editor.messages).toEqual([
      { level: "info", text: "Haruyuki 99.0.0 is available; this build is 1.0.1-preview." },
    ]);
  });
});
