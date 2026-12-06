/**
 * The maintenance command dispatcher over a fake child and fake readings.
 *
 * These cases are about the four things this dispatcher can get wrong, each of
 * which a page cannot repair afterwards:
 *
 * - the target it stamps: a page names a pair, never a home, so the home and the
 *   generation must come from the live connection at the moment of the run;
 * - the declaration it honours: a command the runtime did not advertise, or an
 *   advertisement that could not be read, is refused before anything is sent;
 * - the native acts it may not invent: a recompile without the host's
 *   confirmation does not run, and a cancel sends nothing;
 * - the failure it publishes: every shared failure code becomes one of the
 *   panel's closed reply branches, and a thrown collaborator still answers.
 *
 * The shared verbs are covered by their own tests; what is under test here is
 * the wiring between them and this host.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  MAINTENANCE_COMMAND_ACTION_PATHS,
  createMaintenanceCommandDispatch,
  maintenanceCommandOfPath,
  type MaintenanceCommandDispatch,
  type MaintenanceCommandDispatchDeps,
  type MaintenanceNativeConfirm,
} from "../maintenance-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 4;
const AGENT = "agent-ada";
const CONVERSATION = "conv-1";

const SCOPE = { agentId: AGENT, conversationId: CONVERSATION } as const;

/** One command the fake child recorded. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/** The fake child: it answers with whatever the test queued. */
interface Child {
  readonly sent: Sent[];
  readonly source: {
    connection(): { home: string; generation: number; phase: string };
    invoke(home: string, call: CommandCall): Promise<CommandReply>;
  };
}

/**
 * Build a fake child.
 *
 * @param answer the reply every call gets, or a function of the call
 * @returns the recorder and the source the dispatcher reads
 */
function childOf(
  answer: CommandReply | ((call: CommandCall) => Promise<CommandReply>) = {
    ok: true,
    completion: "answered",
    data: { output: "" },
  },
): Child {
  const sent: Sent[] = [];
  let current = { home: HOME, generation: GENERATION, phase: "ready" };

  return {
    sent,
    source: {
      connection: () => current,
      async invoke(home, call) {
        sent.push({ home, call });

        return typeof answer === "function" ? answer(call) : answer;
      },
    },
  };
}

/** A dispatcher built over the fakes, with the readings every test starts from. */
function dispatcherOf(options: {
  readonly child: Child;
  readonly declared?: readonly string[] | null;
  readonly conversation?: MaintenanceCommandDispatchDeps["conversation"];
  readonly confirm?: MaintenanceNativeConfirm;
  readonly refresh?: () => void;
  readonly log?: MaintenanceCommandDispatchDeps["log"];
  readonly workflows?: MaintenanceCommandDispatchDeps["workflows"];
}): MaintenanceCommandDispatch {
  return createMaintenanceCommandDispatch({
    source: options.child.source,
    commandsOf: () => (options.declared === undefined ? ["doctor", "reflect"] : options.declared),
    conversation: options.conversation ?? (() => ({ streaming: false, pendingApprovals: 0 })),
    ...(options.confirm === undefined ? {} : { confirm: options.confirm }),
    ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
    ...(options.log === undefined ? {} : { log: options.log }),
    ...(options.workflows === undefined ? {} : { workflows: options.workflows }),
  });
}

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param code the engine client's code @returns one refused reply */
function refused(code: "REJECTED" | "TIMEOUT" = "REJECTED"): CommandReply {
  return { ok: false, code, detail: "the engine said no", engineText: "engine words" };
}

describe("maintenanceCommandOfPath", () => {
  it("carries the canonical maintenance paths only", () => {
    expect(maintenanceCommandOfPath("doctor")).toBe("doctor");
    expect(maintenanceCommandOfPath("reflect")).toBe("reflect");
    expect(maintenanceCommandOfPath("memory init")).toBe("init");
    expect(maintenanceCommandOfPath("recompile")).toBe("recompile");
    expect(maintenanceCommandOfPath("maintenance bg")).toBe("bg");
    expect(maintenanceCommandOfPath("maintenance sessions")).toBe("sessions");
    expect(maintenanceCommandOfPath("maintenance workflows")).toBe("workflows");
    expect(maintenanceCommandOfPath("help")).toBeNull();
    expect(maintenanceCommandOfPath("reflect ")).toBeNull();
    expect(maintenanceCommandOfPath("init")).toBeNull();
  });

  it("publishes the same paths a panel whitelist has to carry", () => {
    expect(MAINTENANCE_COMMAND_ACTION_PATHS).toEqual([
      "doctor",
      "reflect",
      "memory init",
      "recompile",
      "maintenance bg",
      "maintenance sessions",
      "maintenance workflows",
    ]);
  });
});

describe("createMaintenanceCommandDispatch", () => {
  it("handles only the paths it carries", () => {
    const dispatch = dispatcherOf({ child: childOf() });

    expect(dispatch.handles("doctor")).toBe(true);
    expect(dispatch.handles("reflect")).toBe(true);
    expect(dispatch.handles("recompile")).toBe(true);
    expect(dispatch.handles("maintenance workflows")).toBe(true);
    expect(dispatch.handles("help")).toBe(false);
  });

  it("runs the workflow view for the pair the panel verified, reading no slash command", async () => {
    const child = childOf();
    const scopes: { readonly agentId: string; readonly conversationId: string }[] = [];
    const dispatch = dispatcherOf({
      child,
      workflows: {
        read: {
          read: async (scope) => {
            scopes.push(scope);

            return {
              ok: true,
              value: {
                retentionMs: 300_000,
                runs: [
                  {
                    taskId: "workflow_1",
                    name: "Review the diff",
                    description: "read the changed files",
                    status: "completed",
                    startedAtMs: 1_700_000_000_000,
                    finishedAtMs: 1_700_000_300_000,
                    durationMs: 300_000,
                    agentsTotal: 1,
                    agentsDone: 1,
                    agentsFailed: 0,
                    agentsRunning: 0,
                    totalTokens: 7,
                    error: null,
                    phases: [
                      { title: "Analyse", agents: [{ label: scope.agentId, status: "done" }] },
                    ],
                  },
                ],
              },
            };
          },
        },
        currentGeneration: () => GENERATION,
      },
    });

    const reply = await dispatch.run(SCOPE, "maintenance workflows", "");

    expect(reply.ok).toBe(true);
    // The read is scoped by the pair the panel channel verified, never by a pair
    // a page can name.
    expect(scopes).toEqual([SCOPE]);

    if (reply.ok && reply.completion === "answered") {
      const output = (reply.data as { readonly output: string }).output;

      expect(output).toContain("1 workflow run for agent-ada/conv-1");
      expect(output).toContain("[completed] Review the diff");
      expect(output).toContain("  phases: Analyse (1/1)");
    }

    // The view is a read of the workflow family, not a slash command: nothing was
    // sent to the child's command route.
    expect(child.sent).toHaveLength(0);
  });

  it("refuses the workflow view when this shell has no workflow read", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "maintenance workflows", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("COMMAND_CAPABILITY_UNAVAILABLE");
      expect(reply.detail).toContain("no workflow read");
    }
  });

  it("answers an unknown path without touching the child", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "help", "");

    expect(reply.ok).toBe(false);
    expect(child.sent).toHaveLength(0);
  });

  it("stamps the live home and generation on the call and sends doctor", async () => {
    const child = childOf(answered({ output: "" }));
    const refreshed: number[] = [];
    const dispatch = dispatcherOf({ child, refresh: () => refreshed.push(1) });

    const reply = await dispatch.run(SCOPE, "doctor", "why is my agent slow");

    expect(reply).toEqual(
      answered({ commandId: "doctor", output: "", settlement: "command-receipt" }),
    );
    expect(child.sent).toHaveLength(1);

    const [sent] = child.sent;

    expect(sent?.home).toBe(HOME);
    expect(sent?.call.capability).toBe("slash.exec");
    expect(sent?.call.body).toEqual({
      command_id: "doctor",
      args: "why is my agent slow",
    });
    expect(sent?.call.runtime).toEqual({
      agent_id: AGENT,
      conversation_id: CONVERSATION,
    });

    // A completed receipt is the only thing that tells the surface to re-read.
    expect(refreshed).toHaveLength(1);
  });

  it("keeps an empty doctor output empty: its answer is the injected turn", async () => {
    const child = childOf(answered({ output: "" }));
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply).toEqual(
      answered({ commandId: "doctor", output: "", settlement: "command-receipt" }),
    );

    // No args key on an argument-less run: the engine reads a missing list as
    // absent, not as an empty string.
    expect(child.sent[0]?.call.body).toEqual({ command_id: "doctor" });
  });

  it("carries reflect's answer verbatim without parsing it", async () => {
    const engineWords = "reflection refused: memory filesystem disabled";
    const child = childOf(answered({ output: engineWords }));
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "reflect", "--instruction focus");

    expect(reply).toEqual(
      answered({ commandId: "reflect", output: engineWords, settlement: "command-receipt" }),
    );
    expect(child.sent[0]?.call.body).toEqual({
      command_id: "reflect",
      args: "--instruction focus",
    });
  });

  it("carries the memory init word under the engine's own command id", async () => {
    const child = childOf(answered({ output: "Memory initialization completed" }));
    const dispatch = dispatcherOf({ child, declared: ["doctor", "reflect", "init"] });

    const reply = await dispatch.run(SCOPE, "memory init", "");

    // The tree's word is `/memory init`; the child is asked for `init`. The
    // receipt is the engine's own sentence, passed through untouched.
    expect(reply).toEqual(
      answered({
        commandId: "init",
        output: "Memory initialization completed",
        settlement: "command-receipt",
      }),
    );
    expect(child.sent).toHaveLength(1);
    expect(child.sent[0]?.call.body).toEqual({ command_id: "init" });
  });

  it("quotes the engine's refusal for an init it declined", async () => {
    const child = childOf({
      ok: false,
      code: "REJECTED",
      detail: "the engine said no",
      engineText: "memory initialization needs the memory filesystem",
    });
    const dispatch = dispatcherOf({ child, declared: ["init"] });

    const reply = await dispatch.run(SCOPE, "memory init", "");

    // Nothing is invented: the page gets the shared refusal plus the engine's own
    // words, and no progress sentence composed while the turn ran.
    expect(reply).toMatchObject({
      ok: false,
      code: "REJECTED",
      engineText: "memory initialization needs the memory filesystem",
    });
  });

  it("refuses a memory init the runtime does not advertise, before any send", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child, declared: ["doctor", "reflect"] });

    const reply = await dispatch.run(SCOPE, "memory init", "");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect(child.sent).toHaveLength(0);
  });

  it("refuses a command the runtime does not advertise, before any send", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child, declared: ["reload"] });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("COMMAND_CAPABILITY_UNAVAILABLE");
      expect(reply.detail).toContain("not advertising");
    }

    expect(child.sent).toHaveLength(0);
  });

  it("refuses an advertisement that could not be read", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child, declared: null });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("COMMAND_CAPABILITY_UNAVAILABLE");
      expect(reply.detail).toContain("could not be read");
    }

    expect(child.sent).toHaveLength(0);
  });

  it("refuses a busy conversation before any send", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({
      child,
      conversation: () => ({ streaming: true, pendingApprovals: 0 }),
    });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("REJECTED");

    expect(child.sent).toHaveLength(0);
  });

  it("refuses a conversation with a waiting approval before any send", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({
      child,
      conversation: () => ({ streaming: false, pendingApprovals: 2 }),
    });

    const reply = await dispatch.run(SCOPE, "reflect", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("REJECTED");

    expect(child.sent).toHaveLength(0);
  });

  it("refuses when the conversation facts cannot be read", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child, conversation: () => null });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.detail).toContain("could not be read");

    expect(child.sent).toHaveLength(0);
  });

  it("refuses a recompile when this host has no confirmation surface", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "recompile", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("COMMAND_CAPABILITY_UNAVAILABLE");
      expect(reply.detail).toContain("native confirmation");
    }

    expect(child.sent).toHaveLength(0);
  });

  it("refuses a recompile the reader cancelled, without sending", async () => {
    const child = childOf();
    const asked: unknown[] = [];
    const dispatch = dispatcherOf({
      child,
      confirm: async (request) => {
        asked.push(request);

        return false;
      },
    });

    const reply = await dispatch.run(SCOPE, "recompile", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("REJECTED");

    expect(asked).toEqual([
      {
        kind: "recompile",
        agentId: AGENT,
        conversationId: CONVERSATION,
        home: HOME,
        generation: GENERATION,
      },
    ]);
    expect(child.sent).toHaveLength(0);
  });

  it("answers a thrown confirmation without sending", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({
      child,
      confirm: async () => {
        throw new Error("the dialog could not open");
      },
    });

    const reply = await dispatch.run(SCOPE, "recompile", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("REJECTED");
      expect(reply.detail).toContain("dialog could not open");
    }

    expect(child.sent).toHaveLength(0);
  });

  it("sends the recompile only after the native confirmation accepted it", async () => {
    const child = childOf(answered({ result: "compiled" }));
    const event: string[] = [];
    const dispatch = dispatcherOf({
      child,
      confirm: async () => {
        event.push("confirm");

        return true;
      },
      refresh: () => event.push("refresh"),
    });

    const reply = await dispatch.run(SCOPE, "recompile", "");

    expect(event).toEqual(["confirm", "refresh"]);
    expect(reply).toEqual(
      answered({
        commandId: "recompile",
        conversationId: CONVERSATION,
        result: "compiled",
        settlement: "command-receipt",
      }),
    );

    expect(child.sent[0]?.call.capability).toBe("conversation.recompile");
    expect(child.sent[0]?.call.body).toEqual({ conversation_id: CONVERSATION });
    expect(child.sent[0]?.call.runtime).toBeUndefined();
  });

  it("carries an absent recompile result as null", async () => {
    const child = childOf(answered({ result: null }));
    const dispatch = dispatcherOf({ child, confirm: async () => true });

    const reply = await dispatch.run(SCOPE, "recompile", "");

    expect(reply).toEqual(
      answered({
        commandId: "recompile",
        conversationId: CONVERSATION,
        result: null,
        settlement: "command-receipt",
      }),
    );
  });

  it("refuses recompile arguments instead of sending them as prose", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child, confirm: async () => true });

    const reply = await dispatch.run(SCOPE, "recompile", "now");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("COMMAND_BAD_PAYLOAD");

    expect(child.sent).toHaveLength(0);
  });

  it("maps an engine refusal with the engine's own words", async () => {
    const child = childOf(refused());
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply).toEqual({
      ok: false,
      code: "REJECTED",
      detail: "the engine said no",
      engineText: "engine words",
    });
  });

  it("carries an unknown outcome as a re-read, never as a refusal", async () => {
    const child = childOf({ ok: false, code: "TIMEOUT", detail: "no answer" });
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "reflect", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) {
      expect(reply.code).toBe("TIMEOUT");
      expect(reply.detail).toBe("no answer");
    }
  });

  it("answers a child that throws without throwing itself", async () => {
    const child = childOf(async () => {
      throw new Error("the socket is gone");
    });
    const dispatch = dispatcherOf({ child });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("SEND_FAILED");
  });

  it("refuses when the target arrived without a pair", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child });

    const noAgent = await dispatch.run({ agentId: "", conversationId: CONVERSATION }, "doctor", "");
    const noConversation = await dispatch.run(
      { agentId: AGENT, conversationId: "" },
      "reflect",
      "",
    );

    expect(noAgent.ok).toBe(false);
    expect(noConversation.ok).toBe(false);
    expect(child.sent).toHaveLength(0);
  });

  it("refuses unreadable or oversized arguments before the child is reached", async () => {
    const child = childOf();
    const dispatch = dispatcherOf({ child });

    const notText = await dispatch.run(SCOPE, "doctor", {} as unknown as string);
    const tooLong = await dispatch.run(SCOPE, "doctor", "x".repeat(5000));

    expect(notText.ok).toBe(false);
    expect(tooLong.ok).toBe(false);
    expect(child.sent).toHaveLength(0);
  });

  it("refuses when the connection cannot be named", async () => {
    const child = childOf();
    const dispatch = createMaintenanceCommandDispatch({
      source: {
        connection: () => {
          throw new Error("no home");
        },
        invoke: child.source.invoke,
      },
      commandsOf: () => ["doctor", "reflect"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
    });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.code).toBe("NOT_CONNECTED");
  });

  it("refuses a target stamped under a connection that moved", async () => {
    let reads = 0;
    const child = childOf();
    const dispatch = createMaintenanceCommandDispatch({
      source: {
        connection: () => {
          reads += 1;

          return reads === 1
            ? { home: HOME, generation: GENERATION, phase: "ready" }
            : { home: "dh-other", generation: GENERATION + 1, phase: "ready" };
        },
        invoke: child.source.invoke,
      },
      commandsOf: () => ["doctor", "reflect"],
      conversation: () => ({ streaming: false, pendingApprovals: 0 }),
    });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(false);

    if (!reply.ok) expect(reply.detail).toContain("no longer live");

    expect(child.sent).toHaveLength(0);
  });

  it("does not let a throwing refresh turn a completed receipt into a failure", async () => {
    const child = childOf(answered({ output: "" }));
    const dispatch = dispatcherOf({
      child,
      refresh: () => {
        throw new Error("the panel is disposed");
      },
    });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(true);
  });

  it("does not let a throwing log sink fail a command", async () => {
    const child = childOf(answered({ output: "" }));
    const dispatch = dispatcherOf({
      child,
      log: () => {
        throw new Error("log is closed");
      },
    });

    const reply = await dispatch.run(SCOPE, "doctor", "");

    expect(reply.ok).toBe(true);
  });

  it("keeps one command in flight per conversation", async () => {
    const gate: { release: (() => void) | null } = { release: null };
    const child = childOf(
      async () =>
        new Promise<CommandReply>((resolve) => {
          gate.release = () => resolve(answered({ output: "" }));
        }),
    );
    const dispatch = dispatcherOf({ child });

    const first = dispatch.run(SCOPE, "doctor", "");
    const second = await dispatch.run(SCOPE, "reflect", "");

    expect(second.ok).toBe(false);

    if (!second.ok) expect(second.detail).toContain("already in flight");

    gate.release?.();
    await first;

    expect(child.sent).toHaveLength(1);
  });
});
