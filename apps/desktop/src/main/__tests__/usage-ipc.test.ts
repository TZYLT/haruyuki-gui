/**
 * The usage section's main-process half: two channels over one held reading.
 *
 * The bridge is a fake with an `ipcMain`-shaped `handle`/`removeHandler` pair,
 * because what is under test is the routing and the three-state payload, not
 * Electron. The contact is a fake too: its states are the ones the store can
 * hand out, and the point here is that each one crosses unchanged.
 */

import { describe, expect, it, vi } from "vitest";

import type {
  UsageAggregateContact,
  UsageAggregateReading,
  UsageAggregateState,
} from "@haruyuki/core";

import { USAGE_CHANNELS } from "../../shared/bridge.js";
import { registerUsageIpc } from "../usage/ipc.js";

/** One `ipcMain` handler, as the registrar installs it. */
type Handler = (event: unknown, ...args: unknown[]) => unknown;

/** The `handle`/`removeHandler` slice of `ipcMain`, recorded instead of spoken to. */
class FakeIpc {
  readonly handlers = new Map<string, Handler>();

  handle(channel: string, listener: Handler): void {
    this.handlers.set(channel, listener);
  }

  removeHandler(channel: string): void {
    this.handlers.delete(channel);
  }

  /** Invoke one registered handler the way `ipcRenderer.invoke` would. */
  invoke(channel: string, payload?: unknown, sender: unknown = { id: TRACKED }): Promise<unknown> {
    const handler = this.handlers.get(channel);

    if (handler === undefined) throw new Error(`no handler for ${channel}`);

    return Promise.resolve(handler({ sender }, payload));
  }
}

/** The sender id this fake ledger tracks. */
const TRACKED = 7;

/** One reading with every counter present; the totals are the caller's. */
function readingOf(
  overrides: Partial<UsageAggregateReading["totals"]> = {},
): UsageAggregateReading {
  return {
    totals: {
      turns: 1,
      prompt: 10,
      cachedInput: 2,
      cacheWrite: 3,
      completion: 4,
      reasoning: 1,
      steps: 1,
      wallMs: 100,
      apiMs: 80,
      cost: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, total: 0 },
      ...overrides,
    },
    runs: [],
    buckets: [],
  };
}

/** A contact that holds one state and records its subscribers. */
function fakeContact(state: UsageAggregateState): UsageAggregateContact & {
  readonly listeners: Map<string, (next: UsageAggregateState) => void>;
  readonly refresh: ReturnType<typeof vi.fn>;
  readonly unsubscribe: ReturnType<typeof vi.fn>;
} {
  const listeners = new Map<string, (next: UsageAggregateState) => void>();
  const unsubscribe = vi.fn();
  const refresh = vi.fn(async () => state);

  return {
    listeners,
    refresh,
    unsubscribe,
    stateOf: () => state,
    subscribe(agentId, listener) {
      listeners.set(agentId, listener);
      listener(state);

      return () => {
        listeners.delete(agentId);
        unsubscribe();
      };
    },
  };
}

/** The state a page draws as a total. */
const READ: UsageAggregateState = {
  status: "read",
  agentId: "agent-a",
  reading: readingOf(),
};

/** The state before the engine has answered. */
const NEVER_READ: UsageAggregateState = { status: "never-read", agentId: "agent-a" };

/** The state a failed read produces. */
const FAILED: UsageAggregateState = {
  status: "failed",
  agentId: "agent-a",
  failure: { code: "REJECTED", message: "the engine refused the read" },
};

/** Build the registrar over one fake IPC and one agent. */
function setup(
  contact: UsageAggregateContact | null,
  currentAgent: string | null = "agent-a",
  resolveClaim?: (sender: unknown, key: string, token: string) => { agentId: string } | null,
): {
  readonly ipc: FakeIpc;
  readonly pushed: UsageAggregateState[];
  readonly dispose: () => void;
} {
  const ipc = new FakeIpc();
  const pushed: UsageAggregateState[] = [];

  const dispose = registerUsageIpc({
    ipc,
    contact: () => contact,
    currentAgent: () => currentAgent,
    ...(resolveClaim === undefined ? {} : { resolveClaim }),
    ledger: {
      keyOf: (sender) =>
        typeof sender === "object" &&
        sender !== null &&
        (sender as { readonly id?: unknown }).id === TRACKED
          ? String(TRACKED)
          : null,
    },
    broadcast: (state) => pushed.push(state),
  });

  return { ipc, pushed, dispose };
}

describe("the usage read channel", () => {
  it("accepts the sender's verified pane on both channels and refuses revoked or mismatched claims", async () => {
    const contact = fakeContact(READ);
    const resolve = vi.fn((): { agentId: string } | null => ({ agentId: "agent-a" }));
    const { ipc } = setup(contact, "agent-b", resolve);
    const pinned = { agentId: "agent-a", claim: "tab-token" };
    for (const channel of [USAGE_CHANNELS.state, USAGE_CHANNELS.refresh]) {
      expect(await ipc.invoke(channel, pinned)).toEqual({ ok: true, state: READ });
      expect(resolve).toHaveBeenCalledWith({ id: TRACKED }, String(TRACKED), "tab-token");
      expect(await ipc.invoke(channel, { ...pinned, agentId: "agent-b" })).toEqual({
        ok: false,
        code: "usage-not-bound",
      });
    }
    resolve.mockReturnValue(null);
    expect(await ipc.invoke(USAGE_CHANNELS.refresh, pinned)).toEqual({
      ok: false,
      code: "usage-not-bound",
    });
    expect(contact.refresh).toHaveBeenCalledTimes(1);
  });

  it("answers the held state and subscribes the agent the window shows", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc, pushed } = setup(contact);

    const reply = await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" });

    expect(reply).toEqual({ ok: true, state: NEVER_READ });
    expect(contact.listeners.has("agent-a")).toBe(true);
    // The subscription replays the state it holds, so the page that mounts
    // between two changes still gets one push.
    expect(pushed).toEqual([NEVER_READ]);
  });

  it("refuses an agent the window is not showing", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc } = setup(contact);

    const reply = await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-b" });

    expect(reply).toEqual({ ok: false, code: "usage-not-bound" });
    expect(contact.listeners.size).toBe(0);
  });

  it("refuses before the window has an agent", async () => {
    const { ipc } = setup(fakeContact(NEVER_READ), null);

    expect(await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" })).toEqual({
      ok: false,
      code: "usage-not-bound",
    });
  });

  it("refuses a malformed request without reaching the contact", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc } = setup(contact);

    expect(await ipc.invoke(USAGE_CHANNELS.state, {})).toEqual({
      ok: false,
      code: "usage-bad-payload",
    });
    expect(await ipc.invoke(USAGE_CHANNELS.state, "agent-a")).toEqual({
      ok: false,
      code: "usage-bad-payload",
    });
    expect(contact.listeners.size).toBe(0);
  });

  it("refuses when the contact has not been built yet", async () => {
    const { ipc } = setup(null);

    expect(await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" })).toEqual({
      ok: false,
      code: "usage-unavailable",
    });
  });

  it("refuses a request from a window this process does not track", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc } = setup(contact);

    const reply = await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" }, { id: 99 });

    // A devtools surface, or a frame this shell never wrote: nothing about the
    // payload makes it this window's request, and the ledger is the only fact
    // that could say otherwise.
    expect(reply).toEqual({ ok: false, code: "usage-untrusted-sender" });
    expect(contact.listeners.size).toBe(0);
  });

  it("forwards a held change on the same channel", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc, pushed } = setup(contact);

    await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" });
    pushed.length = 0;

    contact.listeners.get("agent-a")?.(READ);

    expect(pushed).toEqual([READ]);
  });
});

describe("the usage refresh channel", () => {
  it("asks the contact and answers with what the read produced", async () => {
    const contact = fakeContact(READ);
    const { ipc } = setup(contact);

    const reply = await ipc.invoke(USAGE_CHANNELS.refresh, { agentId: "agent-a" });

    expect(contact.refresh).toHaveBeenCalledWith("agent-a");
    expect(reply).toEqual({ ok: true, state: READ });
  });

  it("carries a failed read's own sentence back unchanged", async () => {
    const contact = fakeContact(FAILED);
    const { ipc } = setup(contact);

    expect(await ipc.invoke(USAGE_CHANNELS.refresh, { agentId: "agent-a" })).toEqual({
      ok: true,
      state: FAILED,
    });
  });

  it("answers a refusal when the contact throws", async () => {
    const contact = fakeContact(READ);

    contact.refresh.mockRejectedValueOnce(new Error("no socket"));

    const { ipc } = setup(contact);

    expect(await ipc.invoke(USAGE_CHANNELS.refresh, { agentId: "agent-a" })).toEqual({
      ok: false,
      code: "usage-unavailable",
    });
  });
});

describe("the usage registrar's lifetime", () => {
  it("removes both handlers and unsubscribes every agent on dispose", async () => {
    const contact = fakeContact(NEVER_READ);
    const { ipc, dispose } = setup(contact);

    await ipc.invoke(USAGE_CHANNELS.state, { agentId: "agent-a" });
    dispose();

    expect(ipc.handlers.has(USAGE_CHANNELS.state)).toBe(false);
    expect(ipc.handlers.has(USAGE_CHANNELS.refresh)).toBe(false);
    expect(contact.unsubscribe).toHaveBeenCalledTimes(1);

    // A second dispose is a no-op, which is what a reload/teardown path needs.
    expect(() => dispose()).not.toThrow();
  });
});
