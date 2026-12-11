/**
 * The panel seam: the installed opener and the four verbs that reach it.
 *
 * The editor API is mocked because these functions exist to call it; the opener
 * is a recording double. What the cases pin is the seam's contract -- an absent
 * opener is a logged refusal, a throwing one is a logged failure with no
 * exception escaping, and the beside verb splits before it opens so the new
 * column exists first.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellLog } from "../log.js";

const host = vi.hoisted(() => ({ commands: [] as string[] }));

vi.mock("vscode", () => ({
  commands: {
    executeCommand: async (command: string) => {
      host.commands.push(command);

      return undefined;
    },
  },
  window: { tabGroups: { activeTabGroup: { viewColumn: 3 } } },
}));

const {
  currentPanelOpener,
  openPanel,
  openPanelBeside,
  openPanelPage,
  openSettingsPanel,
  setPanelOpener,
  takePanelOpener,
} = await import("../panel-entry.js");
const { setShellLog, setStatusBar } = await import("../extension-state.js");

/** The codes and lines this case's log received, in order. */
const events: string[] = [];

/** A log that appends into the shared list. */
function makeLog(): ShellLog {
  return {
    write: (line) => events.push(`write:${line}`),
    event: (code) => events.push(code),
    failure: (code) => events.push(code),
    show: () => events.push("show"),
    droppedLines: 0,
  };
}

/** What one case's opener recorded, in order. */
interface Opened {
  readonly calls: { pageId: string; params: Readonly<Record<string, unknown>>; column?: number }[];
  /** How many bare opens the verb reached. */
  opens: number;
}

/** An opener that records what it was asked to show. */
function opener(record: Opened, options: { throwOnOpen?: boolean } = {}) {
  return {
    open: () => {
      if (options.throwOnOpen === true) throw new Error("the webview could not be created");

      record.opens += 1;
    },
    openInstance: (pageId: string, params: Readonly<Record<string, unknown>>, column?: number) => {
      record.calls.push({ pageId, params, ...(column === undefined ? {} : { column }) });
    },
  };
}

beforeEach(() => {
  events.length = 0;
  host.commands.length = 0;
  setShellLog(makeLog());
  setStatusBar(undefined);
  setPanelOpener(undefined);
});

describe("the opener seam", () => {
  it("installs, reports and removes one opener", () => {
    const record: Opened = { calls: [], opens: 0 };
    const installed = opener(record);

    setPanelOpener(installed);

    expect(currentPanelOpener()).toBe(installed);
    expect(takePanelOpener()).toBe(installed);
    expect(currentPanelOpener()).toBeUndefined();
  });
});

describe("opening the panel", () => {
  it("logs the click before the seam and opens the installed panel", () => {
    const record: Opened = { calls: [], opens: 0 };

    setPanelOpener(opener(record));
    openPanel();

    expect(events).toContain("PANEL_OPEN_REQUESTED");
    expect(record.opens).toBe(1);
  });

  it("answers a missing opener with a logged refusal instead of throwing", () => {
    expect(() => openPanel()).not.toThrow();
    expect(events).toContain("PANEL_OPEN_REQUESTED");
    expect(events.some((event) => event.startsWith("write:the panel is not wired"))).toBe(true);
  });

  it("turns a thrown panel failure into a log line rather than an exception", () => {
    setPanelOpener(opener({ calls: [], opens: 0 }, { throwOnOpen: true }));

    expect(() => openPanel()).not.toThrow();
    expect(events).toContain("PANEL_OPEN_FAILED");
  });
});

describe("opening one page", () => {
  it("routes the settings command to the settings page", () => {
    const record: Opened = { calls: [], opens: 0 };

    setPanelOpener(opener(record));
    openSettingsPanel();

    expect(record.calls).toEqual([{ pageId: "settings", params: {} }]);
  });

  it("passes the requested page and its place inside it", () => {
    const record: Opened = { calls: [], opens: 0 };

    setPanelOpener(opener(record));
    openPanelPage("context", { section: "usage" });

    expect(record.calls).toEqual([{ pageId: "context", params: { section: "usage" } }]);
  });

  it("refuses a build whose opener cannot name an instance", () => {
    setPanelOpener({ open: () => undefined });

    openSettingsPanel();

    expect(events.some((event) => event.startsWith("write:the settings panel is not wired"))).toBe(
      true,
    );
  });
});

describe("opening a second panel", () => {
  it("splits the active group before it asks for the page", async () => {
    const record: Opened = { calls: [], opens: 0 };

    setPanelOpener(opener(record));

    await openPanelBeside();

    expect(host.commands).toEqual(["workbench.action.splitEditorRight"]);
    expect(record.calls).toEqual([
      { pageId: "conversation", params: { split: true, splitOf: "right" } },
    ]);
  });

  it("opens the conversation it is already showing beside itself", async () => {
    const record: Opened = { calls: [], opens: 0 };
    const selected = { agentId: "agent-a", conversationId: "conversation-a" };

    setPanelOpener({ ...opener(record), activeConversation: () => selected });

    await openPanelBeside();

    expect(host.commands).toEqual(["workbench.action.newGroupRight"]);
    expect(record.calls).toEqual([
      {
        pageId: "conversation",
        params: { ...selected, split: true, splitOf: "right" },
        column: 3,
      },
    ]);
  });
});
