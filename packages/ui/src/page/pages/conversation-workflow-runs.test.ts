/**
 * The reading rules the workflow-run strip is built on.
 *
 * The strip itself is a handful of elements; what can be wrong is the reading
 * behind it, so this file tests the reading and the section file tests the
 * drawing. The four facts that cannot be faked by a plausible-looking strip:
 *
 * - **a reading about another pair is dropped**, not redrawn. Two panes of one
 *   window, a followed tab and a frame that arrived after a switch all produce
 *   them, and drawing one would show another conversation's work under this one;
 * - **a reading the page cannot attribute at all draws nothing**. The engine
 *   attributes a run to an agent and a conversation, so a reading that names one
 *   half is an answer this page may not use;
 * - **a disappearance is the only news**, and it remembers the description the
 *   last reading gave the run, because the row is gone;
 * - **nothing here acts**. The module has no verb that starts, stops or deletes a
 *   run, and if one is added this file says so rather than letting a control
 *   appear without a capability behind it.
 */

import { describe, expect, it } from "vitest";

import * as model from "./conversation-workflow-runs.js";
import {
  dismissWorkflowRun,
  EMPTY_WORKFLOW_RUNS_DISMISSALS,
  EMPTY_WORKFLOW_RUNS_MEMORY,
  hasWorkflowRunNews,
  rememberWorkflowRuns,
  selectConversationWorkflowRuns,
  selectDismissedWorkflowRuns,
  WORKFLOW_RUNS_MAX_ROWS,
  WORKFLOW_RUNS_MAX_VANISHED,
  workflowRunsConversationKey,
  type ConversationWorkflowRun,
  type ConversationWorkflowRunsView,
  type WorkflowRunsMemory,
  type WorkflowRunsReading,
} from "./conversation-workflow-runs.js";

/** The pair the page is showing. */
const PAIR = { agentId: "agent-1", conversationId: "conv-1" } as const;

/** Another conversation of the same agent. */
const OTHER = { agentId: "agent-1", conversationId: "conv-2" } as const;

/**
 * One run, as the core reader projects it.
 *
 * @param processId the run's identity
 * @param overrides the fields this case varies
 * @returns the run
 */
function run(
  processId: string,
  overrides: Partial<ConversationWorkflowRun> = {},
): ConversationWorkflowRun {
  return {
    processId,
    status: "running",
    description: `run ${processId}`,
    startedAtMs: 1_000,
    progress: {
      agentsTotal: 4,
      agentsDone: 2,
      agentsFailed: 0,
      agentsRunning: 1,
      totalTokens: 900,
    },
    ...overrides,
  };
}

/**
 * One reading for a pair.
 *
 * @param runs the runs the reading carried
 * @param scope the pair the reading names
 * @returns the reading
 */
function reading(
  runs: readonly ConversationWorkflowRun[],
  scope: { agentId: string; conversationId: string } = PAIR,
): WorkflowRunsReading {
  return { ...scope, home: "/tmp/home", generation: 7, runs };
}

/** The view for a reading and a pair. */
function viewOf(
  value: WorkflowRunsReading | null | undefined,
  scope: { agentId: string; conversationId: string } | null = PAIR,
): ConversationWorkflowRunsView {
  return selectConversationWorkflowRuns(value, scope);
}

describe("what the page may draw from a reading", () => {
  it("draws nothing when the host has no reading", () => {
    expect(viewOf(undefined)).toEqual({ kind: "not-reported" });
    expect(viewOf(null)).toEqual({ kind: "not-reported" });
  });

  it("draws nothing when the page names no pair", () => {
    expect(viewOf(reading([run("wf-1")]), null)).toEqual({ kind: "not-reported" });
  });

  it("draws nothing for a reading that names half a pair", () => {
    // The engine attributes a run to an agent and a conversation. A reading with
    // an empty id would be answered for a scope the page cannot name.
    expect(viewOf(reading([run("wf-1")], { agentId: "", conversationId: "conv-1" }))).toEqual({
      kind: "not-reported",
    });
    expect(viewOf(reading([run("wf-1")], { agentId: "agent-1", conversationId: "" }))).toEqual({
      kind: "not-reported",
    });
  });

  it("drops another conversation's reading instead of redrawing it", () => {
    const view = viewOf(reading([run("wf-other")], OTHER));

    expect(view.kind).toBe("other-conversation");
    expect(JSON.stringify(view)).not.toContain("wf-other");
  });

  it("keeps this conversation's rows as the engine reported them", () => {
    const view = viewOf(reading([run("wf-1"), run("wf-2", { status: "running", progress: null })]));

    expect(view.kind).toBe("listed");
    if (view.kind !== "listed") throw new Error("not listed");

    expect(view.runs.map((entry) => entry.processId)).toEqual(["wf-1", "wf-2"]);
    // The engine's own word, never a mapped label: the page does not own the
    // vocabulary a run's state is spelled in.
    expect(view.runs[0]?.status).toBe("running");
    expect(view.runs[1]?.progress).toBeNull();
  });

  it("refuses a reading too large to be one conversation's list", () => {
    const rows = Array.from({ length: WORKFLOW_RUNS_MAX_ROWS + 1 }, (_, index) =>
      run(`wf-${String(index)}`),
    );

    expect(viewOf(reading(rows))).toEqual({ kind: "not-reported" });
  });

  it("refuses a run whose identity is missing", () => {
    expect(viewOf(reading([run("")]))).toEqual({ kind: "not-reported" });
  });

  it("drops counters it cannot draw rather than printing them", () => {
    const broken = {
      ...run("wf-1"),
      progress: {
        agentsTotal: Number.NaN,
        agentsDone: 1,
        agentsFailed: 0,
        agentsRunning: 0,
        totalTokens: 5,
      },
    };
    const view = viewOf(reading([broken]));

    expect(view.kind).toBe("listed");
    if (view.kind !== "listed") throw new Error("not listed");

    // A row that printed "NaN" would be the page filling in a figure the engine
    // did not report. No counters is a state the section already has a sentence
    // for.
    expect(view.runs[0]?.progress).toBeNull();
  });
});

describe("the memory of what one conversation listed", () => {
  it("records the first reading and reports no disappearance", () => {
    const memory = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1"), run("wf-2")])));

    expect(memory.listed.map((entry) => entry.processId)).toEqual(["wf-1", "wf-2"]);
    expect(memory.vanished).toEqual([]);
  });

  it("reports a run the next reading no longer lists, with the old description", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1"), run("wf-2")])));
    const second = rememberWorkflowRuns(first, PAIR, viewOf(reading([run("wf-1")])));

    expect(second.vanished).toEqual([{ processId: "wf-2", description: "run wf-2" }]);
    expect(hasWorkflowRunNews(viewOf(reading([run("wf-1")])), second)).toBe(true);
  });

  it("keeps the disappearance across further readings that list nothing", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1")])));
    const second = rememberWorkflowRuns(first, PAIR, viewOf(reading([])));
    const third = rememberWorkflowRuns(second, PAIR, viewOf(reading([])));

    expect(third.vanished.map((entry) => entry.processId)).toEqual(["wf-1"]);
    expect(third.listed).toEqual([]);
  });

  it("stops reporting a run that is listed again", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1")])));
    const second = rememberWorkflowRuns(first, PAIR, viewOf(reading([])));
    const third = rememberWorkflowRuns(second, PAIR, viewOf(reading([run("wf-1")])));

    expect(third.vanished).toEqual([]);
  });

  it("forgets everything when the page moves to another conversation", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1")])));
    const second = rememberWorkflowRuns(first, PAIR, viewOf(reading([])));
    const moved = rememberWorkflowRuns(second, OTHER, viewOf(reading([], OTHER)));

    // A run that disappeared while one conversation was on screen is not news
    // about the next one.
    expect(moved).toEqual(EMPTY_WORKFLOW_RUNS_MEMORY);
  });

  it("leaves the memory alone when the reading is another pair's", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1")])));
    const stale = rememberWorkflowRuns(first, PAIR, viewOf(reading([run("wf-other")], OTHER)));

    // The stale answer is dropped rather than folded in -- and it is not treated
    // as "the list is now empty" either, which would turn a stale frame into a
    // disappearance notice for a run that is still going.
    expect(stale).toBe(first);
    expect(stale.listed.map((entry) => entry.processId)).toEqual(["wf-1"]);
    expect(stale.vanished).toEqual([]);
  });

  it("bounds how many disappeared runs the notice may name", () => {
    const many = Array.from({ length: WORKFLOW_RUNS_MAX_VANISHED + 2 }, (_, index) =>
      run(`wf-${String(index)}`),
    );

    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading(many)));
    const second = rememberWorkflowRuns(first, PAIR, viewOf(reading([])));

    expect(second.vanished).toHaveLength(WORKFLOW_RUNS_MAX_VANISHED);
    // The newest disappearances are the ones kept: an older one is the least
    // likely to still be what the reader is asking about.
    expect(second.vanished.at(-1)?.processId).toBe(`wf-${String(WORKFLOW_RUNS_MAX_VANISHED + 1)}`);
  });

  it("tells two pairs apart with a key of its own", () => {
    expect(workflowRunsConversationKey(PAIR)).not.toBe(workflowRunsConversationKey(OTHER));
    // A separator that can occur in an id would let these two pairs share a key.
    expect(workflowRunsConversationKey({ agentId: "a", conversationId: "b:c" })).not.toBe(
      workflowRunsConversationKey({ agentId: "a:b", conversationId: "c" }),
    );
  });
});

describe("the seed the reader may dismiss by hand", () => {
  it("starts with nothing dismissed", () => {
    expect(selectDismissedWorkflowRuns(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR)).toEqual([]);
  });

  it("remembers one run dismissed under the pair it was dismissed in", () => {
    const seed = dismissWorkflowRun(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR, "wf-1");

    expect(seed.conversationKey).toBe(workflowRunsConversationKey(PAIR));
    expect(selectDismissedWorkflowRuns(seed, PAIR)).toEqual(["wf-1"]);
  });

  it("is per conversation: another pair inherits none of it", () => {
    const seed = dismissWorkflowRun(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR, "wf-1");

    // A dismissal is one reader's answer about one pane's rows. Carrying it into
    // the next conversation would hide a run the reader never saw.
    expect(selectDismissedWorkflowRuns(seed, OTHER)).toEqual([]);
    expect(selectDismissedWorkflowRuns(seed, null)).toEqual([]);
  });

  it("keeps a repeat dismissal from growing the set", () => {
    const once = dismissWorkflowRun(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR, "wf-1");
    const twice = dismissWorkflowRun(once, PAIR, "wf-1");

    expect(selectDismissedWorkflowRuns(twice, PAIR)).toEqual(["wf-1"]);
    expect(twice).toBe(once);
  });

  it("ignores an empty run id rather than remembering a run it cannot name", () => {
    const seed = dismissWorkflowRun(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR, "");

    expect(seed).toBe(EMPTY_WORKFLOW_RUNS_DISMISSALS);
  });

  it("drops what one conversation dismissed when the page moves to another", () => {
    const first = dismissWorkflowRun(EMPTY_WORKFLOW_RUNS_DISMISSALS, PAIR, "wf-1");
    const moved = dismissWorkflowRun(first, OTHER, "wf-other");

    // One conversation's dismissals are replaced, not merged: a set that
    // accumulated every pair would grow without bound and would report the old
    // conversation's ids under the new one.
    expect(selectDismissedWorkflowRuns(moved, OTHER)).toEqual(["wf-other"]);
    expect(selectDismissedWorkflowRuns(moved, PAIR)).toEqual([]);
  });
});

describe("when the strip has something to say", () => {
  it("says nothing for a reading that lists no run and no earlier run vanished", () => {
    const memory: WorkflowRunsMemory = rememberWorkflowRuns(null, PAIR, viewOf(reading([])));

    expect(hasWorkflowRunNews(viewOf(reading([])), memory)).toBe(false);
  });

  it("says something once a run is listed", () => {
    const view = viewOf(reading([run("wf-1")]));

    expect(hasWorkflowRunNews(view, EMPTY_WORKFLOW_RUNS_MEMORY)).toBe(true);
  });

  it("says nothing without a current reading, even after a disappearance", () => {
    const first = rememberWorkflowRuns(null, PAIR, viewOf(reading([run("wf-1")])));
    const vanished = rememberWorkflowRuns(first, PAIR, viewOf(reading([])));

    // The notice is a claim about what the engine lists now. With no reading for
    // this pair there is nothing that claim could rest on, so the strip draws
    // nothing until the host answers again.
    expect(hasWorkflowRunNews(viewOf(undefined), vanished)).toBe(false);
    expect(hasWorkflowRunNews(viewOf(reading([run("wf-1")], OTHER)), vanished)).toBe(false);
    // The memory survives the gap, so the next reading for this pair still says
    // what happened.
    expect(hasWorkflowRunNews(viewOf(reading([])), vanished)).toBe(true);
  });

  it("carries the window the reading was handed, rather than assuming one", () => {
    const value: WorkflowRunsReading = { ...PAIR, retentionMs: 90_000, runs: [] };
    const view = viewOf(value);

    // The window is the engine's report on the answer this page draws. A page
    // that substituted its own number would state a retention the engine never
    // reported, which is exactly the claim this reading exists to make checkable.
    expect(view.kind === "listed" ? view.reading.retentionMs : null).toBe(90_000);
  });
});

describe("the module is a reading, not an action", () => {
  it("exports no verb that would start, stop or delete a run", () => {
    // A control needs a capability behind it, and the engine offers none of these
    // on this side of the wire. The names themselves are the check: an export
    // that began with one of these words would be the first half of a control.
    const verbs = Object.keys(model).filter((name) =>
      /^(start|stop|cancel|kill|delete|remove|run|abort|resume|retry)/i.test(name),
    );

    expect(verbs).toEqual([]);
  });

  it("exports the reading's vocabulary plus the reader's own dismissal", () => {
    // The one addition to the reading's vocabulary is the reader's dismissal: a
    // view fact folded into a set of ids, with no engine verb behind it. The list
    // stays exact, so a further export is a decision this line makes explicit
    // rather than something that appears on the module unnoticed.
    expect(Object.keys(model).sort()).toEqual(
      [
        "EMPTY_WORKFLOW_RUNS_DISMISSALS",
        "EMPTY_WORKFLOW_RUNS_MEMORY",
        "WORKFLOW_RUNS_MAX_ROWS",
        "WORKFLOW_RUNS_MAX_VANISHED",
        "dismissWorkflowRun",
        "hasWorkflowRunNews",
        "rememberWorkflowRuns",
        "selectConversationWorkflowRuns",
        "selectDismissedWorkflowRuns",
        "workflowRunsConversationKey",
      ].sort(),
    );
  });
});
