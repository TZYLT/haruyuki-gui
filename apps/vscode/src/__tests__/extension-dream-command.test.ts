/**
 * The dream command: its registration and the manifest declaration it depends
 * on.
 *
 * The editor is mocked, not launched, for the two cases that need it: that
 * `activate` registered the command the manifest declares, and what the command
 * says in a window where no engine is running. The refusals the entry produces
 * and the page it opens are pinned beside it in
 * `../host/__tests__/dream-command.test.ts`, because those are the command
 * module's own decisions; this file pins the seam that module cannot see.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One command handler, as the editor registered it. */
type Handler = (...args: unknown[]) => unknown;

/**
 * The editor side this file installs in place of `vscode`.
 *
 * Only the members activation can reach are here, and only the two a case reads
 * are recorded: the registered commands and the notifications a refusal shows.
 * The rest answer the shape activation touches and remember nothing.
 */
const editor = {
  /** Command id -> handler, as `registerCommand` wired them. */
  commands: new Map<string, Handler>(),
  /** Every message shown through the notification surface, in order. */
  notifications: [] as string[],

  reset(): void {
    editor.commands.clear();
    editor.notifications.length = 0;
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

  /** As much of a `Uri` as the panel host and the controller read. */
  function makeUri(value: string): { fsPath: string; toString(): string } {
    return { fsPath: value, toString: () => `file://${value}` };
  }

  /** Every view, panel or command registration is one disposable. */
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
    },
    workspace: {
      workspaceFolders: undefined,
      // The engine settings read through this. Answering the declared default
      // keeps every rung a refusal, so no case here touches the disk.
      getConfiguration(): unknown {
        return {
          get: <T>(_key: string, defaultValue: T): T => defaultValue,
          update: async () => undefined,
        };
      },
    },
    env: { language: "en" },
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
      // The dream command's refusal surface: recorded, never drawn.
      showWarningMessage(message: string): undefined {
        editor.notifications.push(message);

        return undefined;
      },
      showInformationMessage(message: string): undefined {
        editor.notifications.push(message);

        return undefined;
      },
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
import { DREAM_REFUSAL_NOTICES } from "../host/dream-command.js";
import { COMMAND_OPEN_DREAM } from "../shared/channels.js";

/** `apps/vscode/src/__tests__` -> `apps/vscode`. */
const PACKAGE_DIR = path.resolve(import.meta.dirname, "..", "..");

/** The extension manifest: the declaration the constant has to match. */
const MANIFEST = JSON.parse(readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8")) as {
  activationEvents: string[];
  contributes: { commands: { command: string }[] };
};

/** A `context` as far as activation reads it. */
function context(): Record<string, unknown> {
  return {
    subscriptions: [],
    extensionUri: { fsPath: "/extension", toString: () => "file:///extension" },
    globalStorageUri: { fsPath: "/storage", toString: () => "file:///storage" },
    // The display switches live in this memento; see the domain-commands fixture.
    globalState: { get: () => undefined, update: async () => undefined },
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  };
}

describe("the dream command: registration and the manifest", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
  });

  it("declares the command, its activation event and the constant together", () => {
    // A palette entry with no activation event only works once something else
    // started the shell, and a command registered under a second spelling is a
    // click that does nothing. The three have to agree.
    expect(MANIFEST.activationEvents).toContain(`onCommand:${COMMAND_OPEN_DREAM}`);
    expect(MANIFEST.contributes.commands.map((entry) => entry.command)).toContain(
      COMMAND_OPEN_DREAM,
    );
  });

  it("registers the command when activation runs", () => {
    expect(editor.commands.size).toBe(0);

    extension.activate(context() as never);

    // Registration, not startup: activation may build the assembly, but this is
    // the entry the palette, a keybinding or a link will call.
    expect(editor.commands.has(COMMAND_OPEN_DREAM)).toBe(true);
  });

  it("shows the sentence for the missing fact when the registered command runs", () => {
    extension.activate(context() as never);
    editor.commands.get(COMMAND_OPEN_DREAM)?.();

    // Activation starts no engine, so the one fact the command can name is the
    // connection: the reader is told to connect it, not shown an empty tab.
    expect(editor.notifications).toEqual([DREAM_REFUSAL_NOTICES.NO_ENGINE]);
  });
});
