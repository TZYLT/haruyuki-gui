/**
 * The desktop's compaction verbs, over a fake command dispatcher and window.
 *
 * The shared module already proves the read-patch-read and the stored-value
 * rules; these cases pin the main-process wiring:
 *
 * - the port is the live dispatcher, and the fence is the window's own agent,
 *   home and generation, checked before the send and again after the answer;
 * - a late answer from a window that moved is a failure, never a value;
 * - the page's settled shapes are produced from the shared module's outcomes,
 *   including an unconfirmed save;
 * - the IPC-facing decoders accept exactly the page's request shape.
 */

import { describe, expect, it } from "vitest";

import type { AgentConnection, CommandCall, CommandReply } from "@haruyuki/core";

import {
  COMPACTION_SETTINGS_ACTION_NAMES,
  createCompactionSettingsActions,
  isCompactionSettingsAction,
  readCompactionReadRequest,
  readCompactionWriteRequest,
  runCompactionSettingsAction,
} from "../compaction-settings-ipc.js";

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
};

/** One fake desktop engine: a call log, the live window and the store. */
interface FakeDesktop {
  readonly deps: Parameters<typeof createCompactionSettingsActions>[0];
  /** Every command the dispatcher sent. */
  readonly calls: CommandCall[];
  /** The stored object as the engine would report it now. */
  settings(): Record<string, unknown>;
  /** Move the window's connection without telling the dispatcher. */
  move(home: string, generation?: number): void;
  /** Switch the agent the window shows. */
  bind(agentId: string | null): void;
  /** Run `hook` once before the next reply, so a test can move mid-request. */
  beforeReply(hook: (() => void) | null): void;
  /** Make the engine stop applying patches, so a read-back disagrees. */
  ignoreWrites(ignore: boolean): void;
  /** Make the agent read refuse, so a failure mapping can be drawn. */
  refuseReads(refuse: boolean): void;
}

/**
 * Build a fake engine that answers the two agent capabilities and applies a
 * patch the way the real record would.
 *
 * @param initial the stored settings object
 * @returns the deps, the call log and the test handles
 */
function desktopOf(initial: Record<string, unknown> = STORED): FakeDesktop {
  const calls: CommandCall[] = [];
  let stored: Record<string, unknown> = { ...initial };
  let connection: AgentConnection = { home: HOME, generation: GENERATION };
  let boundAgent: string | null = AGENT;
  let hook: (() => void) | null = null;
  let ignoreWrites = false;
  let refuseReads = false;

  const invoke = async (call: CommandCall): Promise<CommandReply> => {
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
  };

  return {
    deps: {
      invoke,
      connection: () => ({ ...connection }),
      agentId: () => boundAgent,
    },
    calls,
    settings: () => ({ ...stored }),
    move(home, generation = connection.generation) {
      connection = { home, generation };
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

/** One read request for the fake window. */
function readRequest(agentId = AGENT, home = HOME, generation = GENERATION) {
  return { agentId, scope: { home, generation } };
}

/** One write request that changes only the rate. */
function writeRequest(percent: number) {
  return { ...readRequest(), percent };
}

describe("the desktop compaction verbs", () => {
  it("publishes the two action names and claims only them", () => {
    expect([...COMPACTION_SETTINGS_ACTION_NAMES]).toEqual([
      "readCompactionSettings",
      "writeCompactionSettings",
    ]);
    expect(isCompactionSettingsAction("readCompactionSettings")).toBe(true);
    expect(isCompactionSettingsAction("writeCompactionSettings")).toBe(true);
    expect(isCompactionSettingsAction("readProviders")).toBe(false);
  });

  it("reads one agent's settings over the live dispatcher", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);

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
    expect(fake.calls).toEqual([{ capability: "agent.get", body: { agent_id: AGENT } }]);
  });

  it("maps an engine refusal onto the page's read failure", async () => {
    const fake = desktopOf();
    fake.refuseReads(true);
    const actions = createCompactionSettingsActions(fake.deps);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "REFUSED" } });
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses another agent before sending anything", async () => {
    const fake = desktopOf();
    fake.bind(OTHER_AGENT);
    const actions = createCompactionSettingsActions(fake.deps);

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("refuses a home or generation the main process no longer serves", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);

    const other = await actions.readCompactionSettings(readRequest(AGENT, "C:/other", GENERATION));
    const older = await actions.readCompactionSettings(readRequest(AGENT, HOME, GENERATION - 1));

    expect(other).toMatchObject({ ok: false, failure: { code: "STALE" } });
    expect(older).toMatchObject({ ok: false, failure: { code: "STALE" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("discards a read whose home moved while the answer was travelling", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);
    fake.beforeReply(() => fake.move("C:/engine/other"));

    const result = await actions.readCompactionSettings(readRequest());

    expect(result).toMatchObject({ ok: false, failure: { phase: "read", code: "STALE" } });
    expect(fake.calls).toHaveLength(1);
  });

  it("writes the rate, reads back and confirms the stored value", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);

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
    expect(fake.calls.map((call) => call.capability)).toEqual([
      "agent.get",
      "agent.update",
      "agent.get",
    ]);
    expect(fake.settings()).toMatchObject({
      sliding_window_percentage: 0.4,
      prompt: "summarise the tail",
      clip_chars: 4000,
    });
  });

  it("reports an unconfirmed save when the read-back disagrees", async () => {
    const fake = desktopOf();
    fake.ignoreWrites(true);
    const actions = createCompactionSettingsActions(fake.deps);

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
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);
    fake.beforeReply(() => fake.move("C:/engine/other"));

    const result = await actions.writeCompactionSettings(writeRequest(40));

    expect(result).toMatchObject({ ok: false, failure: { phase: "effect", code: "STALE" } });
    expect(fake.calls).toHaveLength(1);
  });

  it("refuses a request that names no agent", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);

    const result = await actions.readCompactionSettings({
      agentId: "",
      scope: { home: HOME, generation: GENERATION },
    });

    expect(result).toMatchObject({ ok: false, failure: { code: "STALE" } });
    expect(fake.calls).toHaveLength(0);
  });

  it("decodes only well-formed read and write requests", () => {
    expect(readCompactionReadRequest(readRequest())).toEqual(readRequest());
    expect(readCompactionReadRequest(null)).toBeNull();
    expect(readCompactionReadRequest({ agentId: AGENT })).toBeNull();
    expect(
      readCompactionReadRequest({ agentId: AGENT, scope: { home: "", generation: 0 } }),
    ).toBeNull();
    expect(
      readCompactionReadRequest({ agentId: AGENT, scope: { home: HOME, generation: -1 } }),
    ).toBeNull();
    expect(readCompactionWriteRequest({ ...readRequest(), mode: "sliding_window" })).toEqual({
      ...readRequest(),
      mode: "sliding_window",
    });
    expect(readCompactionWriteRequest({ ...readRequest(), percent: 30 })).toEqual({
      ...readRequest(),
      percent: 30,
    });
    expect(readCompactionWriteRequest({ ...readRequest(), percent: "30" })).toBeNull();
    expect(readCompactionWriteRequest({ ...readRequest(), mode: "" })).toBeNull();
  });

  it("answers the settings route for its own actions only", async () => {
    const fake = desktopOf();
    const actions = createCompactionSettingsActions(fake.deps);

    expect(await runCompactionSettingsAction(actions, "readProviders", {})).toBeUndefined();
    expect(await runCompactionSettingsAction(actions, "writeCompactionSettings", {})).toMatchObject(
      {
        ok: false,
        failure: { phase: "save", code: "INVALID" },
      },
    );
    expect(
      await runCompactionSettingsAction(actions, "writeCompactionSettings", writeRequest(40)),
    ).toMatchObject({ ok: true, value: { kind: "confirmed", value: { percent: 40 } } });
  });
});
