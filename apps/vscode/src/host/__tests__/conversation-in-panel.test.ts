/**
 * The conversation feed as the panel really reaches it: through the assembly.
 *
 * The feed and the channel have suites of their own; what only this case can
 * show is the wiring between them and the composition root:
 *
 * - the identity is published on the document's own announcement, not when the
 *   child becomes ready -- a `postMessage` into a document that has not started
 *   listening is a message nobody receives;
 * - a history request from the panel is routed through the panel link and comes
 *   back on the same channel, correlated by the id the panel minted;
 * - a request whose id is unusable is refused without taking the link down.
 *
 * The panel and the editor are doubled, and the engine is a real directory under
 * the OS temp directory, because the resolver is a filesystem check: a build that
 * resolved nothing would never start a child, and this suite is about what
 * happens after one did.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreHost, StatusListener } from "../core-host.js";
import { createController, type ControllerOptions } from "../controller.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "../panel.js";
import { createStatusBar } from "../status.js";
import { TESTED_ENGINE_VERSION } from "../../shared/version.js";

/** Temp roots created by a case, removed afterwards. */
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

/**
 * @param prefix a name for the temp directory
 * @returns a fresh temp root this suite owns
 */
function makeRoot(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));

  roots.push(root);

  return root;
}

/**
 * Write an engine package with the entries the resolver requires.
 *
 * @param parent the directory to create it under
 * @returns the package directory
 */
function makeEngine(parent: string): string {
  const dir = join(parent, "engine");

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "haruyuki.js"), "// entry\n", "utf8");
  mkdirSync(join(dir, "node_modules"), { recursive: true });
  writeFileSync(
    join(dir, "package.json"),
    JSON.stringify({ name: "haruyuki", version: TESTED_ENGINE_VERSION }),
    "utf8",
  );

  return dir;
}

/** One page of history, newest first, as the wire pages it. */
const PAGE = {
  messages: [{ id: "m-1", message_type: "assistant_message", content: "a turn from the engine" }],
  has_more: false,
  next_before: null,
};

/**
 * One assembled controller over a doubled panel and a doubled child.
 *
 * @param capabilities the answers the fake child gives, by capability
 * @returns the controller, the panel link and the messages the panel received
 */
interface Harness {
  readonly controller: ReturnType<typeof createController>;
  readonly posted: unknown[];
  readonly calls: string[];
  /** The calls themselves, by capability, so a body can be inspected. */
  readonly sent: Record<string, CommandCall | undefined>;
  readonly link: () => PanelLink | null;
}

/**
 * @param answers one reply per capability
 * @returns the harness
 */
function createHarness(answers: Record<string, CommandReply>): Harness {
  const root = makeRoot("haruyuki-panel-conversation-");
  const engine = makeEngine(root);
  const posted: unknown[] = [];
  const calls: string[] = [];
  const sent: Record<string, CommandCall | undefined> = {};

  const webview = {
    postMessage(message: unknown): void {
      posted.push(message);
    },
  };

  let link: PanelLink | null = null;

  const panel: PanelHost = {
    open(pageId = "conversation", params = {}): void {
      // One document, as this double models it: an open re-creates the link the
      // way the host rebuilds the document for a page it is opened with.
      link = createLink({ webview } as never, pageId, null, params);
    },
    async close(): Promise<void> {
      link = null;
    },
  };

  let createLink: PanelLinkFactory = () => {
    throw new Error("the link factory was not installed");
  };

  const statusListeners = new Set<StatusListener>();
  const core: CoreHost = {
    async start(): Promise<void> {
      for (const listener of statusListeners) listener({ phase: "ready" });
    },
    async invoke(call: CommandCall): Promise<CommandReply> {
      calls.push(call.capability);
      sent[call.capability] = call;

      const answer = answers[call.capability];

      return answer ?? { ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" };
    },
    async secure(): Promise<string | undefined> {
      return undefined;
    },
    async stop(): Promise<void> {},
    announce(): boolean {
      return true;
    },
    sessionRequest(): boolean {
      return true;
    },
    onFrame(): () => void {
      return () => undefined;
    },
    onStatus(listener): () => void {
      statusListeners.add(listener);
      return () => {
        statusListeners.delete(listener);
      };
    },
    onLog(): () => void {
      return () => undefined;
    },
  };

  const options: ControllerOptions = {
    extensionPath: "/extension",
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
    storageRoot: makeRoot("haruyuki-panel-conversation-storage-"),
    ensureDirectory: () => undefined,
    toFileUri: (absPath) => ({ toString: () => `file://${absPath}` }),
    locale: "en",
    folders: [{ uri: { fsPath: root } }],
    homeDir: root,
    settings: {
      read: async () => engine,
      write: async () => undefined,
    },
    pathEnv: "",
    log: {
      write: () => undefined,
      event: () => undefined,
      failure: () => undefined,
      show: () => undefined,
      droppedLines: 0,
    },
    status: createStatusBar({
      item: { text: "", tooltip: undefined, command: undefined, show() {}, hide() {} },
      locale: "en",
    }),
    createPanel: (factory) => {
      createLink = factory;

      return panel;
    },
    core,
  };

  return {
    controller: createController(options),
    posted,
    calls,
    sent,
    link: () => link,
  };
}

/** The announcement a document posts after it sees `boot`. */
const ANNOUNCEMENT = { kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" } as const;

/**
 * The messages of one kind the panel was posted, in order.
 *
 * @param posted everything the panel received
 * @param kind the message kind to read
 * @returns those messages
 */
function postedOfKind(posted: readonly unknown[], kind: string): Record<string, unknown>[] {
  return posted.filter((message) => (message as { kind?: unknown }).kind === kind) as Record<
    string,
    unknown
  >[];
}

describe("the conversation feed in the assembled panel", () => {
  it("re-publishes the identity to a document that announces itself late", async () => {
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
    });

    const { controller, posted } = harness;

    controller.open();

    // The resolution settles while this document exists but before its script
    // has run. Whatever the settlement posted went to a document nobody was
    // listening in, which is what dropping it here stands for.
    await vi.waitFor(() => {
      expect(harness.calls).toContain("conversation.list");
    });

    posted.length = 0;

    harness.link()?.receive(ANNOUNCEMENT);

    expect(postedOfKind(posted, "conversation.identity")).toEqual([
      { kind: "conversation.identity", agentId: "a-first", conversationId: "default" },
    ]);

    await controller.close();
  });

  it("returns the engine's model catalogue to the conversation picker", async () => {
    const catalogue = {
      entries: [{ id: "row-1", handle: "provider/model", label: "Provider Model" }],
    };
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
      "model.list": { ok: true, completion: "answered", data: catalogue },
    });

    try {
      harness.controller.open();

      await vi.waitFor(() => {
        expect(harness.calls).toContain("conversation.list");
      });

      harness.link()?.receive(ANNOUNCEMENT);
      harness.link()?.receive({ kind: "conversation.model", requestId: "model-1", action: "list" });

      await vi.waitFor(() => {
        expect(postedOfKind(harness.posted, "conversation.model.result")).toEqual([
          {
            kind: "conversation.model.result",
            requestId: "model-1",
            result: {
              ok: true,
              value: [
                {
                  ...catalogue.entries[0],
                  effort: null,
                  effortOverrides: [],
                  isDefault: false,
                },
              ],
            },
          },
        ]);
      });
      expect(harness.sent["model.list"]).toEqual({ capability: "model.list", body: {} });
    } finally {
      await harness.controller.close();
    }
  });

  it("scopes a page to the conversation its params name, not the window's", async () => {
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
    });

    const { controller, posted } = harness;

    // The window settles on a-first/default before the page is asked for, as it
    // has whenever the composer that asks is on screen.
    controller.open();

    await vi.waitFor(() => {
      expect(harness.calls).toContain("conversation.list");
    });

    // The reading command names only the conversation it was sent from: the
    // params carry no agent. The link must take the owner from the window's pair
    // rather than fall back to the window's feed, which would answer for default.
    controller.open("context", { conversationId: "conv-b", section: "usage" });

    posted.length = 0;
    harness.link()?.receive(ANNOUNCEMENT);

    expect(postedOfKind(posted, "conversation.identity")).toEqual([
      { kind: "conversation.identity", agentId: "a-first", conversationId: "conv-b" },
    ]);

    await controller.close();
  });

  it("answers a history request over the panel link, under the panel's id", async () => {
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
      "message.list": { ok: true, completion: "answered", data: PAGE },
    });

    const { controller, posted } = harness;

    controller.open();

    await vi.waitFor(() => {
      expect(harness.calls).toContain("conversation.list");
    });

    harness.link()?.receive(ANNOUNCEMENT);
    harness.link()?.receive({ kind: "conversation.history.request", requestId: "panel-1" });

    await vi.waitFor(() => {
      expect(postedOfKind(posted, "conversation.history")).toHaveLength(1);
    });

    const reply = postedOfKind(posted, "conversation.history")[0];

    expect(reply?.["requestId"]).toBe("panel-1");
    expect(reply?.["error"]).toBeNull();

    const blocks = reply?.["blocks"] as { type: string; text?: string }[];

    expect(blocks.map((block) => (block.type === "text" ? block.text : block.type))).toEqual([
      "a turn from the engine",
    ]);

    await controller.close();
  });

  /**
   * The last hop of the approval chain, through the assembly.
   *
   * A panel document posts one answer; what has to come out the other side is a
   * command on the child's channel carrying the request id the bar answered and
   * the scope the request itself named. The reading, the narrowing and the
   * envelope are the module's own; the route from a document to that module is
   * what only the assembly can show.
   */
  it("carries an answered approval to the child as a send the engine can read", async () => {
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
      "message.send": { ok: true, completion: "accepted" },
    });

    const { controller } = harness;

    controller.open();

    await vi.waitFor(() => {
      expect(harness.calls).toContain("conversation.list");
    });

    harness.link()?.receive(ANNOUNCEMENT);

    harness.link()?.receive({
      kind: "approval.answer",
      answer: { kind: "suggestion", requestId: "req-42", suggestionId: "allow-once" },
      // The request's own pair, not the panel's: a request from a subagent is
      // still answerable, and the entity the bar was drawn from named these.
      agentId: "a-subagent",
      conversationId: "conv-sub",
    });

    await vi.waitFor(() => {
      expect(harness.calls).toContain("message.send");
    });

    const sent = harness.sent["message.send"];

    expect(sent?.runtime).toEqual({ agent_id: "a-subagent", conversation_id: "conv-sub" });
    expect((sent?.body as { payload: unknown }).payload).toEqual({
      kind: "approval_response",
      request_id: "req-42",
      decision: { behavior: "allow", selected_permission_suggestion_ids: ["allow-once"] },
    });

    await controller.close();
  });

  it("refuses a request with no usable id without taking the link down", async () => {
    const harness = createHarness({
      "agent.list": { ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } },
      "conversation.list": { ok: true, completion: "answered", data: { conversations: [] } },
    });

    const { controller, posted } = harness;

    controller.open();
    harness.link()?.receive(ANNOUNCEMENT);

    harness.link()?.receive({ kind: "conversation.history.request" });

    // Nothing to answer to, so nothing is posted; the next valid request still
    // reaches the feed, which is what proves the link survived.
    expect(postedOfKind(posted, "conversation.history")).toEqual([]);

    harness.link()?.receive({ kind: "conversation.history.request", requestId: "panel-2" });

    await vi.waitFor(() => {
      expect(postedOfKind(posted, "conversation.history")).toHaveLength(1);
    });

    await controller.close();
  });
});
