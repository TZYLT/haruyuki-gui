/**
 * The schedule, memory and topics commands: their registration and the manifest
 * declarations they depend on.
 *
 * The editor is mocked, not launched, for the two cases that need it: that
 * `activate` registered the commands the manifest declares, and what each one
 * says in a window where no engine is running. The refusals each entry produces
 * and the page each command opens are pinned beside them in
 * `../host/__tests__/domain-commands.test.ts`, because those are the command
 * modules' own decisions; this file pins the seam those modules cannot see.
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
      // The domain commands' refusal surface: recorded, never drawn.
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
import { MEMORY_REFUSAL_NOTICES } from "../host/memory-command.js";
import { SCHEDULE_REFUSAL_NOTICES } from "../host/schedule-command.js";
import { TOPICS_REFUSAL_NOTICES } from "../host/topics-command.js";
import {
  COMMAND_OPEN_MEMORY,
  COMMAND_OPEN_SCHEDULE,
  COMMAND_OPEN_TOPICS,
} from "../shared/channels.js";

/** `apps/vscode/src/__tests__` -> `apps/vscode`. */
const PACKAGE_DIR = path.resolve(import.meta.dirname, "..", "..");

/** The extension manifest: the declaration the constants have to match. */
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
    // The display switches live in this memento. Activation binds it, and a
    // publish reads it, so a context without one is not a context this code can
    // run against; nothing stored is the state a fresh editor has.
    globalState: { get: () => undefined, update: async () => undefined },
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  };
}

/** One command under test: its id and the sentence a cold window shows. */
interface CommandCase {
  readonly command: string;
  readonly notice: string;
}

/** The three commands, in the order the activation registers them. */
const COMMANDS: readonly CommandCase[] = [
  { command: COMMAND_OPEN_SCHEDULE, notice: SCHEDULE_REFUSAL_NOTICES.NO_ENGINE },
  { command: COMMAND_OPEN_MEMORY, notice: MEMORY_REFUSAL_NOTICES.NO_ENGINE },
  { command: COMMAND_OPEN_TOPICS, notice: TOPICS_REFUSAL_NOTICES.NO_ENGINE },
];

describe("the domain commands: registration and the manifest", () => {
  beforeEach(() => {
    editor.reset();
    extension.setPanelOpener(undefined);
  });

  afterEach(() => {
    extension.setPanelOpener(undefined);
  });

  it("declares each command, its activation event and the constant together", () => {
    // A palette entry with no activation event only works once something else
    // started the shell, and a command registered under a second spelling is a
    // click that does nothing. The three have to agree.
    expect(new Set(COMMANDS.map(({ command }) => command)).size).toBe(COMMANDS.length);

    for (const { command } of COMMANDS) {
      expect(MANIFEST.activationEvents).toContain(`onCommand:${command}`);
      expect(MANIFEST.contributes.commands.map((entry) => entry.command)).toContain(command);
    }
  });

  it("registers all three commands when activation runs", () => {
    expect(editor.commands.size).toBe(0);

    extension.activate(context() as never);

    // Registration, not startup: the palette, a keybinding or a link can call
    // each of these ids only after activation wired it.
    for (const { command } of COMMANDS) {
      expect(editor.commands.has(command)).toBe(true);
    }
  });

  it("shows each command's own sentence for the missing engine in a cold window", () => {
    extension.activate(context() as never);

    for (const { command } of COMMANDS) {
      editor.commands.get(command)?.();
    }

    // Activation starts no engine, so the one fact each command can name is the
    // connection: the reader is told to connect it, not shown an empty tab. The
    // sentences differ per page, so one page cannot answer for another.
    expect(editor.notifications).toEqual(COMMANDS.map(({ notice }) => notice));
  });
});
