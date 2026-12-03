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

import type { IpcMain } from "electron";
import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import { workspaceDraftKey } from "../../../shared/workspace-draft-key.js";
import { readOnlyAgentId, type ConversationCommandInvoker } from "../conversation.js";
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
