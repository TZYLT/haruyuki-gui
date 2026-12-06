/**
 * `/maintenance workflows`: the receipt the panel draws for one conversation's
 * retained workflow runs.
 *
 * These cases pin the four things this receipt can get wrong:
 *
 * - the read it asks for: one read for the verified pair, and no second one;
 * - the receipt it draws: every run's status, name, times, token total and its
 *   phases, on one block per run;
 * - the two sentences that are not a list: an empty answer names the engine's
 *   window, and a refusal keeps the engine's own words;
 * - the read-only promise: it offers no word that would start, stop or delete a
 *   run, and the only call it can make is the shared read.
 */

import { describe, expect, it } from "vitest";

import {
  MAINTENANCE_WORKFLOWS_PATH,
  maintenanceWorkflowsCommandOfPath,
  runMaintenanceWorkflowsCommand,
  type MaintenanceWorkflowsPorts,
  type WorkflowCommandRunReading,
  type WorkflowRunsOutcomeLike,
} from "../maintenance-command-workflows.js";

const AGENT = "agent-ada";
const CONVERSATION = "conv-1";
const GENERATION = 7;

/** The words a receipt of this view must never carry. */
const WRITE_WORDS =
  /\b(stop|stopped|delete|deleted|remove|removed|clear|reset|cancel|kill|write|writes|pause|resume|retry|rerun|start|starts)\b/i;

/** One finished run with two phases. */
const COMPLETED_RUN = {
  taskId: "workflow_1",
  name: "Review the diff",
  description: "read the changed files and report",
  status: "completed",
  startedAtMs: 1_700_000_000_000,
  finishedAtMs: 1_700_000_300_000,
  durationMs: 300_000,
  agentsTotal: 3,
  agentsDone: 3,
  agentsFailed: 0,
  agentsRunning: 0,
  totalTokens: 1234,
  error: null,
  phases: [
    {
      title: "Analyse",
      agents: [
        { label: "reader-a", status: "done" },
        { label: "reader-b", status: "done" },
      ],
    },
    { title: "Apply", agents: [{ label: "writer", status: "done" }] },
  ],
};

/** One run still going, whose phase has finished one of three agents. */
const RUNNING_RUN = {
  taskId: "workflow_2",
  name: "Fix the tests",
  description: "repair the failing cases",
  status: "running",
  startedAtMs: 1_700_001_000_000,
  finishedAtMs: null,
  durationMs: 60_000,
  agentsTotal: 3,
  agentsDone: 1,
  agentsFailed: 0,
  agentsRunning: 2,
  totalTokens: 42,
  error: null,
  phases: [
    {
      title: "Analyse",
      agents: [
        { label: "reader-a", status: "done" },
        { label: "reader-b", status: "running" },
        { label: "reader-c", status: "running" },
      ],
    },
  ],
};

/** One run with no phases and no error. */
const BARE_RUN = {
  ...COMPLETED_RUN,
  taskId: "workflow_3",
  name: "Summarise",
  totalTokens: 0,
  phases: [],
};

/**
 * One successful answer.
 *
 * @param runs the runs the reading carries
 * @param retentionMs the window the answer states
 * @returns the answer body
 */
function readingOf(runs: readonly unknown[], retentionMs = 300_000): WorkflowRunsOutcomeLike {
  return {
    ok: true,
    value: { runs: runs as readonly WorkflowCommandRunReading[], retentionMs },
  };
}

/**
 * The command over a fake read.
 *
 * @param outcome whatever the shared read answers
 * @param options the generation the host reports after the read
 * @returns the ports and the read spy
 */
function portsOf(
  outcome: WorkflowRunsOutcomeLike,
  options: { readonly generation?: number; readonly throws?: boolean } = {},
): { readonly ports: MaintenanceWorkflowsPorts; readonly reads: () => number } {
  let reads = 0;

  return {
    ports: {
      agentId: AGENT,
      conversationId: CONVERSATION,
      generation: GENERATION,
      read: {
        read: async () => {
          reads += 1;

          if (options.throws === true) throw new Error("the port broke");

          return outcome;
        },
      },
      currentGeneration: () => options.generation ?? GENERATION,
    },
    reads: () => reads,
  };
}

/** @param reply what one run answered @returns its printed output */
function outputOf(reply: unknown): string {
  const answered = reply as {
    readonly ok: boolean;
    readonly data?: { readonly output?: string };
  };

  expect(answered.ok).toBe(true);

  return answered.data?.output ?? "";
}

describe("maintenanceWorkflowsCommandOfPath", () => {
  it("carries the one canonical path", () => {
    expect(MAINTENANCE_WORKFLOWS_PATH).toBe("maintenance workflows");
    expect(maintenanceWorkflowsCommandOfPath("maintenance workflows")).toBe("workflows");
    expect(maintenanceWorkflowsCommandOfPath("maintenance bg")).toBeNull();
    expect(maintenanceWorkflowsCommandOfPath("workflows")).toBeNull();
  });
});

describe("runMaintenanceWorkflowsCommand", () => {
  it("prints one block per run with its status, name, times, tokens and phases", async () => {
    const { ports, reads } = portsOf(readingOf([COMPLETED_RUN, RUNNING_RUN]));

    const output = outputOf(await runMaintenanceWorkflowsCommand(ports, ""));

    expect(reads()).toBe(1);
    expect(output).toBe(
      [
        "2 workflow runs for agent-ada/conv-1",
        "- [completed] Review the diff: started 2023-11-14T22:13:20.000Z, finished 2023-11-14T22:18:20.000Z, 1234 tokens",
        "  phases: Analyse (2/2), Apply (1/1)",
        "- [running] Fix the tests: started 2023-11-14T22:30:00.000Z, still running, 42 tokens",
        "  phases: Analyse (1/3)",
        "finished runs are kept for 5 minutes after they finish",
      ].join("\n"),
    );
  });

  it("says a run reported no phase rather than showing an empty summary", async () => {
    const { ports } = portsOf(readingOf([BARE_RUN]));

    const output = outputOf(await runMaintenanceWorkflowsCommand(ports, ""));

    expect(output).toContain("phases: none reported");
  });

  it("prints the engine's own failure sentence for one failed run", async () => {
    const failed = { ...COMPLETED_RUN, status: "failed", error: "the last agent errored" };
    const { ports } = portsOf(readingOf([failed]));

    expect(outputOf(await runMaintenanceWorkflowsCommand(ports, ""))).toContain(
      "  error: the last agent errored",
    );
  });

  it("names the engine's window when the answer lists no run", async () => {
    const { ports } = portsOf(readingOf([], 300_000));

    const output = outputOf(await runMaintenanceWorkflowsCommand(ports, ""));

    expect(output).toBe(
      "the engine lists no runs for this conversation; finished runs are kept for 5 minutes after they finish",
    );
  });

  it("states the window the answer carried, so an aged-out run is told apart", async () => {
    // The mutation check: the same empty answer with another window is another
    // sentence, so the window is the reading's and not this module's constant.
    const short = outputOf(
      await runMaintenanceWorkflowsCommand(portsOf(readingOf([], 90_000)).ports, ""),
    );
    const long = outputOf(
      await runMaintenanceWorkflowsCommand(portsOf(readingOf([], 900_000)).ports, ""),
    );

    expect(short).toContain("90 seconds");
    expect(long).toContain("15 minutes");
    expect(short).not.toBe(long);
  });

  it("keeps the engine's own sentence when the read is refused", async () => {
    const { ports } = portsOf({
      ok: false,
      failure: {
        code: "refused",
        message: "the workflow registry is closed",
        engineText: "registry closed by the engine",
      },
    });

    await expect(runMaintenanceWorkflowsCommand(ports, "")).resolves.toEqual({
      ok: false,
      code: "REJECTED",
      detail: "the workflow registry is closed",
      engineText: "registry closed by the engine",
    });
  });

  it("classifies a command the engine does not implement as unavailable", async () => {
    const { ports } = portsOf({
      ok: false,
      failure: { code: "UNKNOWN_COMMAND", message: "not implemented", engineText: null },
    });

    await expect(runMaintenanceWorkflowsCommand(ports, "")).resolves.toEqual({
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: "not implemented",
    });
  });

  it("answers a dropped outcome instead of drawing a reading from another engine", async () => {
    const { ports } = portsOf(readingOf([COMPLETED_RUN]), { generation: GENERATION + 1 });

    await expect(runMaintenanceWorkflowsCommand(ports, "")).resolves.toEqual({
      ok: false,
      code: "TIMEOUT",
      detail:
        "the connection moved while the workflow runs were being read, so those runs belong to the engine before it. Run /maintenance workflows again.",
    });
  });

  it("answers a read that threw rather than leaving the page waiting", async () => {
    const { ports } = portsOf(readingOf([COMPLETED_RUN]), { throws: true });

    await expect(runMaintenanceWorkflowsCommand(ports, "")).resolves.toEqual({
      ok: false,
      code: "SEND_FAILED",
      detail: "the workflow run list could not be requested.",
    });
  });

  it("refuses words after the path with a usage line and asks nothing", async () => {
    const { ports, reads } = portsOf(readingOf([COMPLETED_RUN]));

    await expect(runMaintenanceWorkflowsCommand(ports, " stop")).resolves.toEqual({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
      detail: "usage: /maintenance workflows",
    });
    expect(reads()).toBe(0);
  });

  it("offers no write word in any receipt this view can draw", async () => {
    const texts = [
      outputOf(await runMaintenanceWorkflowsCommand(portsOf(readingOf([COMPLETED_RUN])).ports, "")),
      outputOf(
        await runMaintenanceWorkflowsCommand(
          portsOf(readingOf([COMPLETED_RUN, RUNNING_RUN])).ports,
          "",
        ),
      ),
      outputOf(await runMaintenanceWorkflowsCommand(portsOf(readingOf([])).ports, "")),
    ];

    for (const text of texts) {
      // "started" is a time, not an effect: the word boundary excludes it.
      expect(text).not.toMatch(WRITE_WORDS);
    }

    // The action carries one gate, and the gate is a read.
    expect(MAINTENANCE_WORKFLOWS_PATH.split(" ")).toEqual(["maintenance", "workflows"]);
  });
});
