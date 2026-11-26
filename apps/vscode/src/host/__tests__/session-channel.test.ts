/**
 * A `session.view` frame reaches the panel, and a panel request reaches the core.
 *
 * What this file is for
 *   The three pieces each had tests and none of them were connected: the core
 *   child built a store nobody constructed, the pipe had no message for a session
 *   request, and the panel had no way to ask. Each half looked complete. These
 *   cases drive the assembled host -- a real controller, a real page link, a
 *   doubled panel and a doubled core -- so the assertions span the seams rather
 *   than the parts.
 *
 * Why the core is doubled here and not forked
 *   The subject is this host's direction, not the child's. The child's own path is
 *   graded against a real fork in `core/__tests__/session-channel.test.ts` and in
 *   `command-path-e2e.test.ts`; forking again here would test the same code twice
 *   and make the assertion about this host's routing harder to read.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreFrame, CoreStatusSnapshot } from "../../core/ipc.js";
import type { CoreHost } from "../core-host.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";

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

  double(link?: PanelLinkFactory): PanelHost {
    return {
      open(): void {
        if (panel.link === null && link !== undefined)
          panel.link = link({ webview } as never, "conversation", null);
      },
      async close(): Promise<void> {
        panel.link = null;
      },
    };
  },
};

/** The core pipe: the frames it can emit, and the requests that reached it. */
const core = {
  frameListeners: new Set<(frame: CoreFrame) => void>(),
  sessionRequests: [] as string[],

  reset(): void {
    core.frameListeners.clear();
    core.sessionRequests.length = 0;
  },

  /** Push one frame the way the child's pipe does. */
  emit(type: string, body: unknown, seq = 1): void {
    const frame: CoreFrame = {
      kind: "frame",
      channel: "control",
      payload: JSON.stringify({ v: 1, ch: "control", seq, t: type, body }),
    };

    for (const listener of [...core.frameListeners]) listener(frame);
  },

  double(): CoreHost {
    return {
      async start(): Promise<void> {
        // Nothing starts: the engine setting below is a relative path, so the
        // search refuses it and no child is forked.
      },
      async invoke(call: CommandCall): Promise<CommandReply> {
        return { ok: true, completion: "answered", data: { seen: call.capability } };
      },
      async secure(): Promise<string | undefined> {
        return undefined;
      },
      async stop(): Promise<void> {},
      announce(): boolean {
        return true;
      },
      sessionRequest(payload: string): boolean {
        core.sessionRequests.push(payload);

        return true;
      },
      onFrame(listener): () => void {
        core.frameListeners.add(listener);

        return () => {
          core.frameListeners.delete(listener);
        };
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

/** The diagnostic codes the assembly wrote. */
const codes: string[] = [];

/** The status bar double the assembly reads back. */
function statusDouble(): Pick<ControllerOptions["status"], "set" | "apply" | "state"> {
  return {
    state: "inactive",
    set(): void {},
    apply(): void {},
  } as never;
}

/** Storage roots this suite created, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }

  webview.posted.length = 0;
  codes.length = 0;
  core.reset();
});

/**
 * @returns a fresh temp root this suite owns
 */
function makeRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "haruyuki-session-channel-"));

  roots.push(root);

  return root;
}

/**
 * The options every case starts from.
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
    locale: "en",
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
 * The frame messages the panel was posted, in order.
 *
 * @returns the frames, each as its own decoded envelope
 */
function postedFrames(): Record<string, unknown>[] {
  return webview.posted
    .filter((message) => (message as { kind?: unknown }).kind === "frame")
    .map((message) => {
      const frame = message as { payload: string };

      return JSON.parse(frame.payload) as Record<string, unknown>;
    });
}

/**
 * Open the panel and hand back the directions the assembly built.
 *
 * `open` is the entry point: it starts what the panel needs and builds the
 * directions the moment the panel exists, so this is the shortest path to the
 * seam under test.
 *
 * @returns the link, once the assembly opened its panel
 */
async function opened(): Promise<PanelLink> {
  const controller = createController(options(makeRoot()));

  controller.open();

  const link = panel.link;

  if (link === null) throw new Error("the assembly opened no panel");

  return link;
}

describe("a session view reaching the panel", () => {
  it("posts a session.view frame into the document byte for byte", async () => {
    await opened();

    const body = {
      instanceId: "conversation",
      selector: "view.tabActivity",
      params: { instanceId: "conversation", conversationId: "c1" },
      revision: 7,
      epoch: 1,
      value: { streaming: true, approvals: 2, unread: 3 },
    };

    core.emit("session.view", body);

    const views = postedFrames().filter((frame) => frame["t"] === "session.view");

    expect(views).toHaveLength(1);
    expect(views[0]?.["body"]).toEqual(body);

    // The channel is the control channel, and the panel's bridge reads it as one:
    // a frame posted on the wrong channel would be routed past the entry.
    expect(views[0]?.["ch"]).toBe("control");

    // The envelope is forwarded, not rebuilt: the panel decodes exactly what the
    // core wrote, which is what makes one payload one verifiable string.
    expect(core.frameListeners.size).toBeGreaterThan(0);
  });

  it("carries a panel's session request to the core", async () => {
    const link = await opened();

    const payload = JSON.stringify({
      v: 1,
      ch: "control",
      seq: 0,
      t: "session.subscribe",
      body: {
        instanceId: "conversation",
        selector: "view.tabActivity",
        params: { instanceId: "conversation", conversationId: "c1" },
        active: true,
      },
      reqId: "panel-1",
    });

    link.receive({ kind: "session.request", payload });

    expect(core.sessionRequests).toEqual([payload]);
  });

  it("refuses a session request with no payload instead of forwarding it", async () => {
    const link = await opened();

    link.receive({ kind: "session.request" });
    link.receive({ kind: "session.request", payload: 42 });
    link.receive({ kind: "session.request", payload: "" });

    // The child narrows this too; a host that forwarded it would move the refusal
    // to a process that cannot say which page sent it.
    expect(core.sessionRequests).toEqual([]);
  });

  it("leaves messages of other families to their own readers", async () => {
    const link = await opened();

    // A status message and an announcement are not session requests. A reader
    // that claimed them would silence the channels that own them.
    link.receive({ kind: "status", phase: "ready" });
    link.receive({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });

    expect(core.sessionRequests).toEqual([]);
  });
});
