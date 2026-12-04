/**
 * The settings page's subject at the composition root: the pane it was opened
 * from, not the window's default conversation.
 *
 * Why this case is at the controller
 *   `settings-origin` proves the capture and the fence, and the settings link
 *   proves the message. Neither can prove that opening the settings page while a
 *   conversation tab is in front actually follows that tab -- that is one wiring
 *   decision in the controller, and it is the half of the chain a bug leaves
 *   behind while every unit below it stays green.
 */

import { afterEach, describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createController, type ControllerOptions } from "../controller.js";
import type { CoreHost } from "../core-host.js";
import { defaultEngineHome } from "../host-port.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";
import { canonicalHomeKey } from "../settings-first-tier.js";
import { readSettingsPanelMessage } from "../../shared/settings-panel.js";

/** The storage root every case uses. */
const STORAGE = "/storage";
/** The home the shell serves before any persisted choice is read. */
const HOME = canonicalHomeKey(defaultEngineHome(STORAGE));
/** The conversation the front pane shows. */
const PANE = { agentId: "agent-ada", conversationId: "conversation-1" };

/** Messages the last posted document received. */
const posted: unknown[] = [];
/** The link the controller built for the settings page, when it opened one. */
let settingsLink: PanelLink | null = null;
/** What the fake panel host reports as the front conversation. */
let activeScope: { home: string; agentId: string; conversationId: string } | null = null;

/** A child pipe that starts and answers without a process. */
function fakeCore(): CoreHost {
  return {
    async start(): Promise<void> {
      return undefined;
    },
    async invoke(_call: CommandCall): Promise<CommandReply> {
      return { ok: true, completion: "answered", data: {} } as CommandReply;
    },
    async secure(): Promise<string | undefined> {
      return undefined;
    },
    async stop(): Promise<void> {
      return undefined;
    },
    announce(): boolean {
      return true;
    },
    sessionRequest(): boolean {
      return true;
    },
    bindScope(): boolean {
      return true;
    },
    onFrame: () => () => undefined,
    onStatus: () => () => undefined,
    onLog: () => () => undefined,
  };
}

/** The panel host the controller drives, reduced to what a scope case reads. */
function fakePanel(link: PanelLinkFactory): PanelHost {
  return {
    open(pageId = "conversation", _params = {}, _column, _home): void {
      // One settings instance: a second open reveals the open document, which is
      // why the controller's context push -- not a new link -- has to carry a
      // moved subject.
      if (pageId !== "settings" || settingsLink !== null) return;

      settingsLink = link(
        { webview: { postMessage: (message: unknown) => posted.push(message) } } as never,
        "settings",
        null,
        {},
      );
    },
    activeConversationScope: () => activeScope,
    async close(): Promise<void> {
      return undefined;
    },
  };
}

/** One controller over the fakes. */
function controllerOf(overrides: Partial<ControllerOptions> = {}) {
  return createController({
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: STORAGE,
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "en",
    folders: [{ uri: { fsPath: "/workspace" } }],
    homeDir: "/home",
    settings: { read: async () => undefined, write: async () => undefined },
    pathEnv: "",
    log: {
      write: () => undefined,
      event: () => undefined,
      failure: () => undefined,
      show: () => undefined,
      droppedLines: 0,
    },
    status: { set: () => undefined, apply: () => undefined, state: "inactive" },
    core: fakeCore(),
    createPanel: (link) => fakePanel(link),
    ...overrides,
  });
}

/** Wait for the assembly's promise chains to run out. */
async function until(done: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (done()) return;

    await new Promise<void>((resolve) => {
      setTimeout(resolve, 1);
    });
  }
}

/** Ask the settings document for its context and read the answer. */
async function contextAnswer(link: PanelLink): Promise<Record<string, unknown>> {
  link.receive({ kind: "settings.context.read", requestId: "ctx-1" });

  await until(() => posted.length > 0);

  const message = posted.at(-1);

  expect(readSettingsPanelMessage(message as never)).not.toBeNull();

  return message as Record<string, unknown>;
}

afterEach(() => {
  posted.length = 0;
  settingsLink = null;
  activeScope = null;
});

describe("the settings page's subject at the composition root", () => {
  it("follows the front conversation pane when the settings page opens", async () => {
    activeScope = { home: HOME, ...PANE };
    const controller = controllerOf();

    // A conversation tab opened by the reader's own row is the pane in front.
    controller.open("conversation", PANE);
    controller.open("settings");

    await until(() => settingsLink !== null);

    const message = await contextAnswer(settingsLink as PanelLink);

    // The front pane's pair, not the window's default conversation: a settings
    // page opened from a conversation is about that conversation.
    expect(message).toMatchObject({
      kind: "settings.context",
      scope: PANE,
      generation: 0,
    });

    await controller.close();
  });

  it("answers no scope when no conversation is open at all", async () => {
    activeScope = null;
    const controller = controllerOf();

    controller.open("settings");

    await until(() => settingsLink !== null);

    const message = await contextAnswer(settingsLink as PanelLink);

    expect(message).toMatchObject({ kind: "settings.context", scope: null });

    await controller.close();
  });

  it("moves the already open settings page to a second front pane", async () => {
    activeScope = { home: HOME, ...PANE };
    const controller = controllerOf();

    controller.open("conversation", PANE);
    controller.open("settings");

    await until(() => settingsLink !== null);

    const link = settingsLink as PanelLink;

    expect((await contextAnswer(link))["scope"]).toEqual(PANE);

    // The reader switches to another conversation tab and opens settings again:
    // the same document is revealed, so the push is the only way it learns the
    // page now answers for the second conversation.
    activeScope = { home: HOME, agentId: "agent-bo", conversationId: "conversation-2" };
    controller.open("settings");

    await until(() => {
      const message = posted.at(-1);

      return (
        (message as { kind?: unknown } | null)?.kind === "settings.context" &&
        (message as { scope?: { agentId?: unknown } }).scope?.agentId === "agent-bo"
      );
    });

    const message = (await contextAnswer(link)) as {
      readonly scope?: { readonly agentId?: unknown };
    };

    expect(message).toMatchObject({
      scope: { agentId: "agent-bo", conversationId: "conversation-2" },
    });

    await controller.close();
  });
});
