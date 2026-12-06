/**
 * The desktop's `/maintenance workflows` receipt.
 *
 * These cases pin what this section can get wrong, each of which the page cannot
 * repair afterwards:
 *
 * - the path it advertises and its one gate: a read, so the receipt can never
 *   suggest an effect the engine's workflow family does not offer;
 * - the request it builds: the pane's claim, read at press time, on the crossing
 *   the footer already mounts -- and nothing else;
 * - the receipt it draws: an empty answer names the engine's window, a failure
 *   keeps the engine's own sentence, and a reading of another conversation is
 *   never drawn on this one;
 * - the read-only promise: one question per press, and no word that would start,
 *   stop or delete a run.
 */

import { describe, expect, it, vi } from "vitest";

import {
  DESKTOP_MAINTENANCE_WORKFLOWS_CATALOG,
  MAINTENANCE_WORKFLOWS_PATH,
  buildMaintenanceWorkflowsSection,
} from "../maintenance-command-workflows.js";
import { buildPaneCommandTransports } from "../agent-command-pane-wiring.js";
import { emptySentenceOf } from "../workflow-runs-reading.js";
import { WORKFLOW_RUNS_CHANNEL } from "../../shared/channels/workflow.js";

const PAIR = { agentId: "agent-ada", conversationId: "conv-1" } as const;

/** The words a receipt of this view must never carry. */
const WRITE_WORDS =
  /\b(stop|stopped|delete|deleted|remove|removed|clear|reset|cancel|kill|write|writes|pause|resume|retry|rerun|start|starts)\b/i;

/** One completed run, as the crossing reports it. */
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
};

/** One running run, with a failure among its agents. */
const RUNNING_RUN = {
  taskId: "workflow_2",
  name: "Fix the tests",
  description: "repair the failing cases",
  status: "running",
  startedAtMs: 1_700_001_000_000,
  finishedAtMs: null,
  durationMs: 60_000,
  agentsTotal: 4,
  agentsDone: 1,
  agentsFailed: 1,
  agentsRunning: 2,
  totalTokens: 0,
  error: null,
};

/**
 * One successful answer with these runs.
 *
 * @param runs the runs the reading carries
 * @param retentionMs the window the answer states
 * @returns the answer body
 */
function readingOf(
  runs: readonly unknown[],
  retentionMs = 300_000,
): { ok: true; reading: Record<string, unknown> } {
  return {
    ok: true,
    reading: {
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      retentionMs,
      empty: runs.length === 0,
      runs,
    },
  };
}

/**
 * The section over a fake bridge.
 *
 * @param reply whatever the route answers
 * @param options the claim and the pair the section is built for
 * @returns the section and the fake bridge
 */
function sectionOf(
  reply: unknown,
  options: {
    readonly claim?: string | null;
    readonly pair?: typeof PAIR | null;
  } = {},
) {
  const invoke = vi.fn((_channel: string, _payload?: unknown) => Promise.resolve(reply));
  const section = buildMaintenanceWorkflowsSection({
    bridge: { invoke },
    pair: options.pair === undefined ? PAIR : options.pair,
    claim: () => (options.claim === undefined ? "claim-1" : options.claim),
  });

  if (section === undefined) throw new Error("the section was not built");

  return { section, invoke };
}

/** @param result what one run answered @returns its printed output */
function outputOf(result: unknown): string {
  const completed = result as { readonly kind: string; readonly output?: string | null };

  expect(completed.kind).toBe("completed");

  return completed.output ?? "";
}

describe("buildMaintenanceWorkflowsSection", () => {
  it("advertises the one declared path and no other", () => {
    const { section } = sectionOf(readingOf([]));

    expect(section.supports?.(MAINTENANCE_WORKFLOWS_PATH)).toBe(true);
    expect(section.supports?.("maintenance bg")).toBe(false);
    expect(section.supports?.("maintenance workflows extra")).toBe(false);
  });

  it("declares the action as a read", () => {
    expect(MAINTENANCE_WORKFLOWS_PATH).toBe("maintenance workflows");
    expect(DESKTOP_MAINTENANCE_WORKFLOWS_CATALOG.get(MAINTENANCE_WORKFLOWS_PATH)?.kind).toBe(
      "read",
    );
    expect(DESKTOP_MAINTENANCE_WORKFLOWS_CATALOG.actions).toHaveLength(1);
  });

  it("prints one block per run with its status, name, times, tokens and agents", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN, RUNNING_RUN]));

    const output = outputOf(await section.run?.(MAINTENANCE_WORKFLOWS_PATH, ""));

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(output).toBe(
      [
        "2 workflow runs for agent-ada/conv-1",
        "- [completed] Review the diff: started 2023-11-14T22:13:20.000Z, finished 2023-11-14T22:18:20.000Z, 1234 tokens",
        "  agents: 3/3 done",
        "- [running] Fix the tests: started 2023-11-14T22:30:00.000Z, still running, 0 tokens",
        "  agents: 1/4 done, 1 failed, 2 running",
      ].join("\n"),
    );
  });

  it("names the engine's window when the answer lists no run", async () => {
    const { section } = sectionOf(readingOf([], 300_000));

    const output = outputOf(await section.run?.(MAINTENANCE_WORKFLOWS_PATH, ""));

    expect(output).toBe(emptySentenceOf(300_000));
    expect(output).toBe(
      "the engine lists no runs for this conversation; finished runs are kept for 5 minutes after they finish",
    );
  });

  it("states the window the answer carried, so an aged-out run is told apart", async () => {
    // The mutation check: the same empty answer with another window is a
    // different sentence, so the window is read from the reply rather than
    // written into this module.
    const short = sectionOf(readingOf([], 90_000));
    const long = sectionOf(readingOf([], 900_000));

    const shortText = outputOf(await short.section.run?.(MAINTENANCE_WORKFLOWS_PATH, ""));
    const longText = outputOf(await long.section.run?.(MAINTENANCE_WORKFLOWS_PATH, ""));

    expect(shortText).toContain("90 seconds");
    expect(longText).toContain("15 minutes");
    expect(shortText).not.toBe(longText);
  });

  it("keeps the engine's own sentence when the read is refused", async () => {
    const { section } = sectionOf({
      ok: false,
      code: "refused",
      detail: "the workflow registry is unavailable",
      engineText: "workflow registry closed",
    });

    await expect(section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")).resolves.toEqual({
      kind: "refused",
      reason: "the workflow registry is unavailable",
    });
  });

  it("states a failed read in the engine's words, where the footer no longer does", async () => {
    // The conversation footer shows actual runs only, so a failed read is no
    // longer drawn there -- this command is the surface that states it. The
    // sentence is the engine's own, not a blank and not an empty list.
    const { section } = sectionOf({
      ok: false,
      code: "unavailable",
      detail: "the engine has not become ready",
    });

    await expect(section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")).resolves.toEqual({
      kind: "refused",
      reason: "the engine has not become ready",
    });
  });

  it("never draws a reading made for another conversation", async () => {
    const other = {
      ok: true,
      reading: {
        agentId: "agent-bob",
        conversationId: "conv-9",
        retentionMs: 300_000,
        empty: false,
        runs: [COMPLETED_RUN],
      },
    };
    const { section } = sectionOf(other);

    const result = (await section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")) as {
      readonly kind: string;
      readonly output?: string | null;
      readonly reason?: string | null;
    };

    expect(result.kind).toBe("refused");
    expect(result.output ?? "").not.toContain("Review the diff");
    expect(result.reason).toContain("another conversation");
  });

  it("refuses an answer it cannot read instead of printing a blank list", async () => {
    const { section } = sectionOf({ ok: true, reading: { runs: "not a list" } });

    await expect(section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")).resolves.toEqual({
      kind: "refused",
      reason: "the workflow run reading could not be read.",
    });
  });

  it("refuses words after the path with a usage line", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN]));

    await expect(section.run?.(MAINTENANCE_WORKFLOWS_PATH, " stop")).resolves.toEqual({
      kind: "refused",
      reason: "usage: /maintenance workflows",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("asks nothing when the pane holds no claim", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN]), { claim: null });

    const result = (await section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")) as {
      readonly kind: string;
      readonly reason?: string | null;
    };

    expect(result.kind).toBe("refused");
    expect(result.reason).toContain("no verified claim");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("sends one claim on the workflow crossing and no other request", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN]));

    await section.run?.(MAINTENANCE_WORKFLOWS_PATH, "");

    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke.mock.calls[0]?.[0]).toBe(WORKFLOW_RUNS_CHANNEL);
    expect(invoke.mock.calls[0]?.[1]).toEqual({ claim: "claim-1" });
  });

  it("offers no write word in any receipt this view can draw", async () => {
    const texts: string[] = [];

    for (const reply of [
      readingOf([COMPLETED_RUN, RUNNING_RUN]),
      readingOf([]),
      { ok: false, code: "refused", detail: "the engine refused the read", engineText: null },
    ]) {
      const { section } = sectionOf(reply);
      const result = (await section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")) as {
        readonly kind: string;
        readonly output?: string | null;
        readonly reason?: string | null;
      };

      texts.push(result.output ?? "", result.reason ?? "");
    }

    const usage = (await sectionOf(readingOf([])).section.run?.(
      MAINTENANCE_WORKFLOWS_PATH,
      "x",
    )) as { readonly reason?: string | null };

    texts.push(usage.reason ?? "");

    for (const text of texts) {
      // "started" is a time, not an effect: the word boundary above already
      // excludes it, so the vocabulary is the words a reader would act on.
      expect(text).not.toMatch(WRITE_WORDS);
    }
  });

  it("refuses a path this domain does not declare, without asking the route", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN]));

    expect(section.supports?.("topic show")).toBe(false);
    await expect(section.run?.("topic show", "")).resolves.toEqual({
      kind: "refused",
      reason: null,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("refuses before building a request when the pane has no pair", async () => {
    const { section, invoke } = sectionOf(readingOf([COMPLETED_RUN]), { pair: null });

    const result = (await section.run?.(MAINTENANCE_WORKFLOWS_PATH, "")) as {
      readonly kind: string;
    };

    expect(result.kind).toBe("refused");
    expect(invoke).not.toHaveBeenCalled();
  });
});

/** One pane's command-slot inputs, with whatever a case overrides. */
function paneInputOf(overrides: Record<string, unknown> = {}) {
  return {
    session: undefined,
    bridge: { invoke: () => Promise.resolve({}) },
    agentId: PAIR.agentId,
    conversationId: PAIR.conversationId,
    home: "dh-0123456789abcdef",
    generation: 2,
    claim: () => "claim-1",
    ...overrides,
  } as Parameters<typeof buildPaneCommandTransports>[0];
}

describe("the workflow view on a pane's command slot", () => {
  it("is offered on a bound pane", () => {
    const slot = buildPaneCommandTransports(paneInputOf());

    expect(slot?.supports(MAINTENANCE_WORKFLOWS_PATH)).toBe(true);
  });

  it("is not offered without a bridge or a confirmed pair", () => {
    expect(
      buildPaneCommandTransports(paneInputOf({ bridge: null }))?.supports(
        MAINTENANCE_WORKFLOWS_PATH,
      ),
    ).not.toBe(true);
    expect(
      buildPaneCommandTransports(paneInputOf({ conversationId: null }))?.supports(
        MAINTENANCE_WORKFLOWS_PATH,
      ),
    ).not.toBe(true);
  });
});
