import { describe, expect, it } from "vitest";
import { AGENT_PIN_KEY } from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createHostAgentCommandOwner } from "../agent-command-owner.js";

const HOME = "C:/engine/home";
const GENERATION = 5;

const ADA = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO = { id: "agent-bo", name: "Bo" };

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param engineText the engine's own sentence @returns one refused reply */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/** What a test tells the fake runtime to answer for each capability. */
interface Handler {
  readonly update?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly get?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly list?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
}

/** The workspace runtime as this owner sees it, with a movable connection. */
function sourceOf(handler: Handler): {
  readonly source: {
    connection(): {
      readonly home: string;
      readonly generation: number;
      readonly phase: string;
    };
    invoke(home: string, call: CommandCall): Promise<CommandReply>;
  };
  readonly calls: readonly { readonly home: string; readonly call: CommandCall }[];
  readonly move: (home: string, generation: number) => void;
} {
  const calls: { readonly home: string; readonly call: CommandCall }[] = [];
  let connection = { home: HOME, generation: GENERATION, phase: "connected" };

  return {
    calls,
    move: (home, generation) => {
      connection = { home, generation, phase: "connected" };
    },
    source: {
      connection: () => connection,
      async invoke(home, call) {
        calls.push({ home, call });

        if (call.capability === "agent.update") {
          return handler.update === undefined ? refused("no update answer") : handler.update(call);
        }
        if (call.capability === "agent.get") {
          return handler.get === undefined ? refused("no get answer") : handler.get(call);
        }
        if (call.capability === "agent.list") {
          return handler.list === undefined ? refused("no list answer") : handler.list(call);
        }

        return refused(`unexpected capability ${call.capability}`);
      },
    },
  };
}

/** An in-memory preference store that counts mutations. */
function preferenceStoreOf(initial: Readonly<Record<string, unknown>> = {}): {
  readonly preferences: {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
    delete(key: string): void;
  };
  readonly values: Map<string, unknown>;
  readonly writes: () => number;
} {
  const values = new Map<string, unknown>(Object.entries(initial));
  let mutations = 0;

  return {
    values,
    writes: () => mutations,
    preferences: {
      get: (key) => values.get(key),
      set: (key, value) => {
        mutations += 1;
        values.set(key, value);
      },
      delete: (key) => {
        mutations += 1;
        values.delete(key);
      },
    },
  };
}

/** A target captured under the live connection. */
function targetOf(agentId: string): {
  readonly agentId: string;
  readonly scope: { readonly home: string; readonly generation: number };
} {
  return { agentId, scope: { home: HOME, generation: GENERATION } };
}

/** One owner built over the fake runtime, the fake store and a counted sink. */
function ownerOf(
  handler: Handler,
  initial: Readonly<Record<string, unknown>> = {},
  options: { readonly refreshThrows?: boolean } = {},
): {
  readonly owner: ReturnType<typeof createHostAgentCommandOwner>;
  readonly calls: readonly { readonly home: string; readonly call: CommandCall }[];
  readonly store: ReturnType<typeof preferenceStoreOf>;
  readonly refreshed: () => number;
  readonly source: ReturnType<typeof sourceOf>;
} {
  const source = sourceOf(handler);
  const store = preferenceStoreOf(initial);
  let refreshes = 0;

  const owner = createHostAgentCommandOwner({
    source: source.source,
    preferences: store.preferences,
    refresh: () => {
      refreshes += 1;

      if (options.refreshThrows === true) throw new Error("the panel is gone");
    },
  });

  return {
    owner,
    calls: source.calls,
    store,
    refreshed: () => refreshes,
    source,
  };
}

describe("the host agent owner", () => {
  it("reads the directory on the live home", async () => {
    const { owner, calls } = ownerOf({ list: () => answered({ agents: [ADA, BO] }) });

    await expect(owner.read()).resolves.toEqual({
      ok: true,
      value: [
        { id: "agent-ada", name: "Ada", description: "writes tests" },
        { id: "agent-bo", name: "Bo", description: null },
      ],
    });
    expect(calls).toEqual([{ home: HOME, call: { capability: "agent.list", body: {} } }]);
  });

  it("reports a refused listing rather than an empty directory", async () => {
    const { owner } = ownerOf({ list: () => refused("the engine is not ready") });

    await expect(owner.read()).resolves.toMatchObject({
      ok: false,
      code: "REFUSED",
      sent: false,
    });
  });

  it("renames, reads back and wakes the list refresh once", async () => {
    let name = "Ada";

    const { owner, calls, refreshed } = ownerOf({
      update: () => {
        name = "Ada Lovelace";
        return answered({ ok: true });
      },
      get: () => answered({ agent: { ...ADA, name } }),
    });

    await expect(owner.rename(targetOf(ADA.id), "Ada Lovelace")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id, name: "Ada Lovelace" }, confirmation: "answered" },
    });
    expect(calls.map((entry) => entry.call.capability)).toEqual(["agent.update", "agent.get"]);
    expect(calls[0]?.home).toBe(HOME);
    expect(calls[0]?.call.body).toEqual({ agent_id: ADA.id, body: { name: "Ada Lovelace" } });
    expect(refreshed()).toBe(1);
  });

  it("refuses a write whose connection moved, without calling the runtime", async () => {
    const { owner, calls, refreshed, source } = ownerOf({
      list: () => answered({ agents: [ADA] }),
    });

    source.move("C:/engine/other", 6);

    await expect(owner.rename(targetOf(ADA.id), "Ada")).resolves.toMatchObject({
      ok: false,
      code: "STALE_TARGET",
    });
    expect(calls).toEqual([]);
    expect(refreshed()).toBe(0);
  });

  it("pins an agent under the id the record read back states", async () => {
    const { owner, store, refreshed } = ownerOf({
      get: () => answered({ agent: BO }),
    });

    await expect(owner.pin(targetOf(BO.id))).resolves.toMatchObject({
      ok: true,
      value: { alreadyPinned: false, pinnedIds: ["agent-bo"] },
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo"]);
    expect(refreshed()).toBe(1);
  });

  it("removes the key when the last pin is dropped", async () => {
    const { owner, store } = ownerOf({}, { [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(owner.unpin(targetOf(ADA.id))).resolves.toMatchObject({
      ok: true,
      value: { pinnedIds: [] },
    });
    expect(store.values.has(AGENT_PIN_KEY)).toBe(false);
  });

  it("saves a profile by renaming first and pinning the read-back record", async () => {
    let name = "Ada";

    const { owner, calls, store, refreshed } = ownerOf({
      update: () => {
        name = "Work";
        return answered({ ok: true });
      },
      get: () => answered({ agent: { ...ADA, name } }),
    });

    await expect(owner.saveProfile(targetOf(ADA.id), "Work")).resolves.toMatchObject({
      ok: true,
      value: { renamed: true, agent: { id: ADA.id, name: "Work" } },
    });
    expect(calls.map((entry) => entry.call.capability)).toEqual(["agent.update", "agent.get"]);
    expect(store.values.get(AGENT_PIN_KEY)).toEqual([ADA.id]);
    expect(refreshed()).toBe(1);
  });

  it("locates a profile by the engine's own name and wakes nothing", async () => {
    const { owner, refreshed } = ownerOf(
      { list: () => answered({ agents: [ADA, BO] }) },
      { [AGENT_PIN_KEY]: ["agent-ada"] },
    );

    await expect(owner.loadProfile("Ada")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id, name: "Ada" }, pinnedIds: ["agent-ada"] },
    });
    expect(refreshed()).toBe(0);
  });

  it("refuses a name two pinned agents share and leaves the set alone", async () => {
    const twin = { id: "agent-twin", name: "Ada" };
    const { owner, store } = ownerOf(
      { list: () => answered({ agents: [ADA, twin] }) },
      { [AGENT_PIN_KEY]: ["agent-ada", "agent-twin"] },
    );

    await expect(owner.deleteProfile("Ada")).resolves.toMatchObject({
      ok: false,
      code: "DUPLICATE_NAME",
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-ada", "agent-twin"]);
  });

  it("deletes a saved profile and wakes the refresh", async () => {
    const { owner, store, refreshed } = ownerOf(
      { list: () => answered({ agents: [ADA, BO] }) },
      { [AGENT_PIN_KEY]: ["agent-ada", "agent-bo"] },
    );

    await expect(owner.deleteProfile("Ada")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id }, pinnedIds: ["agent-bo"] },
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo"]);
    expect(refreshed()).toBe(1);
  });

  it("keeps the confirmed write when the refresh sink throws", async () => {
    let name = "Ada";

    const { owner } = ownerOf(
      {
        update: () => {
          name = "Ada Lovelace";
          return answered({ ok: true });
        },
        get: () => answered({ agent: { ...ADA, name } }),
      },
      {},
      { refreshThrows: true },
    );

    await expect(owner.rename(targetOf(ADA.id), "Ada Lovelace")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id, name: "Ada Lovelace" } },
    });
  });

  it("reports a read the engine answered with no record as not in this home", async () => {
    const { owner } = ownerOf({
      update: () => answered({ ok: true }),
      get: () => answered({ agent: { id: "agent-other", name: "Other" } }),
    });

    await expect(owner.describe(targetOf(ADA.id), "keeps the log")).resolves.toMatchObject({
      ok: false,
      code: "NOT_IN_HOME",
      sent: true,
    });
  });
});
