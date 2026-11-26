/**
 * The display preference over the panel channel: out, in, and back again.
 *
 * Three claims, each about a step that can silently do nothing:
 *
 * - the host publishes what it has stored when a document announces itself, and
 *   only then: a `postMessage` into a document that has not started listening is
 *   a message nobody receives;
 * - a change from the panel reaches the store, and survives a restart because
 *   the store's close is what flushes it;
 * - a value outside the three densities and the four combinations is refused
 *   rather than stored, because a file holding it would make the next panel boot
 *   into an appearance no build assembled.
 *
 * The panel is doubled, not launched, and so is the editor: the link factory the
 * assembly hands over is driven directly with the messages a document posts.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreFrame, CoreStatusSnapshot } from "../../core/ipc.js";
import type { CoreHost } from "../core-host.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";
import { DISPLAY_PREF_KEYS } from "../panel-messages.js";

/** A `WebviewPanel` as far as the link's own `postMessage` needs. */
const webview = {
  posted: [] as unknown[],

  postMessage(message: unknown): void {
    webview.posted.push(message);
  },
};

/** The one panel this suite creates, and the directions it was handed. */
const panel = {
  link: null as PanelLink | null,

  reset(): void {
    panel.link = null;
  },

  /**
   * @param link the factory the assembly hands the panel host
   * @returns a host that builds the directions the moment it opens
   */
  double(link?: PanelLinkFactory): PanelHost {
    return {
      open(): void {
        if (panel.link === null && link !== undefined)
          panel.link = link({ webview } as never, "conversation", null);
      },
      async close(): Promise<void> {
        // The real host disposes the panel, which disposes the link; the next
        // controller in a restart case has to build its own directions.
        panel.link = null;
      },
    };
  },
};

/** The core pipe, answering the calls the assembly makes while it starts. */
const core = {
  announcements: [] as { appVersion: string; bridgeVersion: string }[],
  sessionRequests: [] as string[],

  reset(): void {
    core.announcements.length = 0;
  },

  double(): CoreHost {
    return {
      async start(): Promise<void> {
        // Nothing starts: the engine search refuses the configured setting, which
        // is the same path a machine with no engine takes.
      },
      async invoke(call: CommandCall): Promise<CommandReply> {
        return { ok: true, completion: "answered", data: { seen: call.capability } };
      },
      async secure(): Promise<string | undefined> {
        return undefined;
      },
      async stop(): Promise<void> {},
      announce(appVersion: string, bridgeVersion: string): boolean {
        core.announcements.push({ appVersion, bridgeVersion });

        return true;
      },
      sessionRequest(payload: string): boolean {
        core.sessionRequests.push(payload);

        return true;
      },
      onFrame(): () => void {
        return () => undefined;
      },
      onStatus(): () => void {
        return () => undefined;
      },
      onLog(): () => void {
        return () => undefined;
      },
    };
  },
};

/** The diagnostic codes the assembly and the readers wrote. */
const codes: string[] = [];

/**
 * The status bar double: the assembly reads its state back to spell a phase.
 *
 * @returns the sink
 */
function statusDouble(): Pick<ControllerOptions["status"], "set" | "apply" | "state"> {
  return {
    state: "inactive",
    set(): void {},
    apply(): void {},
  } as never;
}

/** Storage roots a case created, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * @returns a fresh temp root this suite owns
 */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-display-prefs-"));

  roots.push(root);

  return root;
}

/**
 * The options every case starts from.
 *
 * The engine setting is a relative path, so the resolver refuses it and no child
 * is ever forked; every other collaborator is a double.
 *
 * @param root the storage root the preference file lives under
 * @returns the assembly's options
 */
function options(root: string): ControllerOptions {
  return {
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: root,
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "zh-cn",
    folders: [{ uri: { fsPath: "/workspace" } }],
    homeDir: "/home",
    settings: {
      read: async () => "not-an-absolute-path",
      write: async () => undefined,
    },
    pathEnv: "",
    log: {
      write: () => undefined,
      event: (code: string) => codes.push(code),
      failure: (code: string) => codes.push(code),
      show: () => undefined,
      droppedLines: 0,
    },
    status: statusDouble() as never,
    createPanel: (link) => panel.double(link),
    core: core.double(),
  };
}

/**
 * The messages of one kind the panel was posted, in order.
 *
 * @param kind the message kind to read
 * @returns those messages
 */
function postedOfKind(kind: string): Record<string, unknown>[] {
  return webview.posted.filter(
    (message) => (message as { kind?: unknown }).kind === kind,
  ) as Record<string, unknown>[];
}

/** The announcement a document posts after it sees `boot`. */
const ANNOUNCEMENT = { kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" } as const;

beforeEach(() => {
  webview.posted.length = 0;
  codes.length = 0;
  core.reset();
  panel.reset();
});

describe("the display preference over the panel channel", () => {
  it("publishes only once the document has announced itself", async () => {
    const controller = createController(options(makeRoot()));

    await controller.prefs.ready;

    controller.open();

    // Nothing is stored, so there is nothing to correct with -- and the document
    // has not started listening yet, so a publish would be a message nobody
    // receives. Both reasons for the same silence.
    expect(postedOfKind("display.prefs")).toEqual([]);

    panel.link?.receive(ANNOUNCEMENT);

    expect(postedOfKind("display.prefs")).toEqual([{ kind: "display.prefs" }]);
    expect(core.announcements).toEqual([{ appVersion: "0.1.0", bridgeVersion: "1" }]);

    await controller.close();
  });

  it("stores a change and restores it after a restart", async () => {
    const root = makeRoot();
    const controller = createController(options(root));

    await controller.prefs.ready;
    controller.open();

    panel.link?.receive(ANNOUNCEMENT);
    panel.link?.receive({
      kind: "display.prefs.set",
      theme: { mode: "dark", contrast: "high" },
      fontScale: "l",
    });

    // Memory first, the way the store works: a read after a change is answered
    // without waiting for a byte to move.
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeMode)).toBe("dark");
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeContrast)).toBe("high");
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.fontScale)).toBe("l");

    // Closing is the durability boundary: a change made moments before it has to
    // reach the file, or the choice is lost with the window.
    await controller.close();

    panel.reset();
    webview.posted.length = 0;

    const restarted = createController(options(root));

    await restarted.prefs.ready;
    restarted.open();

    panel.link?.receive(ANNOUNCEMENT);

    expect(postedOfKind("display.prefs")).toEqual([
      { kind: "display.prefs", theme: { mode: "dark", contrast: "high" }, fontScale: "l" },
    ]);

    await restarted.close();
  });

  it("refuses a change this build cannot paint", async () => {
    const controller = createController(options(makeRoot()));

    await controller.prefs.ready;
    controller.open();

    panel.link?.receive({ kind: "display.prefs.set", theme: { mode: "dark" }, fontScale: "l" });
    panel.link?.receive({
      kind: "display.prefs.set",
      theme: { mode: "sepia", contrast: "high" },
      fontScale: "l",
    });
    panel.link?.receive({
      kind: "display.prefs.set",
      theme: { mode: "dark", contrast: "high" },
      fontScale: "xl",
    });
    panel.link?.receive({ kind: "display.prefs.set" });

    // Nothing was written, and each refusal is in the log: a change that was
    // dropped silently would look like a store that forgot it.
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeMode)).toBeUndefined();
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeContrast)).toBeUndefined();
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.fontScale)).toBeUndefined();
    expect(codes.filter((code) => code === "PANEL_DISPLAY_PREFS_REFUSED")).toHaveLength(4);

    // A refusal must not wedge the channel: the next valid pair is still stored.
    panel.link?.receive({
      kind: "display.prefs.set",
      theme: { mode: "light", contrast: "high" },
      fontScale: "s",
    });

    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeMode)).toBe("light");
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.themeContrast)).toBe("high");
    expect(controller.prefs.get(DISPLAY_PREF_KEYS.fontScale)).toBe("s");

    await controller.close();
  });
});
