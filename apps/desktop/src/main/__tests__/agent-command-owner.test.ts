import { describe, expect, it } from "vitest";
import { AGENT_PIN_KEY } from "@haruyuki/core";
import type { AgentCommandResult, CommandCall, CommandReply } from "@haruyuki/core";

import {
  AGENT_COMMAND_BAD_REQUEST,
  AGENT_COMMAND_CHANNEL,
  AGENT_COMMAND_VERBS,
  createDesktopAgentCommandOwner,
  registerAgentCommandIpc,
  type DesktopAgentCommandOwner,
} from "../agent-command-owner.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 2;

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

/** @param detail this side's diagnostic only @returns one refused reply with no engine sentence */
function refusedWithoutSentence(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** What a test tells the fake command path to answer for each capability. */
interface Handler {
  readonly update?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly get?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly list?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
}

/** A command path that records every call and answers from the handler. */
function commandPathOf(handler: Handler): {
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly calls: readonly CommandCall[];
} {
  const calls: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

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
  };

  return { calls, invoke };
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

/** A connection getter a test can move. */
function connectionOf(): {
  readonly connection: () => { readonly home: string; readonly generation: number };
  readonly move: (home: string, generation: number) => void;
} {
  let value = { home: HOME, generation: GENERATION };

  return {
    connection: () => value,
    move: (home, generation) => {
      value = { home, generation };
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

/** One owner built over a fake path, a fake store and a counted sink. */
function ownerOf(
  handler: Handler,
  initial: Readonly<Record<string, unknown>> = {},
): {
  readonly owner: DesktopAgentCommandOwner;
  readonly calls: readonly CommandCall[];
  readonly store: ReturnType<typeof preferenceStoreOf>;
  readonly announced: () => number;
  readonly connection: ReturnType<typeof connectionOf>;
} {
  const path = commandPathOf(handler);
  const store = preferenceStoreOf(initial);
  const connection = connectionOf();
  let announcements = 0;

  const owner = createDesktopAgentCommandOwner({
    invoke: path.invoke,
    preferences: store.preferences,
    connection: connection.connection,
    announce: () => {
      announcements += 1;
    },
  });

  return {
    owner,
    calls: path.calls,
    store,
    announced: () => announcements,
    connection,
  };
}

describe("the desktop agent owner", () => {
  it("reads the directory with the pins the live home still resolves", async () => {
    const { owner, store } = ownerOf(
      { list: () => answered({ agents: [ADA, BO] }) },
      { [AGENT_PIN_KEY]: ["agent-bo", "agent-gone", "agent-bo", 7] },
    );

    await expect(owner.read()).resolves.toEqual({
      ok: true,
      value: {
        agents: [
          { id: "agent-ada", name: "Ada", description: "writes tests" },
          { id: "agent-bo", name: "Bo", description: null },
        ],
        pinnedIds: ["agent-bo"],
        droppedIds: ["agent-gone"],
      },
    });

    // The id the home did not list is reported and left in the file: a home
    // that was briefly unreadable must not cost the reader their pins.
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo", "agent-gone", "agent-bo", 7]);
  });

  it("reports a listing the engine refused instead of an empty directory", async () => {
    const { owner } = ownerOf({ list: () => refused("the engine has no directory") });

    // The sentence the engine wrote for the reader travels as its own field;
    // `detail` still carries the shared verb's folded text.
    await expect(owner.read()).resolves.toEqual({
      ok: false,
      code: "REFUSED",
      detail: "the engine has no directory",
      engineText: "the engine has no directory",
      sent: false,
    });
  });

  it("does not invent a sentence when the engine gave only a detail", async () => {
    const { owner } = ownerOf({ list: () => refusedWithoutSentence("the command path refused") });

    const result = await owner.read();

    expect(result).toMatchObject({
      ok: false,
      code: "REFUSED",
      detail: "the command path refused",
    });
    expect(typeof result === "object" && result !== null && "engineText" in result).toBe(false);
  });

  it("renames, reads the new name back, and answers with the repainted list", async () => {
    let name = "Ada";

    const { owner, calls, announced } = ownerOf({
      update: () => {
        name = "Ada Lovelace";
        return answered({ ok: true });
      },
      get: () => answered({ agent: { ...ADA, name } }),
      list: () => answered({ agents: [{ ...ADA, name }, BO] }),
    });

    const result = await owner.rename(targetOf(ADA.id), "  Ada Lovelace  ");

    expect(result).toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id, name: "Ada Lovelace" }, confirmation: "answered" },
      directory: { agents: [{ id: ADA.id, name: "Ada Lovelace" }, BO], pinnedIds: [] },
    });
    expect(calls.map((call) => call.capability)).toEqual([
      "agent.update",
      "agent.get",
      "agent.list",
    ]);
    expect(calls[0]).toEqual({
      capability: "agent.update",
      body: { agent_id: ADA.id, body: { name: "Ada Lovelace" } },
    });
    expect(announced()).toBe(1);
  });

  it("refuses a write whose captured connection has moved", async () => {
    const { owner, calls, announced, connection } = ownerOf({
      list: () => answered({ agents: [ADA] }),
    });

    connection.move("dh-fedcba9876543210", 3);

    await expect(owner.rename(targetOf(ADA.id), "Ada")).resolves.toMatchObject({
      ok: false,
      code: "STALE_TARGET",
    });

    // Nothing was sent and nothing is announced: a late write must not be
    // reported against an activation the page is no longer drawing.
    expect(calls).toEqual([]);
    expect(announced()).toBe(0);
  });

  it("refuses a write while the window has no active home", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA] }) });
    const store = preferenceStoreOf();
    const owner = createDesktopAgentCommandOwner({
      invoke: path.invoke,
      preferences: store.preferences,
      connection: () => null,
    });

    await expect(owner.rename(targetOf(ADA.id), "Ada")).resolves.toMatchObject({
      ok: false,
      code: "STALE_TARGET",
      sent: false,
    });
    expect(path.calls).toEqual([]);
  });

  it("reports a rename the record does not read back, and still returns the list", async () => {
    const { owner, announced } = ownerOf({
      update: () => answered({ ok: true }),
      get: () => answered({ agent: ADA }),
      list: () => answered({ agents: [ADA, BO] }),
    });

    await expect(owner.rename(targetOf(ADA.id), "Grace")).resolves.toMatchObject({
      ok: false,
      code: "READ_BACK_MISMATCH",
      sent: true,
      directory: { agents: [ADA, BO] },
    });

    // A failed write changed nothing, so the sink is not woken.
    expect(announced()).toBe(0);
  });

  it("pins an agent once, then reports the second attempt without writing again", async () => {
    const { owner, store, announced } = ownerOf({
      get: () => answered({ agent: BO }),
      list: () => answered({ agents: [ADA, BO] }),
    });

    await expect(owner.pin(targetOf(BO.id))).resolves.toMatchObject({
      ok: true,
      value: { alreadyPinned: false, pinnedIds: ["agent-bo"] },
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo"]);
    expect(announced()).toBe(1);

    await expect(owner.pin(targetOf(BO.id))).resolves.toMatchObject({
      ok: true,
      value: { alreadyPinned: true, pinnedIds: ["agent-bo"] },
    });
    expect(store.writes()).toBe(1);
    expect(announced()).toBe(2);
  });

  it("forgets the last pin by removing the key itself", async () => {
    const { owner, store } = ownerOf(
      { list: () => answered({ agents: [ADA] }) },
      { [AGENT_PIN_KEY]: ["agent-ada"] },
    );

    await expect(owner.unpin(targetOf(ADA.id))).resolves.toMatchObject({
      ok: true,
      value: { pinnedIds: [] },
    });
    expect(store.values.has(AGENT_PIN_KEY)).toBe(false);
  });

  it("saves a profile by renaming first and pinning the record that read back", async () => {
    let name = "Ada";

    const { owner, calls, store } = ownerOf({
      update: () => {
        name = "Work";
        return answered({ ok: true });
      },
      get: () => answered({ agent: { ...ADA, name } }),
      list: () => answered({ agents: [{ ...ADA, name }] }),
    });

    await expect(owner.saveProfile(targetOf(ADA.id), "Work")).resolves.toMatchObject({
      ok: true,
      value: { renamed: true, agent: { id: ADA.id, name: "Work" } },
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual([ADA.id]);
    expect(calls.map((call) => call.capability)).toEqual([
      "agent.update",
      "agent.get",
      "agent.list",
    ]);
  });

  it("locates a saved profile by the name the engine states, without waking the sink", async () => {
    const { owner, announced } = ownerOf(
      { list: () => answered({ agents: [ADA, BO] }) },
      { [AGENT_PIN_KEY]: ["agent-ada"] },
    );

    await expect(owner.loadProfile("Ada")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id, name: "Ada" }, pinnedIds: ["agent-ada"] },
    });
    expect(announced()).toBe(0);
  });

  it("refuses a profile name two pinned agents share", async () => {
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

  it("deletes a saved profile without touching the agent", async () => {
    const { owner, calls, store } = ownerOf(
      { list: () => answered({ agents: [ADA, BO] }) },
      { [AGENT_PIN_KEY]: ["agent-ada", "agent-bo"] },
    );

    await expect(owner.deleteProfile("Ada")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: ADA.id }, pinnedIds: ["agent-bo"] },
    });
    expect(store.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo"]);
    expect(calls.some((call) => call.capability === "agent.update")).toBe(false);
  });
});

/* ------------------------------------------------------------------------- */
/* The renderer route                                                        */
/* ------------------------------------------------------------------------- */

/** A fake `ipcMain` that keeps the handlers by channel. */
function ipcOf(): {
  readonly ipc: {
    handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
    removeHandler(channel: string): void;
  };
  readonly call: (channel: string, request?: unknown, event?: unknown) => Promise<unknown>;
  readonly channels: () => readonly string[];
} {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    channels: () => [...handlers.keys()],
    call: async (channel, request, event = {}) => {
      const handler = handlers.get(channel);

      if (handler === undefined) throw new Error(`no handler on ${channel}`);

      return handler(event, request);
    },
    ipc: {
      handle(channel, listener) {
        handlers.set(channel, listener);
      },
      removeHandler(channel) {
        handlers.delete(channel);
      },
    },
  };
}

/** @param value one successful value @returns the resolved result */
function ok<T>(value: T): Promise<AgentCommandResult<T>> {
  return Promise.resolve({ ok: true, value });
}

/** A fake owner whose answers are enough to assert dispatch. */
function stubOwner(): DesktopAgentCommandOwner {
  return {
    read: () => ok({ agents: [], pinnedIds: [], droppedIds: [] }),
    pinned: () => ok({ agents: [], droppedIds: [] }),
    rename: () => ok({ agent: ADA, confirmation: "answered" }),
    describe: () => ok({ agent: ADA, confirmation: "answered" }),
    pin: () =>
      ok({
        agent: ADA,
        confirmation: "answered",
        pinnedIds: [ADA.id],
        renamed: false,
        alreadyPinned: false,
      }),
    unpin: () => ok({ pinnedIds: [] }),
    saveProfile: () =>
      ok({
        agent: ADA,
        confirmation: "answered",
        pinnedIds: [ADA.id],
        renamed: false,
        alreadyPinned: false,
      }),
    loadProfile: () => ok({ agent: ADA, pinnedIds: [ADA.id] }),
    deleteProfile: () => ok({ agent: ADA, pinnedIds: [] }),
  };
}

describe("the renderer route", () => {
  it("registers on the shared channel and removes it on release", async () => {
    const ipc = ipcOf();
    const release = registerAgentCommandIpc({ ipc: ipc.ipc, owner: stubOwner() });

    expect(ipc.channels()).toEqual([AGENT_COMMAND_CHANNEL]);
    await expect(ipc.call(AGENT_COMMAND_CHANNEL, { verb: "read" })).resolves.toMatchObject({
      ok: true,
    });

    release();

    expect(ipc.channels()).toEqual([]);
  });

  it("carries the target and the arguments a verb needs", async () => {
    const ipc = ipcOf();
    const owner = stubOwner();
    const seen: string[] = [];
    owner.rename = async (target, name) => {
      seen.push(`${target.agentId}/${target.scope.home}/${target.scope.generation}/${name}`);

      return { ok: true, value: { agent: ADA, confirmation: "answered" } };
    };

    registerAgentCommandIpc({ ipc: ipc.ipc, owner });

    await ipc.call(AGENT_COMMAND_CHANNEL, {
      verb: "rename",
      target: { agentId: ADA.id, home: HOME, generation: GENERATION },
      name: "Grace",
    });

    expect(seen).toEqual([`${ADA.id}/${HOME}/${GENERATION}/Grace`]);
  });

  it("refuses an unknown verb and a target that names no agent", async () => {
    const ipc = ipcOf();

    registerAgentCommandIpc({ ipc: ipc.ipc, owner: stubOwner() });

    await expect(ipc.call(AGENT_COMMAND_CHANNEL, { verb: "delete" })).resolves.toMatchObject({
      ok: false,
      code: AGENT_COMMAND_BAD_REQUEST,
    });
    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, { verb: "rename", target: { agentId: "" }, name: "Grace" }),
    ).resolves.toMatchObject({ ok: false, code: AGENT_COMMAND_BAD_REQUEST });
    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, {
        verb: "rename",
        target: { agentId: ADA.id, home: HOME, generation: 0 },
        name: "Grace",
      }),
    ).resolves.toMatchObject({ ok: false, code: AGENT_COMMAND_BAD_REQUEST });
  });

  it("accepts every verb in the closed list", async () => {
    const ipc = ipcOf();

    registerAgentCommandIpc({ ipc: ipc.ipc, owner: stubOwner() });

    const target = { agentId: ADA.id, home: HOME, generation: GENERATION };
    const requests: Record<string, unknown> = {
      read: { verb: "read" },
      pinned: { verb: "pinned" },
      rename: { verb: "rename", target, name: "Grace" },
      describe: { verb: "describe", target, description: "keeps the log" },
      pin: { verb: "pin", target, label: "Grace" },
      unpin: { verb: "unpin", target },
      saveProfile: { verb: "saveProfile", target, name: "Grace" },
      loadProfile: { verb: "loadProfile", name: "Grace" },
      deleteProfile: { verb: "deleteProfile", name: "Grace" },
    };

    expect(Object.keys(requests).sort()).toEqual([...AGENT_COMMAND_VERBS].sort());

    for (const request of Object.values(requests)) {
      await expect(ipc.call(AGENT_COMMAND_CHANNEL, request)).resolves.toMatchObject({ ok: true });
    }
  });

  it("forwards the engine's own sentence over the renderer route", async () => {
    const ipc = ipcOf();
    const path = commandPathOf({ update: () => refused("another agent already uses that name") });
    const store = preferenceStoreOf();
    const connection = connectionOf();
    const owner = createDesktopAgentCommandOwner({
      invoke: path.invoke,
      preferences: store.preferences,
      connection: connection.connection,
    });

    registerAgentCommandIpc({ ipc: ipc.ipc, owner });

    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, {
        verb: "rename",
        target: { agentId: ADA.id, home: HOME, generation: GENERATION },
        name: "Grace",
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: "REFUSED",
      detail: "another agent already uses that name",
      engineText: "another agent already uses that name",
    });
  });

  it("answers a sender the root does not vouch for, and never reaches the verbs", async () => {
    const ipc = ipcOf();
    let reads = 0;
    const owner = stubOwner();
    owner.read = async () => {
      reads += 1;

      return { ok: true, value: { agents: [], pinnedIds: [], droppedIds: [] } };
    };

    registerAgentCommandIpc({
      ipc: ipc.ipc,
      owner,
      trust: (event) => (event as { trusted?: boolean }).trusted === true,
    });

    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, { verb: "read" }, { trusted: false }),
    ).resolves.toMatchObject({ ok: false, code: AGENT_COMMAND_BAD_REQUEST });
    expect(reads).toBe(0);

    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, { verb: "read" }, { trusted: true }),
    ).resolves.toMatchObject({ ok: true });
  });

  it("refuses free text past the route's bound", async () => {
    const ipc = ipcOf();

    registerAgentCommandIpc({ ipc: ipc.ipc, owner: stubOwner() });

    await expect(
      ipc.call(AGENT_COMMAND_CHANNEL, {
        verb: "rename",
        target: { agentId: ADA.id, home: HOME, generation: GENERATION },
        name: "x".repeat(2049),
      }),
    ).resolves.toMatchObject({ ok: false, code: AGENT_COMMAND_BAD_REQUEST });
  });
});
