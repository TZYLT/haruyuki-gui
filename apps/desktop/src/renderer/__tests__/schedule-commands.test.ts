/**
 * A desktop pane's schedule command section.
 *
 * The cases pin what this adapter decides on its own:
 *
 * - the paths it advertises: the listing, one task, the create line, the four
 *   writes, the run history and the hub, and never the autostart word the tree
 *   still bars;
 * - the calls it composes: the page's own operation vocabulary, one listing to
 *   resolve a reference, then the word's operation;
 * - the order of a write: the write first, then the read that says what it
 *   changed, because a write receipt carries no next run;
 * - the reply it answers with: a receipt the input area draws, a refusal that
 *   proves nothing ran and keeps the reader's line, and an unknown run that points
 *   at the history instead of inviting a second run.
 *
 * The payloads are synthetic and shaped like the route's forwarded readings; no
 * engine is started and no window is created.
 */

import { describe, expect, it, vi } from "vitest";

import type { ReloadCommandResult } from "@haruyuki/ui";

import {
  DESKTOP_SCHEDULE_COMMAND_CATALOG,
  buildScheduleCommandSection,
  scheduleListReceipt,
} from "../schedule-commands.js";
import { SCHEDULE_COMMAND_PATHS } from "../schedule-command-words.js";

const BINDING = { agentId: "agent-ada", conversationId: "conv-1" } as const;
const SCOPE = `${BINDING.agentId}/${BINDING.conversationId}`;

/** One task record, as the route forwards a listing row. */
const TASK = {
  id: "abcdef123456",
  name: "daily brief",
  cron: "0 9 * * *",
  timezone: "Asia/Shanghai",
  type: "prompt",
  target: { kind: "new", hidden: false },
  permission: "standard",
  status: "active",
  pausedReason: null,
  next_run_at: "2026-12-06T01:00:00.000Z",
} as const;

/** The same task after a pause was answered and read back. */
const PAUSED = { ...TASK, status: "paused", pausedReason: "manual", next_run_at: null } as const;

/** The paused task as a `get` reading carries it. */
const PAUSED_GET = { ...PAUSED, nextRunAt: { state: "derived", at: null } } as const;

/** One recorded request. */
interface Sent {
  readonly operation: string;
  readonly payload: Record<string, unknown>;
}

/** A section over a fake bridge, with one answer per operation in call order. */
function sectionOf(
  answers: Readonly<Record<string, readonly unknown[]>>,
  claim: string | null = "claim-1",
): {
  readonly run: (path: string, args?: string) => Promise<ReloadCommandResult>;
  readonly supports: (path: string) => boolean;
  readonly sent: Sent[];
} {
  const sent: Sent[] = [];
  const counts = new Map<string, number>();

  const invoke = vi.fn((_channel: string, payload?: unknown) => {
    const record = payload as { readonly operation: string } & Record<string, unknown>;
    const operation = record.operation;
    const index = counts.get(operation) ?? 0;

    counts.set(operation, index + 1);
    sent.push({ operation, payload: record });

    const queue = answers[operation];
    const answer = queue?.[index];

    if (answer === undefined) throw new Error(`the section sent an unexpected ${operation}`);

    return Promise.resolve(answer);
  });

  const section = buildScheduleCommandSection({
    bridge: { invoke },
    binding: BINDING,
    claim: () => claim,
  });

  if (section === undefined) throw new Error("the section was not built");

  const run = section.run;
  const supports = section.supports;

  if (run === undefined || supports === undefined) {
    throw new Error("the section cannot run a path");
  }

  return { run: (path: string, args = "") => run(path, args), supports, sent };
}

/** One successful reading answer, in the transport's operation-scoped shape. */
function reading(operation: string, value: unknown): unknown {
  return { ok: true, operation, reading: value };
}

/** One classified refusal. */
function refusal(code: string, detail: string, engineText: string | null = null): unknown {
  return { ok: false, code, detail, engineText };
}

/** Read the receipt text out of a completed run. */
function outputOf(result: ReloadCommandResult): string {
  if (result.kind !== "completed" || result.output === null) {
    throw new Error(`expected a receipt, got ${result.kind}`);
  }

  return result.output;
}

/** The listing answer every task-addressed case starts with. */
function listed(tasks: readonly unknown[]): unknown {
  return reading("list", { tasks });
}

/** The read-back answer for one task. */
function got(task: unknown): unknown {
  return reading("get", { task });
}

describe("buildScheduleCommandSection", () => {
  it("advertises the nine wired words and nothing the tree bars", () => {
    const { supports } = sectionOf({});

    for (const path of Object.values(SCHEDULE_COMMAND_PATHS)) {
      expect(supports(path), path).toBe(true);
      expect(DESKTOP_SCHEDULE_COMMAND_CATALOG.get(path)?.path, path).toBe(path);
    }

    for (const path of ["schedule autostart", "schedule deleteAll", "schedule config"]) {
      expect(supports(path), path).toBe(false);
    }
  });

  it("lists the agent's tasks in the columns the page draws", async () => {
    const { run } = sectionOf({ list: [listed([TASK])] });
    const result = await run("schedule list");

    expect(outputOf(result)).toContain("1 task(s)");
    expect(outputOf(result)).toContain("abcdef12  daily brief  active");
    expect(outputOf(result)).toContain("0 9 * * * (Asia/Shanghai)");
    expect(outputOf(result)).toContain("next: 2026-12-06T01:00:00.000Z");
  });

  it("refuses the widened listing instead of answering with one agent's tasks", async () => {
    const { run, sent } = sectionOf({});

    const result = await run("schedule list", "--all");

    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.reason).toContain("not exposed by this shell's schedule route");
    }
    expect(sent).toHaveLength(0);
  });

  it("reads one task after resolving the reader's reference", async () => {
    const { run, sent } = sectionOf({ list: [listed([TASK])], get: [got(TASK)] });

    const result = await run("schedule show", "daily brief");

    expect(sent.map((entry) => entry.operation)).toEqual(["list", "get"]);
    expect(sent[1]?.payload["taskId"]).toBe(TASK.id);
    expect(outputOf(result)).toContain(`schedule show abcdef12 for ${SCOPE}: daily brief`);
    expect(outputOf(result)).toContain("permission: standard");
  });

  it("starts one run and prints the engine's acknowledgement", async () => {
    const { run, sent } = sectionOf({
      list: [listed([TASK])],
      trigger: [reading("trigger", { started: true, runId: "run-1" })],
    });

    const result = await run("schedule run", "abcdef12");

    expect(sent[1]?.payload["taskId"]).toBe(TASK.id);
    expect(outputOf(result)).toContain("started (run id run-1)");
  });

  it("answers a lost trigger as unknown and points at the run history", async () => {
    const { run } = sectionOf({
      list: [listed([TASK])],
      trigger: [refusal("timeout", "the engine did not answer")],
    });

    const result = await run("schedule run", "daily brief");

    expect(result.kind).toBe("completed");
    expect(outputOf(result)).toContain("may or may not have started (timeout)");
    expect(outputOf(result)).toContain("/schedule logs daily brief");
  });

  it("keeps the reader's line when the engine declined the run", async () => {
    const { run } = sectionOf({
      list: [listed([TASK])],
      trigger: [refusal("refused", "the engine refused", "the task is paused")],
    });

    await expect(run("schedule run", "daily brief")).resolves.toEqual({
      kind: "refused",
      reason: "the task is paused",
    });
  });

  it("refuses a reference that matches no task before sending a write", async () => {
    const { run, sent } = sectionOf({ list: [listed([TASK])] });

    const result = await run("schedule pause", "nothing");

    expect(result).toEqual({ kind: "refused", reason: "Task nothing not found" });
    expect(sent.map((entry) => entry.operation)).toEqual(["list"]);
  });

  it("pauses a task and reports the read-back rather than the receipt", async () => {
    const { run, sent } = sectionOf({
      list: [listed([TASK])],
      pause: [reading("pause", { task: null, warning: null })],
      get: [got(PAUSED_GET)],
    });

    const result = await run("schedule pause", "daily brief");

    expect(sent.map((entry) => entry.operation)).toEqual(["list", "pause", "get"]);
    expect(outputOf(result)).toContain("the engine answered the write");
    expect(outputOf(result)).toContain("paused (manual)");
  });

  it("reports a delete the engine did not need to perform", async () => {
    const { run } = sectionOf({
      list: [listed([TASK])],
      delete: [reading("delete", { found: false })],
    });

    const result = await run("schedule delete", "daily brief");

    expect(outputOf(result)).toContain("nothing was deleted");
  });

  it("keeps the create line when the grammar refused it", async () => {
    const { run } = sectionOf({
      create: [
        reading("create", {
          state: "invalid",
          issues: [{ code: "missing", message: "Missing required flags: --cron", flag: null }],
        }),
      ],
    });

    const result = await run("schedule add", "--prompt hi");

    expect(result.kind).toBe("refused");
    if (result.kind === "refused") {
      expect(result.reason).toContain("the create line was not sent");
      expect(result.reason).toContain("Missing required flags: --cron");
    }
  });

  it("reports a created task by the name the engine stored", async () => {
    const { run, sent } = sectionOf({
      create: [
        reading("create", {
          state: "created",
          receipt: { task: TASK, warning: "the per-agent limit is near", readback: {} },
          name: TASK.name,
        }),
      ],
    });

    const result = await run("schedule add", '--cron "0 9 * * *" --prompt hi');

    expect(sent[0]?.payload["line"]).toBe('--cron "0 9 * * *" --prompt hi');
    expect(outputOf(result)).toContain("created daily brief (abcdef123456)");
    expect(outputOf(result)).toContain("the per-agent limit is near");
  });

  it("prints a run history page without claiming it is the whole log", async () => {
    const { run } = sectionOf({
      list: [listed([TASK])],
      runs: [
        reading("runs", {
          entries: [
            {
              ts: 1_000,
              status: "ok",
              outcome: null,
              runOutcome: "success",
              reason: null,
              error: null,
              summary: "summarized",
              runId: "run-1",
              durationMs: 10,
              host: "long-lived",
            },
          ],
          total: 3,
          offset: 0,
          limit: 1,
          hasMore: true,
          nextOffset: 1,
        }),
      ],
    });

    const result = await run("schedule logs", "daily brief");

    expect(outputOf(result)).toContain("1 of 3 run record(s)");
    expect(outputOf(result)).toContain("older runs exist beyond this page");
    expect(outputOf(result)).toContain("[run-1]");
  });

  it("answers a bare schedule with the wired words and the usage line", async () => {
    const { run } = sectionOf({});
    const result = await run("schedule");

    expect(outputOf(result)).toContain("list, show, add, run, pause, resume, delete, logs");
    expect(outputOf(result)).toContain("usage: /schedule list|show");
  });

  it("refuses every word when the pane has no claim", async () => {
    const { run, sent } = sectionOf({}, null);
    const result = await run("schedule list");

    expect(result).toEqual({
      kind: "refused",
      reason: "this pane has no verified claim yet, so the schedule request was not sent.",
    });
    expect(sent).toHaveLength(0);
  });

  it("answers a lost listing as unknown rather than as an empty list", async () => {
    const { run } = sectionOf({ list: [{ ok: true, operation: "list", reading: {} }] });

    await expect(run("schedule list")).resolves.toEqual({ kind: "unknown" });
  });

  it("builds no section without a bridge or a binding", () => {
    expect(
      buildScheduleCommandSection({ bridge: null, binding: BINDING, claim: () => "claim-1" }),
    ).toBeUndefined();
    expect(
      buildScheduleCommandSection({
        bridge: { invoke: vi.fn() },
        binding: null,
        claim: () => null,
      }),
    ).toBeUndefined();
  });

  it("keeps the listing receipt's empty state apart from a task row", () => {
    expect(scheduleListReceipt([], SCOPE)).toBe(
      `schedule list for ${SCOPE}: no tasks are scheduled`,
    );
  });
});
