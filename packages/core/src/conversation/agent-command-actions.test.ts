import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "../command/types.js";
import {
  AGENT_PIN_KEY,
  deleteAgentProfile,
  describeAgent,
  listAgentRecords,
  loadAgentProfile,
  pinAgent,
  pinnedAgentRecords,
  readAgentRecord,
  readPinnedAgentIds,
  renameAgent,
  saveAgentProfile,
  unpinAgent,
  type AgentCommandPort,
  type AgentConnection,
  type AgentPreferencePort,
} from "./agent-command-actions.js";

const HOME = "home-one";
const GENERATION = 4;

const ADA = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO = { id: "agent-bo", name: "Bo" };

function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

function accepted(): CommandReply {
  return { ok: true, completion: "accepted" };
}

function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/** What a test tells the fake command path to answer for each capability. */
interface Handler {
  readonly update?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly get?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
  readonly list?: (call: CommandCall) => CommandReply | Promise<CommandReply>;
}

/** A command path that records every call and answers from the handler. */
function commandPathOf(handler: Handler): {
  readonly port: (preferences: AgentPreferencePort) => AgentCommandPort;
  readonly calls: readonly CommandCall[];
} {
  const calls: CommandCall[] = [];

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    if (call.capability === "agent.update") {
      return handler.update === undefined
        ? refused("no update answer was set up")
        : handler.update(call);
    }
    if (call.capability === "agent.get") {
      return handler.get === undefined ? refused("no get answer was set up") : handler.get(call);
    }
    if (call.capability === "agent.list") {
      return handler.list === undefined ? refused("no list answer was set up") : handler.list(call);
    }

    return refused(`unexpected capability ${call.capability}`);
  };

  return {
    calls,
    port: (preferences) => ({
      invoke,
      preferences,
      connection: () => ({ home: HOME, generation: GENERATION }),
    }),
  };
}

/** An in-memory preference store, with a switch for a store that drops writes. */
function preferenceStoreOf(
  initial: Readonly<Record<string, unknown>> = {},
  options: { readonly dropsWrites?: boolean } = {},
): {
  readonly port: AgentPreferencePort;
  readonly values: Map<string, unknown>;
  readonly writes: () => number;
} {
  const values = new Map<string, unknown>(Object.entries(initial));
  let writes = 0;

  return {
    values,
    writes: () => writes,
    port: {
      get: (key) => values.get(key),
      set: (key, value) => {
        writes += 1;
        if (options.dropsWrites === true) return;
        values.set(key, value);
      },
      delete: (key) => {
        writes += 1;
        values.delete(key);
      },
    },
  };
}

/** A target for one agent, captured under the live connection. */
function targetOf(agentId: string): { readonly agentId: string; readonly scope: AgentConnection } {
  return { agentId, scope: { home: HOME, generation: GENERATION } };
}

/** A connection getter a test can move. */
function connectionOf(initial: AgentConnection = { home: HOME, generation: GENERATION }): {
  readonly get: () => AgentConnection;
  readonly move: (next: AgentConnection) => void;
} {
  let value = initial;

  return {
    get: () => value,
    move: (next) => {
      value = next;
    },
  };
}

describe("the agent directory", () => {
  it("reads the listing and keeps the names the engine states", async () => {
    const path = commandPathOf({
      list: () => answered({ agents: [ADA, BO] }),
    });
    const preferences = preferenceStoreOf();

    await expect(listAgentRecords(path.port(preferences.port))).resolves.toEqual({
      ok: true,
      value: [
        { id: "agent-ada", name: "Ada", description: "writes tests" },
        { id: "agent-bo", name: "Bo", description: null },
      ],
    });
    expect(path.calls).toEqual([{ capability: "agent.list", body: {} }]);
  });

  it("reports a listing whose row names no agent as unreadable", async () => {
    const path = commandPathOf({
      list: () => answered({ agents: [ADA, { name: "no id" }] }),
    });

    await expect(listAgentRecords(path.port(preferenceStoreOf().port))).resolves.toMatchObject({
      ok: false,
      code: "UNREADABLE",
    });
  });

  it("reads one agent back and refuses a record for another id", async () => {
    const path = commandPathOf({
      get: () => answered({ agent: { id: "agent-other", name: "Other" } }),
    });

    await expect(
      readAgentRecord(path.port(preferenceStoreOf().port), targetOf("agent-ada")),
    ).resolves.toMatchObject({ ok: false, code: "NOT_IN_HOME" });
    expect(path.calls).toEqual([{ capability: "agent.get", body: { agent_id: "agent-ada" } }]);
  });
});

describe("renaming and describing one agent", () => {
  it("renames the agent and confirms the new name from the record", async () => {
    const renamed = { ...ADA, name: "Adele" };
    const path = commandPathOf({
      update: () => answered({ agent: renamed }),
      get: () => answered({ agent: renamed }),
    });
    const preferences = preferenceStoreOf();

    await expect(
      renameAgent(path.port(preferences.port), targetOf("agent-ada"), "  Adele  "),
    ).resolves.toEqual({
      ok: true,
      value: {
        agent: { id: "agent-ada", name: "Adele", description: "writes tests" },
        confirmation: "answered",
      },
    });
    expect(path.calls).toEqual([
      { capability: "agent.update", body: { agent_id: "agent-ada", body: { name: "Adele" } } },
      { capability: "agent.get", body: { agent_id: "agent-ada" } },
    ]);
  });

  it("reports a rename the record does not state", async () => {
    const path = commandPathOf({
      update: () => answered({ agent: { ...ADA, name: "Adele" } }),
      get: () => answered({ agent: ADA }),
    });

    await expect(
      renameAgent(path.port(preferenceStoreOf().port), targetOf("agent-ada"), "Adele"),
    ).resolves.toMatchObject({ ok: false, code: "READ_BACK_MISMATCH", sent: true });
  });

  it("trusts the read-back when the write was accepted but never answered", async () => {
    const renamed = { ...ADA, name: "Adele" };
    const path = commandPathOf({
      update: () => accepted(),
      get: () => answered({ agent: renamed }),
    });

    await expect(
      renameAgent(path.port(preferenceStoreOf().port), targetOf("agent-ada"), "Adele"),
    ).resolves.toMatchObject({
      ok: true,
      value: { agent: { name: "Adele" }, confirmation: "readback" },
    });
  });

  it("reports an unanswered write the record does not state", async () => {
    const path = commandPathOf({
      update: () => accepted(),
      get: () => answered({ agent: ADA }),
    });

    await expect(
      renameAgent(path.port(preferenceStoreOf().port), targetOf("agent-ada"), "Adele"),
    ).resolves.toMatchObject({ ok: false, code: "UNCONFIRMED", sent: true });
  });

  it("keeps the engine's own sentence when it refuses the write", async () => {
    const path = commandPathOf({
      update: () => refused("the name is reserved"),
      get: () => answered({ agent: ADA }),
    });

    const result = await renameAgent(
      path.port(preferenceStoreOf().port),
      targetOf("agent-ada"),
      "Adele",
    );

    if (result.ok) throw new Error("expected a refusal");

    expect(result.code).toBe("REFUSED");
    expect(result.sent).toBe(true);
    expect(result.detail).toBe("the name is reserved");
  });

  it("settles a refused write the record already states", async () => {
    const renamed = { ...ADA, name: "Adele" };
    const path = commandPathOf({
      update: () => refused("nothing to change"),
      get: () => answered({ agent: renamed }),
    });

    await expect(
      renameAgent(path.port(preferenceStoreOf().port), targetOf("agent-ada"), "Adele"),
    ).resolves.toMatchObject({ ok: true, value: { confirmation: "readback" } });
  });

  it("refuses without sending when the captured connection has moved", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf();

    await expect(
      renameAgent(
        {
          ...path.port(preferences.port),
          connection: () => ({ home: "another-home", generation: GENERATION }),
        },
        targetOf("agent-ada"),
        "Adele",
      ),
    ).resolves.toMatchObject({ ok: false, code: "STALE_TARGET", sent: false });
    expect(path.calls).toEqual([]);
  });

  it("refuses a late answer once the binding has moved", async () => {
    const connection = connectionOf();
    const path = commandPathOf({
      update: () => {
        connection.move({ home: HOME, generation: GENERATION + 1 });
        return answered({ agent: { ...ADA, name: "Adele" } });
      },
      get: () => answered({ agent: { ...ADA, name: "Adele" } }),
    });

    const result = await renameAgent(
      { ...path.port(preferenceStoreOf().port), connection: connection.get },
      targetOf("agent-ada"),
      "Adele",
    );

    expect(result).toMatchObject({ ok: false, code: "STALE_TARGET", sent: true });
  });

  it("describes the agent and reads the text back", async () => {
    const described = { ...ADA, description: "keeps the notes" };
    const path = commandPathOf({
      update: () => answered({ agent: described }),
      get: () => answered({ agent: described }),
    });

    await expect(
      describeAgent(path.port(preferenceStoreOf().port), targetOf("agent-ada"), "keeps the notes"),
    ).resolves.toMatchObject({ ok: true, value: { agent: { description: "keeps the notes" } } });
    expect(path.calls[0]).toEqual({
      capability: "agent.update",
      body: { agent_id: "agent-ada", body: { description: "keeps the notes" } },
    });
  });

  it("refuses blank text before anything is sent", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf();
    const port = path.port(preferences.port);

    await expect(renameAgent(port, targetOf("agent-ada"), "   ")).resolves.toMatchObject({
      ok: false,
      code: "EMPTY_NAME",
    });
    await expect(describeAgent(port, targetOf("agent-ada"), " ")).resolves.toMatchObject({
      ok: false,
      code: "EMPTY_DESCRIPTION",
    });
    expect(path.calls).toEqual([]);
  });
});

describe("the pinned set", () => {
  it("reads the stored ids tolerantly and keeps their order", () => {
    expect(
      readPinnedAgentIds(
        preferenceStoreOf({
          [AGENT_PIN_KEY]: ["agent-bo", 7, "agent-ada", "agent-bo", ""],
        }).port,
      ),
    ).toEqual(["agent-bo", "agent-ada"]);
    expect(readPinnedAgentIds(preferenceStoreOf({ [AGENT_PIN_KEY]: "agent-ada" }).port)).toEqual(
      [],
    );
    expect(readPinnedAgentIds(preferenceStoreOf().port)).toEqual([]);
  });

  it("resolves the pinned ids in pin order and reports the ones this home omits", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA, BO] }) });
    const preferences = preferenceStoreOf({
      [AGENT_PIN_KEY]: ["agent-bo", "agent-gone", "agent-ada"],
    });

    await expect(pinnedAgentRecords(path.port(preferences.port))).resolves.toEqual({
      ok: true,
      value: {
        agents: [
          { id: "agent-bo", name: "Bo", description: null },
          { id: "agent-ada", name: "Ada", description: "writes tests" },
        ],
        droppedIds: ["agent-gone"],
      },
    });
    // The id this home could not name stays in the file: an unreadable home must
    // not make the next launch forget the reader's choices.
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-bo", "agent-gone", "agent-ada"]);
  });

  it("answers an empty pinned set without asking the engine", async () => {
    const path = commandPathOf({});

    await expect(pinnedAgentRecords(path.port(preferenceStoreOf().port))).resolves.toEqual({
      ok: true,
      value: { agents: [], droppedIds: [] },
    });
    expect(path.calls).toEqual([]);
  });

  it("pins an agent without renaming it", async () => {
    const path = commandPathOf({ get: () => answered({ agent: ADA }) });
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-bo"] });

    await expect(pinAgent(path.port(preferences.port), targetOf("agent-ada"))).resolves.toEqual({
      ok: true,
      value: {
        agent: { id: "agent-ada", name: "Ada", description: "writes tests" },
        confirmation: "readback",
        pinnedIds: ["agent-bo", "agent-ada"],
        renamed: false,
        alreadyPinned: false,
      },
    });
    expect(preferences.values.get(AGENT_PIN_KEY)).toEqual(["agent-bo", "agent-ada"]);
  });

  it("does not pin an agent twice", async () => {
    const path = commandPathOf({ get: () => answered({ agent: ADA }) });
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(
      pinAgent(path.port(preferences.port), targetOf("agent-ada")),
    ).resolves.toMatchObject({
      ok: true,
      value: { alreadyPinned: true, pinnedIds: ["agent-ada"] },
    });
    expect(preferences.writes()).toBe(0);
  });

  it("reports a pin the same store does not read back, and the name a save did land", async () => {
    const renamed = { ...ADA, name: "Ada Profile" };
    const path = commandPathOf({
      update: () => answered({ agent: renamed }),
      get: () => answered({ agent: renamed }),
    });
    const preferences = preferenceStoreOf({}, { dropsWrites: true });

    await expect(
      saveAgentProfile(path.port(preferences.port), targetOf("agent-ada"), "Ada Profile"),
    ).resolves.toEqual({
      ok: false,
      code: "PIN_NOT_STORED",
      detail: "the pin was written but the same store does not read it.",
      sent: true,
      renamedTo: "Ada Profile",
    });
  });

  it("refuses an unpin of an entry that is not pinned", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-bo"] });

    await expect(
      unpinAgent(path.port(preferences.port), targetOf("agent-ada")),
    ).resolves.toMatchObject({ ok: false, code: "NOT_PINNED", sent: false });
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-bo"]);
  });

  it("removes the last pinned id by deleting the key", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(unpinAgent(path.port(preferences.port), targetOf("agent-ada"))).resolves.toEqual({
      ok: true,
      value: { pinnedIds: [] },
    });
    expect(preferences.values.has(AGENT_PIN_KEY)).toBe(false);
  });

  it("refuses an unpin whose captured connection has moved", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(
      unpinAgent(
        {
          ...path.port(preferences.port),
          connection: () => ({ home: HOME, generation: GENERATION + 1 }),
        },
        targetOf("agent-ada"),
      ),
    ).resolves.toMatchObject({ ok: false, code: "STALE_TARGET" });
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-ada"]);
  });
});

describe("the profile family", () => {
  it("saves a profile by renaming, reading back, then pinning that record", async () => {
    const renamed = { ...ADA, name: "Ada Profile" };
    const path = commandPathOf({
      update: () => answered({ agent: renamed }),
      get: () => answered({ agent: renamed }),
    });
    const preferences = preferenceStoreOf();

    await expect(
      saveAgentProfile(path.port(preferences.port), targetOf("agent-ada"), "Ada Profile"),
    ).resolves.toEqual({
      ok: true,
      value: {
        agent: { id: "agent-ada", name: "Ada Profile", description: "writes tests" },
        confirmation: "answered",
        pinnedIds: ["agent-ada"],
        renamed: true,
        alreadyPinned: false,
      },
    });
    expect(path.calls.map((call) => call.capability)).toEqual(["agent.update", "agent.get"]);
    expect(preferences.values.get(AGENT_PIN_KEY)).toEqual(["agent-ada"]);
  });

  it("refuses a blank profile name before sending", async () => {
    const path = commandPathOf({});
    const preferences = preferenceStoreOf();

    await expect(
      saveAgentProfile(path.port(preferences.port), targetOf("agent-ada"), "  "),
    ).resolves.toMatchObject({ ok: false, code: "EMPTY_NAME" });
    expect(path.calls).toEqual([]);
    expect(preferences.writes()).toBe(0);
  });

  it("locates a profile by the name the records state", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA, BO] }) });
    const preferences = preferenceStoreOf({
      [AGENT_PIN_KEY]: ["agent-bo", "agent-ada"],
    });

    await expect(loadAgentProfile(path.port(preferences.port), "Bo")).resolves.toEqual({
      ok: true,
      value: {
        agent: { id: "agent-bo", name: "Bo", description: null },
        pinnedIds: ["agent-bo", "agent-ada"],
      },
    });
  });

  it("refuses a name no pinned agent states", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA] }) });
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(loadAgentProfile(path.port(preferences.port), "Nobody")).resolves.toMatchObject({
      ok: false,
      code: "NOT_PINNED",
    });
  });

  it("refuses a name two pinned agents share, for loading and for deleting", async () => {
    const twin = { id: "agent-twin", name: "Twin" };
    const alsoTwin = { id: "agent-also", name: "Twin" };
    const path = commandPathOf({ list: () => answered({ agents: [twin, alsoTwin] }) });
    const preferences = preferenceStoreOf({
      [AGENT_PIN_KEY]: ["agent-twin", "agent-also"],
    });
    const port = path.port(preferences.port);

    await expect(loadAgentProfile(port, "Twin")).resolves.toMatchObject({
      ok: false,
      code: "DUPLICATE_NAME",
    });
    await expect(deleteAgentProfile(port, "Twin")).resolves.toMatchObject({
      ok: false,
      code: "DUPLICATE_NAME",
    });
    expect(preferences.writes()).toBe(0);
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-twin", "agent-also"]);
  });

  it("deletes a profile by dropping only its pin", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA, BO] }) });
    const preferences = preferenceStoreOf({
      [AGENT_PIN_KEY]: ["agent-bo", "agent-ada"],
    });

    await expect(deleteAgentProfile(path.port(preferences.port), "Bo")).resolves.toEqual({
      ok: true,
      value: {
        agent: { id: "agent-bo", name: "Bo", description: null },
        pinnedIds: ["agent-ada"],
      },
    });
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-ada"]);
    // A profile delete never removes the agent: only a directory read was sent.
    expect(path.calls.map((call) => call.capability)).toEqual(["agent.list"]);
  });

  it("leaves the entry alone when the connection cannot be read", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA] }) });
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(
      deleteAgentProfile(
        {
          ...path.port(preferences.port),
          connection: () => {
            throw new Error("the connection is gone");
          },
        },
        "Ada",
      ),
    ).resolves.toMatchObject({ ok: false, code: "STALE_TARGET" });
    expect(readPinnedAgentIds(preferences.port)).toEqual(["agent-ada"]);
  });

  it("loads by the id it pinned before, even after an agent was renamed", async () => {
    const path = commandPathOf({ list: () => answered({ agents: [ADA] }) });
    const preferences = preferenceStoreOf({ [AGENT_PIN_KEY]: ["agent-ada"] });

    await expect(loadAgentProfile(path.port(preferences.port), " Ada ")).resolves.toMatchObject({
      ok: true,
      value: { agent: { id: "agent-ada" } },
    });
  });
});
