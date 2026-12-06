/**
 * The VS Code maintenance wiring over a fake child, a fake session channel and a
 * fake native question.
 *
 * The cases walk the chain this module composes: the panel's path, the two
 * readings the run asks its child for, the shared gates, the command port and the
 * receipt. The dispatcher and the shared verbs have their own tests; what is
 * asserted here is that the readings are taken for the run's own pair and
 * connection, that an unanswered or mistyped reading stays unstated, and that the
 * arms a reader sees -- cancel, busy, approval, stale link, unknown -- are the
 * arms the wiring returns.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply, MergerChange } from "@haruyuki/core";

import {
  createMaintenanceCommandWiring,
  maintenanceRecompileQuestion,
  type MaintenanceCommandWiring,
  type MaintenanceCommandWiringDeps,
} from "../maintenance-command-wiring.js";
import type { AgentCommandConnection, AgentCommandFrame } from "../agent-command-wire.js";
import type { WorkspaceRuntime } from "../controller-contract.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE = { agentId: AGENT, conversationId: CONVERSATION } as const;

/** One request the fake channel carried. */
interface Sent {
  readonly home: string;
  readonly selector: string;
  readonly params: Readonly<Record<string, unknown>>;
  readonly reqId: string;
}

/** What one selector's answer is, as a test queues it. */
type Answer = unknown | (() => unknown);

/** The fake child and the frame pipe the wiring reads. */
interface FakeChild {
  readonly sent: Sent[];
  readonly invocations: { readonly home: string; readonly call: CommandCall }[];
  readonly source: MaintenanceCommandWiringDeps["source"];
  readonly sessionRequest: MaintenanceCommandWiringDeps["sessionRequest"];
  readonly onFrame: MaintenanceCommandWiringDeps["onFrame"];
  readonly emitFrame: (frame: unknown, connection?: unknown) => void;
  readonly setConnection: (next: { home: string; generation: number; phase: string }) => void;
}

/**
 * Build the fake child.
 *
 * `answers` maps a selector to the value its select answers. A function is called
 * so one case can move the value between two reads; a missing selector is never
 * answered at all, which is the timeout arm.
 *
 * @param options the per-selector answers, the command reply and the connection
 * @returns the fake child
 */
function childOf(
  options: {
    readonly answers?: Readonly<Record<string, Answer>>;
    readonly answer?: CommandReply | (() => Promise<CommandReply>);
    readonly answerConnection?: () => { home: string; generation: number; phase: string };
  } = {},
): FakeChild {
  const sent: Sent[] = [];
  const invocations: { home: string; call: CommandCall }[] = [];
  const listeners = new Set<
    (frame: AgentCommandFrame, connection: AgentCommandConnection) => void
  >();
  let current = { home: HOME, generation: GENERATION, phase: "ready" };

  const answers = options.answers ?? {
    "view.supportedCommands": ["doctor", "reflect"],
    "view.conversationRow": { streaming: false, approvals: 0 },
  };

  const source: MaintenanceCommandWiringDeps["source"] = {
    connection: () => current,
    async invoke(home, call) {
      invocations.push({ home, call });

      const reply = options.answer ?? {
        ok: true,
        completion: "answered",
        data: { output: "diagnosis" },
      };

      return typeof reply === "function" ? reply() : reply;
    },
  };

  function emitFrame(frame: unknown, connection: unknown = current): void {
    for (const listener of listeners) {
      listener(frame as AgentCommandFrame, connection as AgentCommandConnection);
    }
  }

  const sessionRequest: MaintenanceCommandWiringDeps["sessionRequest"] = (home, payload) => {
    const frame = JSON.parse(payload) as {
      reqId?: string;
      body?: { selector?: string; params?: Readonly<Record<string, unknown>> };
    };
    const selector = frame.body?.selector;
    const reqId = frame.reqId;

    if (typeof selector !== "string" || reqId === undefined) return false;

    sent.push({ home, selector, params: frame.body?.params ?? {}, reqId });

    const queued = answers[selector];

    if (queued === undefined) return true;

    const value = typeof queued === "function" ? (queued as () => unknown)() : queued;

    // Answered on the same tick, before the caller can await: the pending slot is
    // registered before the send, which is what makes a synchronous answer safe.
    emitFrame(
      {
        channel: "control",
        payload: JSON.stringify({
          v: 1,
          ch: "control",
          seq: 0,
          t: "session.result",
          reqId,
          body: { ok: true, selector, value },
        }),
      },
      options.answerConnection?.() ?? current,
    );

    return true;
  };

  return {
    sent,
    invocations,
    source,
    sessionRequest,
    onFrame: (listener) => {
      listeners.add(listener);

      return () => {
        listeners.delete(listener);
      };
    },
    emitFrame,
    setConnection: (next) => {
      current = next;
    },
  };
}

/** A wiring built over the fake child. */
interface Wired {
  readonly wiring: MaintenanceCommandWiring;
  readonly child: FakeChild;
}

/**
 * @param child the fake child @param overrides deps for one case
 * @returns the wiring and its child
 */
function wiringOf(
  child: FakeChild = childOf(),
  overrides: Partial<MaintenanceCommandWiringDeps> = {},
): Wired {
  return {
    child,
    wiring: createMaintenanceCommandWiring({
      source: child.source,
      sessionRequest: child.sessionRequest,
      onFrame: child.onFrame,
      ...overrides,
    }),
  };
}

/** One run for the scope every case uses. */
function run(wiring: MaintenanceCommandWiring, path: string, args = ""): Promise<CommandReply> {
  return wiring.run(SCOPE, path, args);
}

describe("maintenanceRecompileQuestion", () => {
  it("names the conversation and the cost, with cancel as the second answer", () => {
    const question = maintenanceRecompileQuestion({
      kind: "recompile",
      agentId: AGENT,
      conversationId: CONVERSATION,
      home: HOME,
      generation: GENERATION,
    });

    expect(question.message).toContain(AGENT);
    expect(question.detail).toContain(CONVERSATION);
    expect(question.detail).toContain("cost another model call");
    expect(question.accept).toBe("Recompile");
    expect(question.cancel).toBe("Cancel");
  });
});

describe("createMaintenanceCommandWiring", () => {
  it("accepts the workspace runtime as its command source", () => {
    // The composition root passes its own runtime, not an adapter: the wiring's
    // source is the two members that runtime already has.
    const source: MaintenanceCommandWiringDeps["source"] = {} as WorkspaceRuntime;

    expect(source).toBeDefined();
  });

  it("handles the four canonical paths only", () => {
    const { wiring } = wiringOf();

    expect(wiring.handles("doctor")).toBe(true);
    expect(wiring.handles("reflect")).toBe(true);
    expect(wiring.handles("recompile")).toBe(true);
    expect(wiring.handles("maintenance workflows")).toBe(true);
    expect(wiring.handles("help")).toBe(false);

    wiring.dispose();
  });

  it("prints the workflow receipt from the one shared read, over the live home", async () => {
    const { wiring, child } = wiringOf(
      childOf({
        answer: {
          ok: true,
          completion: "answered",
          data: {
            success: true,
            retention_ms: 300_000,
            runs: [
              {
                task_id: "workflow_1",
                name: "Review the diff",
                description: "read the changed files and report",
                status: "completed",
                started_at_ms: 1_700_000_000_000,
                finished_at_ms: 1_700_000_300_000,
                duration_ms: 300_000,
                agents_total: 1,
                agents_done: 1,
                agents_failed: 0,
                agents_running: 0,
                total_tokens: 7,
                execution_dir: "/tmp/executions/1",
                output_file: "/tmp/executions/1/output.md",
                error: null,
                phases: [
                  {
                    title: "Analyse",
                    agents: [{ call_index: 0, label: "reader", status: "done" }],
                  },
                ],
                logs: [],
              },
            ],
          },
        },
      }),
    );

    const reply = await run(wiring, "maintenance workflows", "");

    expect(reply.ok).toBe(true);

    if (reply.ok && reply.completion === "answered") {
      const output = (reply.data as { readonly output: string }).output;

      expect(output).toBe(
        [
          "1 workflow run for agent-ada/conv-1",
          "- [completed] Review the diff: started 2023-11-14T22:13:20.000Z, finished 2023-11-14T22:18:20.000Z, 7 tokens",
          "  phases: Analyse (1/1)",
          "finished runs are kept for 5 minutes after they finish",
        ].join("\n"),
      );
    }

    // The view takes no readings from the child's selectors: it is not a slash
    // command, so nothing was asked of the supported-command or guard stores.
    expect(child.sent).toHaveLength(0);
    expect(child.invocations).toHaveLength(1);
    expect(child.invocations[0]?.home).toBe(HOME);

    wiring.dispose();
  });

  it("answers an unknown path without reading or sending anything", async () => {
    const { wiring, child } = wiringOf();
    const reply = await run(wiring, "help");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_UNKNOWN_CAPABILITY" });
    expect(child.sent).toHaveLength(0);
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("runs doctor after reading the advertisement and the guard for the run's pair", async () => {
    const { wiring, child } = wiringOf();
    const reply = await run(wiring, "doctor", "why is the agent slow");

    expect(reply).toMatchObject({
      ok: true,
      completion: "answered",
      data: { commandId: "doctor", output: "diagnosis", settlement: "command-receipt" },
    });

    expect(child.sent.map((request) => request.selector)).toEqual([
      "view.supportedCommands",
      "view.conversationRow",
    ]);
    expect(child.sent[0]?.params).toEqual({ agentId: AGENT });
    expect(child.sent[1]?.params).toEqual({ conversationId: CONVERSATION, agentId: AGENT });
    expect(child.invocations).toHaveLength(1);
    expect(child.invocations[0]?.home).toBe(HOME);
    expect(child.invocations[0]?.call.body).toMatchObject({
      command_id: "doctor",
      args: "why is the agent slow",
    });

    wiring.dispose();
  });

  it("runs reflect and carries its output verbatim", async () => {
    const child = childOf({
      answer: { ok: true, completion: "answered", data: { output: "reflection text" } },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "reflect");

    expect(reply).toMatchObject({
      ok: true,
      completion: "answered",
      data: { commandId: "reflect", output: "reflection text" },
    });

    wiring.dispose();
  });

  it("refuses a command the runtime does not advertise", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["reload"],
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("treats an unanswered advertisement as unstated, not empty", async () => {
    const child = childOf({
      answers: {
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
    });
    const { wiring } = wiringOf(child, { readTimeoutMs: 5 });
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a mistyped advertisement instead of picking strings out of it", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["doctor", 7],
        "view.conversationRow": { streaming: false, approvals: 0 },
      },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a busy conversation without sending", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["doctor"],
        "view.conversationRow": { streaming: true, approvals: 0 },
      },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a conversation with a waiting approval without sending", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["doctor"],
        "view.conversationRow": { streaming: false, approvals: 2 },
      },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses when the conversation row cannot be read", async () => {
    const child = childOf({
      answers: {
        "view.supportedCommands": ["doctor"],
        "view.conversationRow": null,
      },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("drops an answer that arrived on another connection", async () => {
    const child = childOf({
      answerConnection: () => ({ home: HOME, generation: GENERATION - 1, phase: "ready" }),
    });

    // Every frame is stamped with a previous link, so nothing answers this run's
    // asks; the wiring must refuse rather than read another link's value.
    const { wiring } = wiringOf(child, { readTimeoutMs: 5 });
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("recompiles after the native question accepts", async () => {
    const child = childOf({
      answer: { ok: true, completion: "answered", data: { result: "recompiled" } },
    });
    const asked: unknown[] = [];
    const { wiring } = wiringOf(child, {
      confirm: async (request) => {
        asked.push(request);

        return true;
      },
    });

    const reply = await run(wiring, "recompile");

    expect(reply).toMatchObject({
      ok: true,
      completion: "answered",
      data: { commandId: "recompile", conversationId: CONVERSATION, result: "recompiled" },
    });
    expect(asked).toEqual([
      {
        kind: "recompile",
        agentId: AGENT,
        conversationId: CONVERSATION,
        home: HOME,
        generation: GENERATION,
      },
    ]);
    expect(child.invocations).toHaveLength(1);

    wiring.dispose();
  });

  it("sends nothing when the reader cancels the recompile", async () => {
    const child = childOf();
    const { wiring } = wiringOf(child, { confirm: async () => false });
    const reply = await run(wiring, "recompile");

    expect(reply).toMatchObject({ ok: false, code: "REJECTED" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("refuses a recompile in a build with no native question", async () => {
    const child = childOf();
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "recompile");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  it("carries an unknown outcome as a re-read timeout, without retrying", async () => {
    const child = childOf({
      answer: { ok: false, code: "TIMEOUT", detail: "no answer arrived" },
    });
    const { wiring } = wiringOf(child);
    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(child.invocations).toHaveLength(1);

    wiring.dispose();
  });

  it("reports a link that moved while the command ran as a re-read timeout", async () => {
    let generation = GENERATION;
    const child = childOf({
      answer: async () => {
        generation += 1;

        return { ok: true, completion: "answered", data: { output: "" } };
      },
    });

    const { wiring } = wiringOf(child, {
      // The connection moves between the reading and the answer; the child's
      // answer belongs to the previous link.
      source: {
        connection: () => ({ home: HOME, generation, phase: "ready" }),
        invoke: child.source.invoke,
      },
    });

    const reply = await run(wiring, "doctor");

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(child.invocations).toHaveLength(1);

    wiring.dispose();
  });

  it("exposes the readings a run just took, and only for that pair", async () => {
    const { wiring, child } = wiringOf();

    await run(wiring, "doctor");

    expect(wiring.readings.commandsOf(AGENT)).toEqual(["doctor", "reflect"]);
    expect(wiring.readings.commandsOf("agent-other")).toBeNull();
    expect(wiring.readings.conversation(AGENT, CONVERSATION)).toEqual({
      streaming: false,
      pendingApprovals: 0,
    });
    expect(wiring.readings.conversation(AGENT, "conv-other")).toBeNull();

    // A new connection makes the old snapshot unprovable: the next run re-reads.
    child.setConnection({ home: HOME, generation: GENERATION + 1, phase: "ready" });

    expect(wiring.readings.commandsOf(AGENT)).toBeNull();

    wiring.dispose();
  });

  it("stops answering and releases its frame pipe once disposed", async () => {
    const { wiring, child } = wiringOf();

    wiring.dispose();

    await expect(run(wiring, "doctor")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
    expect(child.sent).toHaveLength(0);

    // A frame delivered after teardown must not throw or settle anything.
    expect(() => {
      child.emitFrame({ channel: "control", payload: "not json" });
    }).not.toThrow();
  });
});

describe("the record paths on the wiring", () => {
  /** One device status frame for the wiring's own pair. */
  function deviceChange(rows: readonly unknown[]): MergerChange {
    return {
      authorAgentId: AGENT,
      runtimeAgentId: AGENT,
      subagentId: null,
      conversationId: CONVERSATION,
      at: 1,
      kind: "state.device",
      value: {
        runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
        device_status: { background_processes: rows },
        event_seq: 3,
      },
    } as MergerChange;
  }

  /** A change stream a case pushes frames through. */
  function streamOf() {
    const listeners = new Set<(change: MergerChange) => void>();

    return {
      changes: {
        subscribe(callback: (change: MergerChange) => void): () => void {
          listeners.add(callback);

          return () => {
            listeners.delete(callback);
          };
        },
      },
      push(change: MergerChange): void {
        for (const listener of [...listeners]) listener(change);
      },
    };
  }

  it("opens the hidden records through the host's own entry", async () => {
    const { wiring, child } = wiringOf(childOf(), { openRecords: () => true });

    const reply = await run(wiring, "maintenance sessions");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });

    // The record paths consult no engine reading: the page entry is the host's.
    expect(child.sent).toHaveLength(0);
    expect(child.invocations).toHaveLength(0);

    wiring.dispose();
  });

  /** Timers a case fires by hand, so a replay deadline is never the wall clock. */
  function timersOf() {
    const pending = new Map<number, () => void>();
    let next = 1;

    return {
      timers: {
        setTimeout(callback: () => void, _ms: number): unknown {
          const id = next++;

          pending.set(id, callback);

          return id;
        },
        clearTimeout(handle: unknown): void {
          pending.delete(handle as number);
        },
      },
      fire(): void {
        const callbacks = [...pending.values()];

        pending.clear();

        for (const callback of callbacks) callback();
      },
    };
  }

  it("answers unknown rather than an empty list when no device frame arrives", async () => {
    const timers = timersOf();
    const { wiring, child } = wiringOf(childOf(), { recordsTimers: timers.timers });
    const pending = run(wiring, "maintenance bg");

    await new Promise((resolve) => setTimeout(resolve, 0));
    timers.fire();

    const reply = await pending;

    expect(reply).toMatchObject({ ok: false, code: "TIMEOUT" });
    expect(child.invocations.map((entry) => entry.call.capability)).toEqual(["conversation.sync"]);

    wiring.dispose();
  });

  it("restores the child's device frame and projects the rows", async () => {
    const child = childOf();
    const wiring = createMaintenanceCommandWiring({
      source: {
        connection: () => ({ home: HOME, generation: GENERATION, phase: "ready" }),
        async invoke(_home, call) {
          // The child folds the device update and forwards its process view as a
          // control frame; the host adapter restores the change the projection
          // reads. The replay arrives ahead of the reply, as the child emits it.
          if (call.capability === "conversation.sync") {
            child.emitFrame({
              channel: "control",
              payload: JSON.stringify({
                v: 1,
                ch: "control",
                seq: 0,
                t: "device.processes",
                body: {
                  runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
                  event_seq: 5,
                  device_status: {
                    background_processes: [
                      {
                        process_id: "monitor-1",
                        kind: "monitor",
                        description: "watch the build",
                        source: "command",
                        started_at_ms: 1_700_000_000_000,
                        status: "running",
                        persistent: true,
                      },
                    ],
                  },
                },
              }),
            });
          }

          return { ok: true, completion: "accepted" };
        },
      },
      sessionRequest: child.sessionRequest,
      onFrame: child.onFrame,
    });

    const reply = await run(wiring, "maintenance bg");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    if (reply.ok) {
      const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

      expect(data?.output).toContain("- monitor-1 [monitor] running, since");
      expect(data?.output).toContain("watch the build (source command, persistent)");
    }

    wiring.dispose();
  });

  it("reads the bound conversation's processes through the shared projection", async () => {
    const stream = streamOf();
    const child = childOf();
    const wiring = createMaintenanceCommandWiring({
      source: {
        connection: () => ({ home: HOME, generation: GENERATION, phase: "ready" }),
        async invoke(_home, call) {
          // The forced replay arrives ahead of the reply, on the same stream the
          // desktop's main process folds.
          if (call.capability === "conversation.sync") {
            stream.push(
              deviceChange([
                {
                  process_id: "monitor-1",
                  kind: "monitor",
                  description: "watch the build",
                  source: "command",
                  started_at_ms: 1_700_000_000_000,
                  status: "running",
                  persistent: true,
                },
              ]),
            );
          }

          return { ok: true, completion: "accepted" };
        },
      },
      sessionRequest: child.sessionRequest,
      onFrame: child.onFrame,
      changes: stream.changes,
    });

    const reply = await run(wiring, "maintenance bg");

    expect(reply).toMatchObject({ ok: true, completion: "answered" });
    if (reply.ok) {
      const data = (reply as { readonly data?: { readonly output?: unknown } }).data;

      expect(data?.output).toContain("- monitor-1 [monitor] running");
    }

    wiring.dispose();
  });
});
