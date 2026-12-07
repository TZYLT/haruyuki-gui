/**
 * The search command: its registration, the sentence each refusal produces, and
 * the scope the page opener receives.
 *
 * The editor is mocked, not launched, for the two cases that need it: that
 * `activate` registered the command the manifest declares, and what the command
 * does in a window where no engine is running. The handler cases drive
 * `createSearchCommand` directly over a fake controller, because which Agent and
 * conversation the window is on is the entry's own decision -- the refusals it
 * produces and the page it opens are what this file pins.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PageId } from "@haruyuki/ui";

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
      // The engine search reads one setting through this. Answering the declared
      // default keeps every rung a refusal, so no case here touches the disk.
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
      // The search command's refusal surface: recorded, never drawn.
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
import type { ShellLog } from "../host/log.js";
import { SEARCH_REFUSAL_NOTICES, createSearchCommand } from "../host/search-command.js";
import {
  createSearchEntry,
  type SearchEntryConnection,
  type SearchEntryController,
  type SearchEntryScope,
} from "../host/search-entry.js";
import { canonicalHomeKey } from "../host/settings-first-tier.js";
import { COMMAND_OPEN_SEARCH } from "../shared/channels.js";

/** `apps/vscode/src/__tests__` -> `apps/vscode`. */
const PACKAGE_DIR = path.resolve(import.meta.dirname, "..", "..");

/** The extension manifest: the declaration the constant has to match. */
const MANIFEST = JSON.parse(readFileSync(path.join(PACKAGE_DIR, "package.json"), "utf8")) as {
  activationEvents: string[];
  contributes: { commands: { command: string }[] };
};

const HOME = "J:\\engine-home";
const OTHER_HOME = "J:\\other-home";
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-grace";
const CONVERSATION = "conv-1";

/** The confirmed scope a healthy window opens. */
const SCOPE: SearchEntryScope = { home: HOME, agentId: AGENT, conversationId: CONVERSATION };

/** The connected engine that serves the canonical spelling of {@link HOME}. */
const CONNECTED: SearchEntryConnection = { home: canonicalHomeKey(HOME), phase: "connected" };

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

/** A log that keeps the codes a case asserts on. */
function recordingLog(): ShellLog & { readonly codes: string[] } {
  const codes: string[] = [];

  return {
    codes,
    write: () => undefined,
    event: (code) => {
      codes.push(code);
    },
    failure: (code) => {
      codes.push(code);
    },
    show: () => undefined,
    droppedLines: 0,
  };
}

/** The facts a fake controller answers; an absent member takes the healthy value. */
interface Facts {
  readonly focused?: SearchEntryScope | null;
  readonly focusedThrows?: boolean;
  readonly connection?: SearchEntryConnection;
  readonly agent?: string | null;
  readonly active?: SearchEntryScope | null;
}

/** Build the narrow controller slice over fixed facts. */
function controllerOf(facts: Facts = {}): SearchEntryController {
  const connection = facts.connection ?? CONNECTED;
  const agent = facts.agent === undefined ? AGENT : facts.agent;
  const active = facts.active === undefined ? SCOPE : facts.active;

  return {
    focused(): SearchEntryScope | null {
      if (facts.focusedThrows === true) throw new Error("the workspace scope is gone");

      return facts.focused === undefined ? SCOPE : facts.focused;
    },
    connection(): SearchEntryConnection {
      return connection;
    },
    selectedAgent(): string | null {
      return agent;
    },
    activeConversation(): SearchEntryScope | null {
      return active;
    },
  };
}

/** One request the page opener carried. */
interface Asked {
  readonly pageId: PageId;
  readonly params: Readonly<Record<string, unknown>>;
}

/** One refusal case: the facts, the code they must produce and the sentence. */
type RefusalCase = {
  readonly facts: Facts;
  readonly code: keyof typeof SEARCH_REFUSAL_NOTICES;
};

describe("the search command: registration and the manifest", () => {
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
    expect(MANIFEST.activationEvents).toContain(`onCommand:${COMMAND_OPEN_SEARCH}`);
    expect(MANIFEST.contributes.commands.map((entry) => entry.command)).toContain(
      COMMAND_OPEN_SEARCH,
    );
  });

  it("registers the command when activation runs", () => {
    expect(editor.commands.size).toBe(0);

    extension.activate(context() as never);

    // Registration, not startup: activation may build the assembly, but this is
    // the entry the palette, a keybinding or a link will call.
    expect(editor.commands.has(COMMAND_OPEN_SEARCH)).toBe(true);
  });

  it("shows the sentence for the missing fact when the registered command runs", () => {
    extension.activate(context() as never);
    editor.commands.get(COMMAND_OPEN_SEARCH)?.();

    // Activation starts no engine, so the one fact the command can name is the
    // connection: the reader is told to connect it, not shown an empty tab.
    expect(editor.notifications).toEqual([SEARCH_REFUSAL_NOTICES.NO_ENGINE]);
  });
});

describe("the search command: refusals and the page it opens", () => {
  /** Run the handler over one set of facts and report what the reader saw. */
  function run(
    facts: Facts,
    opener?: (pageId: PageId, params: Readonly<Record<string, unknown>>) => void,
  ): { readonly asked: Asked[]; readonly notices: string[]; readonly codes: string[] } {
    const asked: Asked[] = [];
    const notices: string[] = [];
    const log = recordingLog();

    const handler = createSearchCommand(
      controllerOf(facts),
      (pageId, params) => {
        asked.push({ pageId, params });

        opener?.(pageId, params);
      },
      (message) => {
        notices.push(message);
      },
      log,
    );

    handler();

    return { asked, notices, codes: log.codes };
  }

  it("names each missing fact with its own sentence and opens nothing", () => {
    const cases: readonly RefusalCase[] = [
      // The window is in no conversation, so the scope reader answers `null` and
      // each narrower fact explains it.
      { facts: { focused: null, connection: { home: "", phase: "idle" } }, code: "NO_ENGINE" },
      { facts: { focused: null, connection: { home: "", phase: "connected" } }, code: "NO_HOME" },
      {
        facts: {
          focused: null,
          connection: { home: canonicalHomeKey(HOME), phase: "connected" },
          active: { ...SCOPE, home: OTHER_HOME },
        },
        code: "NO_HOME",
      },
      { facts: { focused: null, agent: null }, code: "NO_AGENT" },
      { facts: { focused: null, active: null }, code: "NO_CONVERSATION" },
      {
        facts: { focused: null, active: { ...SCOPE, agentId: OTHER_AGENT } },
        code: "SCOPE_UNSETTLED",
      },
      { facts: { focusedThrows: true }, code: "SCOPE_UNREADABLE" },
    ];

    for (const { facts, code } of cases) {
      const result = run(facts);

      expect(result.asked, code).toEqual([]);
      expect(result.notices, code).toEqual([SEARCH_REFUSAL_NOTICES[code]]);
    }
  });

  it("reports an opener that threw as a failure, with its own sentence", () => {
    const result = run({}, () => {
      throw new Error("the panel host refused the page");
    });

    expect(result.asked).toHaveLength(1);
    expect(result.notices).toEqual([SEARCH_REFUSAL_NOTICES.OPEN_FAILED]);
    expect(result.codes).toContain("SEARCH_COMMAND_REFUSED");
  });

  it("hands the confirmed Agent and conversation to the page opener", () => {
    const result = run({});

    expect(result.asked).toEqual([
      { pageId: "search", params: { home: HOME, agentId: AGENT, conversationId: CONVERSATION } },
    ]);
    expect(result.notices).toEqual([]);
    expect(result.codes).not.toContain("SEARCH_COMMAND_REFUSED");
  });

  it("keeps one distinct sentence per refusal code", () => {
    const sentences = Object.values(SEARCH_REFUSAL_NOTICES);

    // A code mapped to another code's sentence would tell the reader to fix the
    // wrong thing, which is worse than saying nothing.
    expect(new Set(sentences).size).toBe(sentences.length);
    expect(sentences.every((sentence) => sentence.length > 0)).toBe(true);
  });
});

describe("the search entry: the page the command opens", () => {
  it("is the shared page at the one scope the workspace confirmed", () => {
    // The command layers a notification over this entry; the entry is what names
    // the page, so the id is pinned here rather than in a literal at the command.
    const asked: Asked[] = [];
    const entry = createSearchEntry({
      controller: controllerOf(),
      openPage: (pageId, params) => {
        asked.push({ pageId, params });
      },
    });

    expect(entry.open()).toEqual({ kind: "opened", page: "search", scope: SCOPE });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.pageId).toBe("search");
  });
});
