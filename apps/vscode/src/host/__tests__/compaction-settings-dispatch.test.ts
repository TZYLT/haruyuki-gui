/**
 * The extension host's compaction verbs, over a fake child and a fake window.
 *
 * The cases here are about the wiring, not the protocol: the shared module
 * already proves the read-patch-read and the stored-value rules. What this
 * file pins is
 *
 * - where the connection comes from: the live source, read again after the
 *   answer, never a value the page claimed;
 * - what is refused before a byte moves: another agent, another home, another
 *   generation;
 * - what a late answer becomes: a failure, never a value, so a home switch
 *   during a read cannot paint the previous engine's settings;
 * - how the page's settled shapes are produced from the shared module's
 *   outcomes, including an unconfirmed save.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  COMPACTION_SETTINGS_ACTION_NAMES,
  createCompactionSettingsDispatch,
  isCompactionSettingsAction,
  readCompactionReadRequest,
  readCompactionWriteRequest,
  runCompactionSettingsAction,
} from "../compaction-settings-dispatch.js";
import type { CompactionSettingsSource } from "../compaction-settings-dispatch.js";
import { readSettingsPanelMessage } from "../../shared/settings-panel.js";

const HOME = "C:/engine/home";
const GENERATION = 4;
const AGENT = "agent-ada";
const OTHER_AGENT = "agent-bo";

/** The stored object the fake engine starts with. */
const STORED: Record<string, unknown> = {
  mode: "sliding_window",
  sliding_window_percentage: 0.3,
  prompt: "summarise the tail",
  clip_chars: 4000,
  model: "anthropic/claude-sonnet",
};

/** One fake engine: the live connection, the store and the call log. */
interface FakeEngine {
  readonly source: CompactionSettingsSource;
  /** Every command the dispatcher sent. */
  readonly calls: CommandCall[];
  /** The stored object as the engine would report it now. */
  settings(): Record<string, unknown>;
  /** Move the connection without telling the dispatcher. */
  move(home: string, generation?: number): void;
  /** Switch the agent the document is bound to. */
  bind(agentId: string | null): void;
  /** Run `hook` once before the next reply, so a test can move mid-request. */
  beforeReply(hook: (() => void) | null): void;
  /** Make the engine stop applying patches, so a read-back disagrees. */
  ignoreWrites(ignore: boolean): void;
  /** Make the agent read refuse, so a failure mapping can be drawn. */
  refuseReads(refuse: boolean): void;
}

/**
 * Build a fake engine that answers the two agent capabilities the shared module
 * issues and applies a patch the way the real record would.
 *
 * @param initial the stored settings object
 * @returns the source, its call log and the test handles
 */
function engineOf(initial: Record<string, unknown> = STORED): FakeEngine {
  const calls: CommandCall[] = [];
  let stored: Record<string, unknown> = { ...initial };
  let connection = { home: HOME, generation: GENERATION, phase: "connected" };
  let boundAgent: string | null = AGENT;
  let hook: (() => void) | null = null;
  let ignoreWrites = false;
  let refuseReads = false;

  const source: CompactionSettingsSource = {
    connection: () => ({ ...connection }),
    invoke: async (_home, call) => {
      calls.push(call);
      const run = hook;
      hook = null;
      run?.();

      if (call.capability === "agent.get") {
        if (refuseReads) {
          return {
            ok: false,
            code: "REJECTED",
            detail: "the engine refused the agent read",
          } satisfies CommandReply;
        }

        return {
          ok: true,
          completion: "answered",
          data: { agent: { id: boundAgent ?? AGENT, compaction_settings: { ...stored } } },
        } satisfies CommandReply;
      }

      if (call.capability === "agent.update") {
        if (!ignoreWrites) {
          const body = call.body as { body?: { compaction_settings?: Record<string, unknown> } };
          if (body.body?.compaction_settings !== undefined) {
            stored = { ...body.body.compaction_settings };
          }
        }

        return { ok: true, completion: "answered", data: {} } satisfies CommandReply;
      }

      return {
        ok: false,
        code: "COMMAND_UNKNOWN_CAPABILITY",
        detail: "the fake engine does not answer that capability",
      } satisfies CommandReply;
    },
  };

  return {
    source,
    calls,
    settings: () => ({ ...stored }),
    move(home, generation = connection.generation) {
      connection = { ...connection, home, generation };
    },
    bind(agentId) {
      boundAgent = agentId;
    },
    beforeReply(next) {
      hook = next;
    },
    ignoreWrites(ignore) {
      ignoreWrites = ignore;
    },
    refuseReads(refuse) {
      refuseReads = refuse;
    },
  };
}

/** Build the dispatcher over one fake engine's source. */
function dispatchOver(engine: FakeEngine, boundAgent: string | null = AGENT) {
  return createCompactionSettingsDispatch({
    source: engine.source,
    agentId: () => boundAgent,
  });
}

/** One read request for the fake engine's agent. */
function readRequest(agentId = AGENT, home = HOME, generation = GENERATION) {
  return { agentId, scope: { home, generation } };
}

/** One write request that changes only the rate. */
function writeRequest(percent: number) {
  return { ...readRequest(), percent };
}

describe("the compaction settings dispatcher", () => {
  it("publishes the two action names and claims only them", () => {
    expect([...COMPACTION_SETTINGS_ACTION_NAMES]).toEqual([
      "readCompactionSettings",
      "writeCompactionSettings",
    ]);
    expect(isCompactionSettingsAction("readCompactionSettings")).toBe(true);
    expect(isCompactionSettingsAction("writeCompactionSettings")).toBe(true);
    expect(isCompactionSettingsAction("readSecretNames")).toBe(false);
  });

  it("reads one agent's settings and projects the stored facts", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toEqual({
      ok: true,
      value: {
        mode: "sliding_window",
        modeSupported: true,
        percent: 30,
        prompt: "summarise the tail",
        clipChars: 4000,
      },
    });
    expect(engine.calls).toEqual([{ capability: "agent.get", body: { agent_id: AGENT } }]);
  });

  it("maps an engine refusal onto the page's read failure", async () => {
    const engine = engineOf();
    engine.refuseReads(true);
    const actions = dispatchOver(engine);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "REFUSED" } });
    expect(engine.calls).toHaveLength(1);
  });

  it("reports a connection that cannot be stated instead of sending", async () => {
    const engine = engineOf();
    engine.move("");
    const actions = dispatchOver(engine);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { code: "NOT_CONNECTED" } });
    expect(engine.calls).toHaveLength(0);
  });

  it("refuses another agent before sending anything", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine, OTHER_AGENT);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(engine.calls).toHaveLength(0);
  });

  it("refuses a home or generation that is not the live connection", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);

    const moved = await actions.readCompactionSettings(readRequest(AGENT, "C:/other", GENERATION));
    const older = await actions.readCompactionSettings(readRequest(AGENT, HOME, GENERATION - 1));

    expect(moved).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(older).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(engine.calls).toHaveLength(0);
  });

  it("discards a read whose home moved while the answer was travelling", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);
    engine.beforeReply(() => engine.move("C:/engine/other"));

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    // The request did travel: the discard is about the answer, not the send.
    expect(engine.calls).toHaveLength(1);
  });

  it("discards a read whose agent moved while the answer was travelling", async () => {
    const engine = engineOf();
    let bound: string | null = AGENT;
    const dispatcher = createCompactionSettingsDispatch({
      source: engine.source,
      agentId: () => bound,
    });
    engine.beforeReply(() => {
      bound = OTHER_AGENT;
    });

    const result = await dispatcher.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(engine.calls).toHaveLength(1);
  });

  it("writes the rate, reads back and confirms the stored value", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);

    const result = await actions.writeCompactionSettings(writeRequest(40));

    expect(result).toEqual({
      ok: true,
      value: {
        kind: "confirmed",
        value: {
          mode: "sliding_window",
          modeSupported: true,
          percent: 40,
          prompt: "summarise the tail",
          clipChars: 4000,
        },
        changed: { mode: null, percent: 40 },
      },
    });
    // read, patch, read: the write carries the untouched fields over verbatim.
    expect(engine.calls.map((call) => call.capability)).toEqual([
      "agent.get",
      "agent.update",
      "agent.get",
    ]);
    expect(engine.settings()).toMatchObject({
      sliding_window_percentage: 0.4,
      prompt: "summarise the tail",
      clip_chars: 4000,
    });
  });

  it("reports an unconfirmed save when the read-back disagrees", async () => {
    const engine = engineOf();
    engine.ignoreWrites(true);
    const actions = dispatchOver(engine);

    const result = await actions.writeCompactionSettings(writeRequest(40));

    expect(result).toMatchObject({
      ok: true,
      value: {
        kind: "unconfirmed",
        value: { percent: 30 },
        changed: { mode: null, percent: 40 },
        mismatched: ["percent"],
      },
    });
  });

  it("discards a write whose home moved before the read-back, as an effect failure", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);
    engine.beforeReply(() => engine.move("C:/engine/other"));

    const result = await actions.writeCompactionSettings(writeRequest(40));

    expect(result).toMatchObject({ ok: false, failure: { phase: "effect", code: "STALE" } });
    // One read travelled, then the patch was never sent under the moved home.
    expect(engine.calls).toHaveLength(1);
  });

  it("refuses a target that names no agent or no scope", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);

    const result = await actions.readCompactionSettings({
      agentId: "",
      scope: { home: "", generation: 0 },
    });

    expect(result).toMatchObject({ ok: false, failure: { code: "STALE" } });
    expect(engine.calls).toHaveLength(0);
  });

  it("decodes only well-formed read and write requests", () => {
    expect(readCompactionReadRequest(readRequest())).toEqual(readRequest());
    expect(readCompactionReadRequest({ agentId: AGENT })).toBeNull();
    expect(
      readCompactionReadRequest({ agentId: AGENT, scope: { home: "", generation: 0 } }),
    ).toBeNull();
    expect(
      readCompactionReadRequest({ agentId: AGENT, scope: { home: HOME, generation: -1 } }),
    ).toBeNull();
    expect(readCompactionWriteRequest({ ...readRequest(), percent: 30 })).toEqual({
      ...readRequest(),
      percent: 30,
    });
    expect(readCompactionWriteRequest({ ...readRequest(), mode: "sliding_window" })).toEqual({
      ...readRequest(),
      mode: "sliding_window",
    });
    expect(readCompactionWriteRequest({ ...readRequest(), percent: "30" })).toBeNull();
    expect(readCompactionWriteRequest({ ...readRequest(), mode: "" })).toBeNull();
  });

  it("answers the settings route for its own actions only", async () => {
    const engine = engineOf();
    const actions = dispatchOver(engine);

    expect(await runCompactionSettingsAction(actions, "readSecretNames", {})).toBeUndefined();
    expect(await runCompactionSettingsAction(actions, "readCompactionSettings", {})).toMatchObject({
      ok: false,
      failure: { phase: "read", code: "INVALID" },
    });
    expect(
      await runCompactionSettingsAction(actions, "readCompactionSettings", readRequest()),
    ).toMatchObject({ ok: true, value: { percent: 30 } });
  });
});

describe("the settings context message", () => {
  it("carries the live compaction scope beside the pair and generation", () => {
    const message = readSettingsPanelMessage({
      kind: "settings.context",
      requestId: "context-1",
      scope: { agentId: AGENT, conversationId: "default" },
      generation: GENERATION,
      compactionScope: { home: HOME, generation: GENERATION },
    });

    expect(message).toEqual({
      kind: "settings.context",
      requestId: "context-1",
      scope: { agentId: AGENT, conversationId: "default" },
      generation: GENERATION,
      compactionScope: { home: HOME, generation: GENERATION },
    });
  });

  it("refuses a context whose compaction scope is unusable", () => {
    const base = {
      kind: "settings.context",
      requestId: "context-1",
      scope: null,
      generation: GENERATION,
    };

    expect(
      readSettingsPanelMessage({
        ...base,
        compactionScope: { home: "", generation: GENERATION },
      }),
    ).toBeNull();
    expect(
      readSettingsPanelMessage({ ...base, compactionScope: { home: HOME, generation: -1 } }),
    ).toBeNull();
    // A context that names no live connection is the connected-shell case.
    expect(readSettingsPanelMessage({ ...base, compactionScope: null })).toBeNull();
    expect(readSettingsPanelMessage(base)).toEqual(base);
  });
});
