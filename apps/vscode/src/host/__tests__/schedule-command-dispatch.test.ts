/**
 * The panel's schedule commands in the extension host.
 *
 * These cases pin what this dispatcher decides on its own:
 *
 * - the paths it carries: the nine wired words, and never the autostart word the
 *   tree still bars;
 * - the calls it composes: the shared schedule data plane's capability per word,
 *   one scoped listing to resolve a reference, then the word's own capability;
 * - the order of a write: the write first, then the read that says what it
 *   changed, because a write receipt carries no next run;
 * - the reply it answers with: a receipt the input area draws, a refusal that
 *   proves nothing ran and keeps the reader's line, and an unknown run that points
 *   at the history instead of inviting a second run.
 *
 * The payloads are synthetic, shaped like the recorded engine replies; no engine
 * is started and no editor is launched.
 */

import { describe, expect, it } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { PanelCommandScope } from "../../shared/panel-command-messages.js";
import type { AgentCommandSource } from "../agent-command-owner.js";
import {
  SCHEDULE_COMMAND_PATHS,
  createScheduleCommandDispatch,
  readScheduleCommandArguments,
  resolveScheduleTask,
  scheduleShortId,
} from "../schedule-command-dispatch.js";

const HOME = "dh-0123456789abcdef";
const GENERATION = 3;

const SCOPE: PanelCommandScope = {
  agentId: "agent-ada",
  conversationId: "conv-1",
  origin: { homeId: HOME, connectionGeneration: String(GENERATION) },
};

const SCOPE_TEXT = `${SCOPE.agentId}/${SCOPE.conversationId}`;

/** One connected engine. */
const CONNECTED = { home: HOME, generation: GENERATION, phase: "connected" } as const;

/** One task record, in the engine's own spelling. */
function taskRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "abcdef123456",
    agent_id: SCOPE.agentId,
    conversation_id: SCOPE.conversationId,
    name: "daily brief",
    description: "",
    cron: "0 9 * * *",
    timezone: "Asia/Shanghai",
    recurring: true,
    prompt: "Summarize the day",
    status: "active",
    created_at: "2026-12-01T00:00:00.000Z",
    fire_count: 0,
    jitter_offset_ms: 0,
    missed_count: 0,
    failed_count: 0,
    next_run_at: "2026-12-06T01:00:00.000Z",
    ...overrides,
  };
}

/** A successful command answer carrying `data`. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** One recorded call. */
interface Sent {
  readonly home: string;
  readonly call: CommandCall;
}

/**
 * Build a dispatcher over a fake source with the answers in call order.
 *
 * @param answers the replies the child sends, one per call
 * @param connection the connection the source reports
 * @returns the dispatcher and the recorded calls
 */
function dispatchOf(
  answers: readonly CommandReply[],
  connection: {
    readonly home: string;
    readonly generation: number;
    readonly phase: string;
  } = CONNECTED,
): { readonly dispatch: ReturnType<typeof createScheduleCommandDispatch>; readonly sent: Sent[] } {
  const sent: Sent[] = [];

  const source: AgentCommandSource = {
    connection: () => connection,
    invoke: (home, call) => {
      sent.push({ home, call });

      const answer = answers[sent.length - 1];

      return answer === undefined
        ? Promise.reject(new Error("the dispatcher sent an unexpected request"))
        : Promise.resolve(answer);
    },
  };

  return { dispatch: createScheduleCommandDispatch({ source }), sent };
}

/** Read the receipt text out of a completed reply. */
function outputOf(reply: CommandReply): string {
  if (!reply.ok || reply.completion !== "answered") {
    throw new Error("expected an answered reply");
  }

  const data = reply.data as { readonly output?: unknown };

  if (typeof data.output !== "string") throw new Error("the reply carried no output");

  return data.output;
}

describe("createScheduleCommandDispatch", () => {
  it("carries the nine wired paths and nothing the tree bars", () => {
    const { dispatch } = dispatchOf([]);

    for (const path of Object.values(SCHEDULE_COMMAND_PATHS)) {
      expect(dispatch.handles(path), path).toBe(true);
    }

    for (const path of ["schedule autostart", "schedule deleteAll", "schedule config"]) {
      expect(dispatch.handles(path), path).toBe(false);
    }
  });

  it("lists the panel's tasks and checks every row's agent", async () => {
    const { dispatch, sent } = dispatchOf([answered({ tasks: [taskRecord()] })]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.list, "");

    expect(sent[0]?.call.capability).toBe("schedule.list");
    expect(sent[0]?.call.body).toEqual({
      agent_id: SCOPE.agentId,
      conversation_id: SCOPE.conversationId,
    });
    expect(outputOf(reply)).toContain("1 task(s)");
    expect(outputOf(reply)).toContain("abcdef12  daily brief  active");
  });

  it("refuses a listing that names another agent", async () => {
    const { dispatch } = dispatchOf([
      answered({ tasks: [taskRecord({ agent_id: "agent-grace" })] }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.list, "");

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toContain("another agent");
  });

  it("refuses the widened listing instead of answering with one agent's tasks", async () => {
    const { dispatch, sent } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.list, "--all");

    expect(reply.ok).toBe(false);
    expect(sent).toHaveLength(0);
  });

  it("resolves a reference from the scoped listing and shows the task", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      answered({ found: true, task: taskRecord() }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.show, "daily brief");

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      "schedule.list",
      "schedule.get",
    ]);
    expect(outputOf(reply)).toContain(`schedule show abcdef12 for ${SCOPE_TEXT}`);
  });

  it("refuses a reference that matches no task before asking for the task", async () => {
    const { dispatch, sent } = dispatchOf([answered({ tasks: [] })]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.run, "nothing");

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toBe("Task nothing not found");
    expect(sent).toHaveLength(1);
  });

  it("runs one task and prints the engine's acknowledgement", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      answered({ found: true }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.run, "abcdef12");

    expect(sent[1]?.call.capability).toBe("schedule.trigger");
    expect(sent[1]?.call.body).toEqual({ task_id: "abcdef123456" });
    expect(outputOf(reply)).toContain("started");
  });

  it("answers a lost trigger as unknown and points at the run history", async () => {
    const { dispatch } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      { ok: false, code: "TIMEOUT", detail: "the child did not answer" },
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.run, "daily brief");

    expect(outputOf(reply)).toContain("may or may not have started");
    expect(outputOf(reply)).toContain("/schedule logs daily brief");
  });

  it("pauses a task and reports the read-back rather than the receipt", async () => {
    const { dispatch, sent } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      answered({ found: true }),
      answered({ found: true, task: taskRecord({ status: "paused", paused_reason: "manual" }) }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.pause, "daily brief");

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      "schedule.list",
      "schedule.pause",
      "schedule.get",
    ]);
    expect(outputOf(reply)).toContain("paused (manual)");
  });

  it("reports a delete the engine did not need to perform", async () => {
    const { dispatch } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      answered({ found: false }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.delete, "daily brief");

    expect(outputOf(reply)).toContain("nothing was deleted");
  });

  it("keeps the create line when the grammar refused it", async () => {
    const { dispatch, sent } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.add, '--prompt "hi"');

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toContain("the engine client's grammar refused it");
    expect(sent).toHaveLength(0);
  });

  it("creates a task and reads it back before stating its state", async () => {
    const line =
      '--cron "0 9 * * *" --prompt "Summarize the day" --target default --permission standard --catch-up';
    const { dispatch, sent } = dispatchOf([
      answered({ task: taskRecord(), warning: null }),
      answered({ found: true, task: taskRecord() }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.add, line);

    expect(sent.map((entry) => String(entry.call.capability))).toEqual([
      "schedule.add",
      "schedule.get",
    ]);
    expect(outputOf(reply)).toContain("created daily brief (abcdef123456)");
    expect(outputOf(reply)).toContain("task after the create:");
  });

  it("prints a run history page without claiming it is the whole log", async () => {
    const { dispatch } = dispatchOf([
      answered({ tasks: [taskRecord()] }),
      answered({
        page: {
          entries: [
            {
              ts: 1_000,
              jobId: "job-1",
              action: "run",
              status: "ok",
              outcome: null,
              runOutcome: "success",
              runId: "run-1",
              durationMs: 10,
            },
          ],
          total: 3,
          offset: 0,
          limit: 1,
          hasMore: true,
          nextOffset: 1,
        },
      }),
    ]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.logs, "daily brief");

    expect(outputOf(reply)).toContain("1 of 3 run record(s)");
    expect(outputOf(reply)).toContain("older runs exist beyond this page");
    expect(outputOf(reply)).toContain("[run-1]");
  });

  it("answers a bare schedule with the wired words and the usage line", async () => {
    const { dispatch } = dispatchOf([]);

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.hub, "");

    expect(outputOf(reply)).toContain("list, show, add, run, pause, resume, delete, logs");
    expect(outputOf(reply)).toContain("usage: /schedule list|show");
  });

  it("refuses a word when the engine is not connected", async () => {
    const { dispatch } = dispatchOf([], { home: "", generation: 0, phase: "disconnected" });

    const reply = await dispatch.run(SCOPE, SCHEDULE_COMMAND_PATHS.list, "");

    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.detail).toContain("the engine is not connected");
  });

  it("reads the words in the catalogue's windows", () => {
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.list, "--all")).toEqual({
      ok: true,
      plan: { kind: "list", allAgents: true },
    });
    expect(readScheduleCommandArguments(SCHEDULE_COMMAND_PATHS.show, "")).toEqual({
      ok: false,
      reason: "usage: /schedule show <id|name>",
    });
  });

  it("resolves by id, short id and name, and refuses an ambiguous name", () => {
    const rows = [
      { id: "abcdef123456", name: "daily brief" },
      { id: "fedcba000000", name: "nightly" },
      { id: "fedcba111111", name: "nightly" },
    ];

    expect(resolveScheduleTask(rows, "abcdef123456")).toEqual({ ok: true, task: rows[0] });
    expect(resolveScheduleTask(rows, "fedcba00")).toEqual({ ok: true, task: rows[1] });
    expect(scheduleShortId("abcdef123456")).toBe("abcdef12");

    const ambiguous = resolveScheduleTask(rows, "nightly");

    expect(ambiguous.ok).toBe(false);
    if (!ambiguous.ok) expect(ambiguous.reason).toContain("matches 2 tasks");
  });
});
