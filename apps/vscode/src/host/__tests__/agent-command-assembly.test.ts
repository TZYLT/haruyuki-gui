/**
 * The production agent command assembly, driven over synthetic child frames.
 *
 * No host is started and no editor API is touched: the runtime source, the
 * preference store, the session request path, the frame listener, the timers and
 * the native ports are all fakes. The assertions are about the assembly's own
 * decisions -- what it carries, what it asks the child, what it shows a reader,
 * and what it refuses once an answer can no longer be trusted.
 */

import { describe, expect, it } from "vitest";
import { AGENT_PIN_KEY, AGENT_PERSONALITY_PRESETS } from "@haruyuki/core";
import type { AgentPersonalityPreset, CommandCall, CommandReply } from "@haruyuki/core";
import type { SubagentEntity } from "@haruyuki/protocol";

import { classifyReloadReply } from "../../shared/reload-result.js";
import type { AgentCommandConfirmation } from "../agent-command-dispatch.js";
import {
  createAgentCommandAssembly,
  createComposedPanelCommandDispatch,
} from "../agent-command-assembly.js";

const HOME = "C:/engine/home";
const GENERATION = 7;
const SCOPE = { agentId: "agent-ada", conversationId: "conv-1" };
const ADA = { id: "agent-ada", name: "Ada", description: "writes tests" };
const BO = { id: "agent-bo", name: "Bo", description: null };

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param engineText the engine's own sentence @returns one refused reply */
function refused(engineText: string): CommandReply {
  return { ok: false, code: "REJECTED", detail: "the engine refused", engineText };
}

/** One subagent run, with the fields a projection must carry through. */
function runOf(overrides: Partial<SubagentEntity> = {}): SubagentEntity {
  return {
    subagentId: "sub-1",
    parentAgentId: "agent-ada",
    conversationId: "conv-1",
    type: "General",
    description: null,
    status: "running",
    totalTokens: 0,
    durationMs: null,
    error: null,
    ...overrides,
  };
}

/** One request the assembly put on the child's session wire. */
interface ParsedRequest {
  readonly raw: string;
  readonly home: string;
  readonly kind?: string;
  readonly t?: string;
  readonly reqId?: string;
  readonly requestId?: string;
  readonly action?: string;
  readonly selector?: string;
  readonly params?: Readonly<Record<string, unknown>>;
}

/** One scheduled timer, kept so a test decides when it fires. */
interface FakeTimer {
  readonly callback: () => void;
}

/** What a test may change about the rig. */
interface RigOptions {
  /** `false` makes the connection getter throw, as a disposed runtime would. */
  readonly online?: boolean;
  /** Answers the native confirmation returns, in order; default is `false`. */
  readonly confirmAnswers?: boolean[];
  /** Answers the native picker returns, in order; default is `undefined`. */
  readonly presetPicks?: (AgentPersonalityPreset | undefined)[];
  /** Overrides for the fake child's capability answers. */
  readonly answers?: ReadonlyMap<string, (call: CommandCall) => CommandReply>;
  /** The pinned ids the preference file starts with. */
  readonly pinned?: readonly string[];
}

/** One assembly and everything a case can observe about it. */
interface Rig {
  readonly assembly: ReturnType<typeof createAgentCommandAssembly>;
  readonly run: (path: string, args?: string) => Promise<CommandReply>;
  readonly confirmations: AgentCommandConfirmation[];
  readonly picks: (readonly AgentPersonalityPreset[])[];
  readonly focuses: string[];
  readonly refreshes: () => number;
  readonly requests: readonly ParsedRequest[];
  readonly calls: readonly { readonly home: string; readonly call: CommandCall }[];
  readonly logs: readonly string[];
  readonly deliver: (message: unknown, connection?: AgentCommandConnectionLike) => void;
  readonly answerSelect: (
    selector: string,
    value: unknown,
    epoch: number,
    revision: number,
  ) => void;
  readonly answerRequest: (
    reqId: string,
    selector: string,
    value: unknown,
    epoch: number,
    revision: number,
  ) => void;
  readonly answerSettings: (requestId: string, value: unknown) => void;
  readonly flushTimers: () => void;
  readonly move: (home: string, generation: number) => void;
  readonly setOnline: (online: boolean) => void;
  readonly unsubscribed: () => number;
}

/** The connection shape the frame listener is handed. */
interface AgentCommandConnectionLike {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** @param value whatever carried JSON @returns the record, or `null` */
function recordOf(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/**
 * Build one assembly over the fakes.
 *
 * @param options which native ports answer and what the child states
 * @returns the assembly and its recorders
 */
function createRig(options: RigOptions = {}): Rig {
  const answers = new Map<string, (call: CommandCall) => CommandReply>([
    ["agent.list", () => answered({ agents: [ADA, BO] })],
    ["agent.update", () => answered({})],
    ["agent.get", () => answered({ agent: { id: ADA.id, system: "prompt" } })],
    [
      "agent.personalityApply",
      () => answered({ success: true, changed: true, applied: true, requires_recompile: true }),
    ],
  ]);

  for (const [capability, answer] of options.answers ?? []) answers.set(capability, answer);

  const store = new Map<string, unknown>(
    options.pinned === undefined ? [] : [[AGENT_PIN_KEY, [...options.pinned]]],
  );
  const confirmations: AgentCommandConfirmation[] = [];
  const picks: (readonly AgentPersonalityPreset[])[] = [];
  const focuses: string[] = [];
  const confirmAnswers = [...(options.confirmAnswers ?? [])];
  const presetPicks = [...(options.presetPicks ?? [])];
  const requests: ParsedRequest[] = [];
  const calls: { readonly home: string; readonly call: CommandCall }[] = [];
  const logs: string[] = [];
  const timers: FakeTimer[] = [];
  const listeners = new Set<
    (
      frame: { readonly channel: string; readonly payload: string },
      connection: AgentCommandConnectionLike,
    ) => void
  >();
  let refreshes = 0;
  let unsubscribes = 0;
  let online = options.online ?? true;
  let connection: AgentCommandConnectionLike = {
    home: HOME,
    generation: GENERATION,
    phase: "connected",
  };

  /** @param message one child message @param connection the frame's connection */
  function deliver(
    message: unknown,
    frameConnection: AgentCommandConnectionLike = connection,
  ): void {
    const frame = { channel: "control", payload: JSON.stringify(message) };

    for (const listener of [...listeners]) listener(frame, frameConnection);
  }

  const rig: Rig = {
    assembly: createAgentCommandAssembly({
      source: {
        connection: () => {
          if (!online) throw new Error("no connection");

          return connection;
        },
        async invoke(home, call) {
          calls.push({ home, call });

          const answer = answers.get(call.capability);

          return answer === undefined
            ? refused(`unexpected capability ${call.capability}`)
            : answer(call);
        },
      },
      preferences: {
        get: (key) => store.get(key),
        set: (key, value) => {
          store.set(key, value);
        },
        delete: (key) => {
          store.delete(key);
        },
      },
      sessionRequest: (home, payload) => {
        const parsed = JSON.parse(payload) as Readonly<Record<string, unknown>>;
        const body = recordOf(parsed["body"]);
        const selector = body === null ? null : body["selector"];
        const params = body === null ? parsed["params"] : body["params"];

        requests.push({
          raw: payload,
          home,
          ...(typeof parsed["kind"] === "string" ? { kind: parsed["kind"] } : {}),
          ...(typeof parsed["t"] === "string" ? { t: parsed["t"] } : {}),
          ...(typeof parsed["requestId"] === "string" ? { requestId: parsed["requestId"] } : {}),
          ...(typeof parsed["action"] === "string" ? { action: parsed["action"] } : {}),
          ...(typeof parsed["reqId"] === "string" ? { reqId: parsed["reqId"] } : {}),
          ...(typeof selector === "string" ? { selector } : {}),
          ...(recordOf(params) === null
            ? {}
            : { params: params as Readonly<Record<string, unknown>> }),
        });

        return true;
      },
      onFrame: (listener) => {
        listeners.add(listener);

        return () => {
          unsubscribes += 1;
          listeners.delete(listener);
        };
      },
      confirm: async (request) => {
        confirmations.push(request);

        return confirmAnswers.shift() ?? false;
      },
      pickPreset: async (presets) => {
        picks.push(presets);

        return presetPicks.shift();
      },
      focus: (section) => {
        focuses.push(section);
      },
      refresh: () => {
        refreshes += 1;
      },
      log: (code) => {
        logs.push(code);
      },
      timers: {
        setTimeout: (callback) => {
          const timer = { callback };

          timers.push(timer);

          return timer;
        },
        clearTimeout: (handle) => {
          const index = timers.indexOf(handle as FakeTimer);

          if (index !== -1) timers.splice(index, 1);
        },
      },
    }),
    run: (path, args = "") => rig.assembly.dispatch.run(SCOPE, path, args),
    confirmations,
    picks,
    focuses,
    refreshes: () => refreshes,
    requests,
    calls,
    logs,
    deliver,
    answerSelect(selector, value, epoch, revision) {
      const request = [...requests].reverse().find((entry) => entry.selector === selector);

      if (request?.reqId === undefined) {
        throw new Error(`no ${selector} request was recorded`);
      }

      rig.answerRequest(request.reqId, selector, value, epoch, revision);
    },
    answerRequest(reqId, selector, value, epoch, revision) {
      deliver({
        t: "session.result",
        reqId,
        body: { ok: true, selector, params: {}, epoch, revision, value },
      });
    },
    answerSettings(requestId, value) {
      deliver({ t: "session.result", body: { kind: "settings.action.result", requestId, value } });
    },
    flushTimers() {
      for (const timer of timers.splice(0)) timer.callback();
    },
    move: (home, generation) => {
      connection = { home, generation, phase: "connected" };
    },
    setOnline: (next) => {
      online = next;
    },
    unsubscribed: () => unsubscribes,
  };

  return rig;
}

/**
 * Wait until the assembly has put one request on the child's wire.
 *
 * @param rig the rig @param predicate what the request looks like
 * @returns the request
 */
async function untilRequest(
  rig: Rig,
  predicate: (request: ParsedRequest) => boolean,
): Promise<ParsedRequest> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const found = rig.requests.find(predicate);

    if (found !== undefined) return found;

    await Promise.resolve();
  }

  throw new Error("the assembly did not send the expected request");
}

describe("the agent command assembly", () => {
  it("carries every agent path the dispatcher declares", () => {
    const rig = createRig();
    const paths = [
      "agent list",
      "agent pinned",
      "agent rename",
      "agent describe",
      "agent pin",
      "agent unpin",
      "agent profile",
      "agent personality",
      "agent system",
      "agent toolset",
      "agent subagents",
    ];

    for (const path of paths) expect(rig.assembly.dispatch.handles(path)).toBe(true);

    expect(rig.assembly.dispatch.handles("session rename")).toBe(false);
  });

  it("answers a listing with the visible sentence and keeps the structure", async () => {
    const rig = createRig();

    const reply = await rig.run("agent list");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    expect(data?.["output"]).toBe("2 agents: Ada, Bo.");
    expect(data?.["agents"]).toHaveLength(2);
    expect(classifyReloadReply(reply)).toEqual({
      kind: "completed",
      output: "2 agents: Ada, Bo.",
    });
    expect(rig.calls).toEqual([{ home: HOME, call: { capability: "agent.list", body: {} } }]);
  });

  it("names the pinned set and the ids its listing no longer resolves", async () => {
    const rig = createRig({ pinned: ["agent-ada", "agent-gone"] });

    const reply = await rig.run("agent pinned");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe(
      "Pinned agents: Ada. 1 pinned id no longer resolves to a listed agent; it stays in the preference file.",
    );
    expect(data?.["droppedIds"]).toEqual(["agent-gone"]);
  });

  it("states the profile verbs a usage answer carries", async () => {
    const rig = createRig();

    const reply = await rig.run("agent profile");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe("Profile verbs: save <name>, load <name>, delete <name>.");
  });

  it("reads the subagent runs after the child answers the select", async () => {
    const rig = createRig();

    const first = await rig.run("agent subagents");

    expect(first).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });

    const request = await untilRequest(rig, (entry) => entry.selector === "entity.subagents");

    expect(request.t).toBe("session.select");
    expect(request.params).toEqual({ conversationId: "conv-1" });

    rig.answerSelect(
      "entity.subagents",
      [runOf(), runOf({ subagentId: "sub-2", status: "completed" })],
      1,
      1,
    );

    const second = await rig.run("agent subagents");
    const data = recordOf((second as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe("2 subagent runs: 1 running, 1 completed.");
    expect(second).toMatchObject({ ok: true, completion: "answered" });
  });

  it("re-reads the runs when the subagent tree moves and drops a superseded answer", async () => {
    const rig = createRig();

    await rig.run("agent subagents");

    const first = await untilRequest(rig, (entry) => entry.selector === "entity.subagents");

    rig.deliver({
      t: "session.view",
      body: {
        instanceId: "sidebar-1",
        selector: "view.subagentTree",
        params: { conversationId: "conv-1" },
        epoch: 1,
        revision: 1,
        value: [],
      },
    });

    const second = await untilRequest(
      rig,
      (entry) => entry.selector === "entity.subagents" && entry.reqId !== first.reqId,
    );

    // The answer to the superseded read must not fill the cache.
    rig.answerRequest(first.reqId as string, "entity.subagents", [runOf()], 2, 2);

    const before = await rig.run("agent subagents");

    expect(before).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });

    rig.answerRequest(
      second.reqId as string,
      "entity.subagents",
      [runOf({ status: "error" })],
      3,
      3,
    );

    const after = await rig.run("agent subagents");
    const data = recordOf((after as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe("1 subagent run: 1 failed.");
  });

  it("reports an unpublished subagent table instead of an empty delegation", async () => {
    const rig = createRig();

    await rig.run("agent subagents");

    const request = await untilRequest(rig, (entry) => entry.selector === "entity.subagents");

    rig.answerRequest(request.reqId as string, "entity.subagents", [], 1, 1);

    const reply = await rig.run("agent subagents");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe("No subagent runs were delegated in this conversation.");
  });

  it("writes the toolset through the settings action family", async () => {
    const rig = createRig();

    const pending = rig.run("agent toolset", "codex");
    const request = await untilRequest(rig, (entry) => entry.action === "writeToolset");

    expect(request.kind).toBe("settings.action");
    expect(request.params).toEqual({
      scope: { agentId: "agent-ada", conversationId: "conv-1" },
      generation: GENERATION,
      preference: "codex",
    });

    rig.answerSettings(request.requestId as string, {
      ok: true,
      value: {
        scope: { agentId: "agent-ada", conversationId: "conv-1" },
        generation: GENERATION,
        permissionMode: null,
        permissionModeLock: "unlocked",
        rules: { state: "none" },
        cwd: null,
        cwdRevision: null,
        toolsets: { state: "listed", choices: [{ id: "codex", label: "Codex" }] },
        toolsetPreference: "codex",
      },
    });

    const reply = await pending;
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe('The toolset preference is now "codex" (Codex).');
    expect(data?.["preference"]).toBe("codex");
    expect(rig.refreshes()).toBe(1);
  });

  it("reports an unanswered toolset write as a provable refusal", async () => {
    const rig = createRig();

    const pending = rig.run("agent toolset", "codex");

    await untilRequest(rig, (entry) => entry.action === "writeToolset");
    rig.flushTimers();

    const reply = await pending;

    expect(reply.ok).toBe(false);
    expect(reply.ok === false && reply.code).toBe("REJECTED");
    expect(reply.ok === false && reply.detail).toContain("effect/engine-timeout");
    expect(classifyReloadReply(reply).kind).toBe("refused");
  });

  it("surfaces the child's reason when the settings action refuses", async () => {
    const rig = createRig();

    const pending = rig.run("agent toolset", "codex");
    const request = await untilRequest(rig, (entry) => entry.action === "writeToolset");

    rig.answerSettings(request.requestId as string, {
      ok: false,
      failure: { phase: "save", detail: "the engine said no" },
    });

    const reply = await pending;

    expect(reply.ok === false && reply.code).toBe("REJECTED");
    expect(reply.ok === false && reply.detail).toContain("the engine said no");
    expect(classifyReloadReply(reply)).toMatchObject({
      kind: "refused",
      reason: expect.stringContaining("the engine said no"),
    });
  });

  it("renames through the owner, reads it back and refreshes once", async () => {
    const rig = createRig({
      answers: new Map([
        [
          "agent.get",
          () => answered({ agent: { id: ADA.id, name: "Ada Lovelace", description: null } }),
        ],
      ]),
    });

    const reply = await rig.run("agent rename", "Ada Lovelace");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    expect(data?.["output"]).toBe('The agent is now named "Ada Lovelace".');
    expect(rig.refreshes()).toBe(1);
    expect(rig.calls.map((entry) => entry.call.capability)).toContain("agent.update");
  });

  it("asks the native confirmation before a profile save and obeys a cancel", async () => {
    const rig = createRig({ confirmAnswers: [false] });

    const reply = await rig.run("agent profile", "save daily");

    expect(rig.confirmations).toEqual([
      { kind: "profile-save", agentId: "agent-ada", name: "daily" },
    ]);
    expect(reply.ok === false && reply.code).toBe("REJECTED");
    expect(classifyReloadReply(reply).kind).toBe("refused");
    expect(rig.requests).toEqual([]);
  });

  it("offers the presets, confirms, and states the recompile a personality needs", async () => {
    const rig = createRig({ presetPicks: ["linus"], confirmAnswers: [true] });

    const reply = await rig.run("agent personality");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(rig.picks).toEqual([AGENT_PERSONALITY_PRESETS]);
    expect(rig.confirmations).toEqual([
      { kind: "personality", agentId: "agent-ada", preset: "linus" },
    ]);
    expect(data?.["output"]).toContain(
      "A recompile is required before it reaches the running conversation.",
    );
    expect(data?.["output"]).toContain("The preset is in effect for the next turn.");
    expect(rig.refreshes()).toBe(1);
  });

  it("never claims a preset is applied when the answer says it is not", async () => {
    const rig = createRig({
      presetPicks: ["blank"],
      confirmAnswers: [true],
      answers: new Map([
        [
          "agent.personalityApply",
          () =>
            answered({ success: true, changed: false, applied: false, requires_recompile: true }),
        ],
      ]),
    });

    const reply = await rig.run("agent personality");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toContain(
      "The agent's memory already held the chosen preset, so nothing was rewritten.",
    );
    expect(data?.["output"]).toContain("The preset is not yet in effect for the next turn.");
    expect(data?.["output"]).not.toContain("The preset is in effect for the next turn.");
    expect(data?.["output"]).toContain(
      "A recompile is required before it reaches the running conversation.",
    );
  });

  it("states the system prompt write and its recompile", async () => {
    const rig = createRig({
      answers: new Map([
        ["agent.get", () => answered({ agent: { id: ADA.id, system: "be terse" } })],
      ]),
    });

    const reply = await rig.run("agent system", "be terse");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    expect(data?.["output"]).toBe(
      "The agent's system prompt was saved. A recompile is required before it reaches the running conversation.",
    );
    expect(rig.refreshes()).toBe(1);
  });

  it("opens the settings control when no toolset was named", async () => {
    const rig = createRig();

    const reply = await rig.run("agent toolset");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(rig.focuses).toEqual(["toolset"]);
    expect(data?.["focused"]).toBe("toolset");
    expect(data?.["output"]).toBe("The settings page was opened on the toolset control.");
  });

  it("keeps an engine refusal in the vocabulary the result reader classifies", async () => {
    const rig = createRig({
      answers: new Map([["agent.list", () => refused("the engine is not ready")]]),
    });

    const reply = await rig.run("agent list");

    expect(reply.ok === false && reply.code).toBe("REJECTED");
    expect(classifyReloadReply(reply)).toEqual({
      kind: "refused",
      reason: "the engine is not ready",
    });
  });

  it("releases the frame subscription once", () => {
    const rig = createRig();

    rig.assembly.dispose();
    rig.assembly.dispose();

    expect(rig.unsubscribed()).toBe(1);
    expect(rig.logs).toEqual([]);
  });

  it("refuses an agent command while the connection cannot be named", async () => {
    const rig = createRig({ online: false });

    const reply = await rig.run("agent list");

    expect(reply.ok === false && reply.code).toBe("NOT_CONNECTED");
    expect(rig.calls).toEqual([]);
  });
});

describe("the composed panel command dispatcher", () => {
  it("carries the real assembly's agent paths before the session paths", async () => {
    const rig = createRig();
    const composed = createComposedPanelCommandDispatch(rig.assembly.dispatch, () => undefined);

    expect(composed.handles("agent subagents")).toBe(true);
    expect(composed.handles("compact.select-topic")).toBe(false);

    const reply = await composed.run(SCOPE, "agent profile", "");
    const data = recordOf((reply as { readonly data?: unknown }).data);

    expect(data?.["output"]).toBe("Profile verbs: save <name>, load <name>, delete <name>.");
  });

  it("runs an agent path first, a session path second, and refuses the rest", async () => {
    const sessionRuns: string[] = [];
    const session = {
      handles: (path: string): boolean => path === "session rename",
      async run() {
        sessionRuns.push("session rename");

        return answered({ output: "the session ran" });
      },
    };
    const composed = createComposedPanelCommandDispatch(
      {
        handles: (path) => path === "agent list",
        async run() {
          return answered({ output: "the agent ran" });
        },
      },
      () => session,
    );

    expect(composed.handles("agent list")).toBe(true);
    expect(composed.handles("session rename")).toBe(true);
    expect(composed.handles("agent subagents")).toBe(false);

    await expect(composed.run(SCOPE, "agent list", "")).resolves.toMatchObject({ ok: true });
    await expect(composed.run(SCOPE, "session rename", "")).resolves.toMatchObject({ ok: true });
    expect(sessionRuns).toEqual(["session rename"]);
    await expect(composed.run(SCOPE, "compact.select-topic", "1")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_UNKNOWN_CAPABILITY",
    });
  });

  it("reads the session dispatcher lazily and tolerates its absence", () => {
    let current: { handles(path: string): boolean; run: () => Promise<CommandReply> } | undefined;

    const composed = createComposedPanelCommandDispatch(undefined, () => current);

    expect(composed.handles("session rename")).toBe(false);

    current = {
      handles: (path: string): boolean => path === "session rename",
      run: async (): Promise<CommandReply> => answered({ output: "the session ran" }),
    };

    expect(composed.handles("session rename")).toBe(true);
  });
});
