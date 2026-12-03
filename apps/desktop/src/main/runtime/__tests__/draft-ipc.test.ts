/**
 * The draft read channel's one adoption rule, exercised through the real
 * registration and the real `readOnlyAgentId`.
 *
 * A draft written before agents owned their drafts lives under the bare
 * `default` key. The handler may hand it to the scoped key of the one agent the
 * engine lists; with two agents the same key could belong to either, so the
 * entry stays where it is. A named conversation is stored under its own id and
 * has no unowned ancestor, so its answer is the stored one, untouched.
 */

import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { BrowserWindow, IpcMain } from "electron";
import { afterEach, describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { workspaceDraftKey } from "../../../shared/workspace-draft-key.js";
import { readOnlyAgentId, type ConversationCommandInvoker } from "../conversation.js";
import {
  installDraftHomeRuntime,
  noteDraftHomeReady,
  publishedDraftHome,
  resetDraftHomeRuntime,
} from "../draft-home-runtime.js";
import { registerDraftIpc } from "../page-channels.js";

type Handler = (event: unknown, request: unknown) => Promise<unknown>;

/** What the draft read cases need from the host. */
interface HarnessOptions {
  /** The draft store's keys and texts, as the layout channel would answer them. */
  readonly drafts: Readonly<Record<string, string>>;
  /** The agents the engine lists for `readOnlyAgentId`. */
  readonly agents: readonly string[];
}

/** The registered channel plus the store it wrote through. */
interface Harness {
  readonly read: (conversationId: string) => Promise<unknown>;
  readonly stored: Map<string, string>;
  readonly writes: readonly [string, string][];
  readonly clears: readonly string[];
}

/**
 * Register the draft pair over an in-memory store and a fake agent listing.
 *
 * @param options the starting drafts and the engine's agent ids
 * @returns the channel's read verb and the effects it had
 */
function harness(options: HarnessOptions): Harness {
  const handlers = new Map<string, Handler>();
  const ipc = {
    handle(channel: string, handler: Handler): void {
      handlers.set(channel, handler);
    },
    removeHandler(): void {},
  } as unknown as IpcMain;

  const stored = new Map<string, string>(Object.entries(options.drafts));
  const writes: [string, string][] = [];
  const clears: string[] = [];

  const channel = {
    async handleDraftGet(conversationId: string): Promise<{ text: string | null }> {
      return { text: stored.get(conversationId) ?? null };
    },
    async handleDraftSet(conversationId: string, text: string): Promise<unknown> {
      writes.push([conversationId, text]);
      stored.set(conversationId, text);
      return { ok: true };
    },
    async handleDraftClear(conversationId: string): Promise<unknown> {
      clears.push(conversationId);
      stored.delete(conversationId);
      return { ok: true };
    },
  };

  const invoke: ConversationCommandInvoker = async () => ({
    ok: true,
    completion: "answered",
    data: { agents: options.agents.map((id) => ({ id })) },
  });

  registerDraftIpc({
    ipc,
    channel,
    readOnlyAgentId: () => readOnlyAgentId(invoke),
  });

  return {
    read: async (conversationId) => {
      const handler = handlers.get(BRIDGE_CHANNEL_NAMES.draftRead);

      if (handler === undefined) throw new Error("the draft read channel was not registered");

      return handler({}, { conversationId });
    },
    stored,
    writes,
    clears,
  };
}

/** The scoped key the desktop writes for one agent's implicit conversation. */
const SCOPED_KEY = workspaceDraftKey({ agentId: "agent-a", conversationId: "default" });

describe("the draft read channel", () => {
  it("adopts the unowned default draft when the engine lists exactly one agent", async () => {
    const { read, stored, writes, clears } = harness({
      drafts: { default: "legacy words" },
      agents: ["agent-a"],
    });

    await expect(read(SCOPED_KEY)).resolves.toEqual({ text: "legacy words" });

    expect(stored.get(SCOPED_KEY)).toBe("legacy words");
    expect(stored.has("default")).toBe(false);
    expect(writes).toEqual([[SCOPED_KEY, "legacy words"]]);
    expect(clears).toEqual(["default"]);
  });

  it("leaves the unowned default draft alone when two agents could own it", async () => {
    const { read, stored, writes, clears } = harness({
      drafts: { default: "ambiguous words" },
      agents: ["agent-a", "agent-b"],
    });

    await expect(read(SCOPED_KEY)).resolves.toEqual({ text: null });

    expect(stored.get("default")).toBe("ambiguous words");
    expect(stored.has(SCOPED_KEY)).toBe(false);
    expect(writes).toEqual([]);
    expect(clears).toEqual([]);
  });

  it("leaves the unowned default draft alone when the sole agent is not its owner", async () => {
    const { read, stored, writes } = harness({
      drafts: { default: "not this agent's" },
      agents: ["agent-b"],
    });

    await expect(read(SCOPED_KEY)).resolves.toEqual({ text: null });

    expect(stored.get("default")).toBe("not this agent's");
    expect(writes).toEqual([]);
  });

  it("keeps a scoped draft that already exists instead of replacing it", async () => {
    const { read, stored, writes } = harness({
      drafts: { default: "older words", [SCOPED_KEY]: "current words" },
      agents: ["agent-a"],
    });

    await expect(read(SCOPED_KEY)).resolves.toEqual({ text: "current words" });

    expect(stored.get("default")).toBe("older words");
    expect(writes).toEqual([]);
  });

  it("answers an explicit conversation id as stored, without reading the unowned key", async () => {
    const { read, stored, writes, clears } = harness({
      drafts: { default: "legacy words", "conv-1": "named words" },
      agents: ["agent-a"],
    });

    await expect(read("conv-1")).resolves.toEqual({ text: "named words" });
    await expect(read("conv-2")).resolves.toEqual({ text: null });

    expect(stored.get("default")).toBe("legacy words");
    expect(writes).toEqual([]);
    expect(clears).toEqual([]);
  });
});

/** User-data roots created by the scope cases, removed after each test. */
const roots: string[] = [];

/**
 * Register the draft pair with the runtime cell installed.
 *
 * With a cell installed the pair's adapter adds the home dimension, which is the
 * production path: the scope the renderer carried becomes the disk key, a request
 * without one is refused, and the store only ever sees scoped keys.
 */
async function scopedHarness(): Promise<{
  readonly read: (request: unknown) => Promise<unknown>;
  readonly write: (request: unknown) => Promise<unknown>;
  readonly drafts: Map<string, string>;
  readonly scope: { readonly home: string; readonly generation: number } | null;
}> {
  const root = mkdtempSync(join(tmpdir(), "draft-ipc-home-"));

  roots.push(root);
  mkdirSync(join(root, "layout"), { recursive: true });

  installDraftHomeRuntime(
    { userData: root, window: { webContents: {} } as unknown as BrowserWindow },
    () => ({ phase: "starting", appVersion: "test" }),
  );
  noteDraftHomeReady(join(root, "engine-home"));

  const drafts = new Map<string, string>();
  const channel = {
    async handleDraftGet(conversationId: string): Promise<{ text: string | null }> {
      return { text: drafts.get(conversationId) ?? null };
    },
    async handleDraftSet(conversationId: string, text: string): Promise<unknown> {
      drafts.set(conversationId, text);

      return { ok: true };
    },
    async handleDraftClear(conversationId: string): Promise<unknown> {
      drafts.delete(conversationId);

      return { ok: true };
    },
  };

  const handlers = new Map<string, Handler>();
  const ipc = {
    handle(name: string, handler: Handler): void {
      handlers.set(name, handler);
    },
    removeHandler(): void {},
  } as unknown as IpcMain;

  registerDraftIpc({ ipc, channel });

  const invoke = (name: string) => {
    return async (request: unknown): Promise<unknown> => {
      const handler = handlers.get(name);

      if (handler === undefined) throw new Error(`channel not registered: ${name}`);

      return handler({}, request);
    };
  };

  return {
    read: invoke(BRIDGE_CHANNEL_NAMES.draftRead),
    write: invoke(BRIDGE_CHANNEL_NAMES.draftWrite),
    drafts,
    scope: publishedDraftHome(),
  };
}

describe("the draft scope seam", () => {
  it("turns the scope the renderer carried into the disk key", async () => {
    const { read, write, drafts, scope } = await scopedHarness();

    if (scope === null) throw new Error("the runtime did not issue a scope");

    await write({ conversationId: "conv-7", text: "typed", draftHome: scope });

    expect([...drafts.keys()]).toEqual([`${scope.home}\u0000conv-7`]);
    await expect(read({ conversationId: "conv-7", draftHome: scope })).resolves.toEqual({
      text: "typed",
    });
  });

  it("refuses a request without a scope instead of routing it to the home in force", async () => {
    const { read, write, drafts } = await scopedHarness();

    expect(await read({ conversationId: "conv-7" })).toMatchObject({
      ok: false,
      code: "DRAFT_INVALID",
    });
    expect(await write({ conversationId: "conv-7", text: "typed" })).toMatchObject({
      ok: false,
      code: "DRAFT_INVALID",
    });
    expect(drafts.size).toBe(0);
  });

  it("refuses a malformed scope without touching the channel", async () => {
    const { read, write, drafts } = await scopedHarness();

    for (const draftHome of [
      { home: "not-a-token", generation: 1 },
      { home: "dh-0123456789abcdef", generation: 0 },
      { home: "dh-0123456789abcdef", generation: "1" },
      null,
      "dh-0123456789abcdef",
    ]) {
      await expect(read({ conversationId: "conv-7", draftHome })).resolves.toEqual({
        ok: false,
        code: "DRAFT_INVALID",
        detail: "the draft scope is malformed",
      });
      await expect(write({ conversationId: "conv-7", text: "typed", draftHome })).resolves.toEqual({
        ok: false,
        code: "DRAFT_INVALID",
        detail: "the draft scope is malformed",
      });
    }

    expect(drafts.size).toBe(0);
  });
});

afterEach(() => {
  resetDraftHomeRuntime();
  while (roots.length > 0) {
    rmSync(roots.pop() as string, { recursive: true, force: true });
  }
});
