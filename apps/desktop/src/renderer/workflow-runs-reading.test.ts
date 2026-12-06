/**
 * The desktop's workflow reading: what it claims, what it draws, what it drops.
 *
 * The loader is driven over a fake preload bridge that answers the two channels a
 * read crosses: the pane-binding claim and the workflow read. The facts under
 * test are the ones the footer depends on -- the claim is this pane's own, a
 * reading for another pair is dropped, a failure is not an empty list, and an
 * empty answer carries the window that explains it.
 */

import { describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";
import { WORKFLOW_RUNS_CHANNEL } from "../shared/channels/workflow.js";
import {
  createWorkflowRunsLoader,
  emptySentenceOf,
  type WorkflowRunsLoad,
  type WorkflowRunsScope,
} from "./workflow-runs-reading.js";

/** The pair the page is drawing. */
const SCOPE: WorkflowRunsScope = { agentId: "agent-a", conversationId: "conversation-a" };

/** The pair another conversation names. */
const OTHER: WorkflowRunsScope = { agentId: "agent-a", conversationId: "conversation-b" };

/** One preload call, as the fake bridge recorded it. */
interface BridgeCall {
  readonly channel: string;
  readonly payload?: unknown;
}

/** One value that resolves when a test says so. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** One run in the crossing's shape. */
const RUN = {
  taskId: "task-1",
  name: "review the change",
  description: "three reviewers over one diff",
  status: "running",
  startedAtMs: 1_700_000_000_000,
  finishedAtMs: null,
  durationMs: 4200,
  agentsTotal: 3,
  agentsDone: 1,
  agentsFailed: 0,
  agentsRunning: 2,
  totalTokens: 1200,
  error: null,
};

/** One successful answer carrying one run. */
function answerWith(runs: readonly unknown[] = [RUN]): Record<string, unknown> {
  return {
    ok: true,
    reading: {
      agentId: "agent-a",
      conversationId: "conversation-a",
      retentionMs: 300_000,
      empty: runs.length === 0,
      runs,
    },
  };
}

/**
 * A fake bridge answering the claim channel and, through `answer`, the read.
 *
 * @param options the claim verdict and the read's answer (a value or a function
 *   of the request that may resolve later)
 */
function fakeBridge(
  options: {
    readonly claim?: "claimed" | "not-ready" | "refused";
    readonly answer?: unknown | ((payload: unknown) => Promise<unknown>);
    readonly throwOnRead?: boolean;
  } = {},
) {
  const calls: BridgeCall[] = [];
  const claim = options.claim ?? "claimed";
  const answer = Object.hasOwn(options, "answer") ? options.answer : answerWith();
  let claims = 0;

  const bridge = {
    async invoke(channel: string, payload?: unknown): Promise<unknown> {
      calls.push({ channel, payload });

      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        const kind =
          typeof payload === "object" && payload !== null
            ? (payload as { readonly kind?: unknown })["kind"]
            : undefined;

        if (kind === "release") return { ok: true };

        if (claim !== "claimed") return { ok: false, reason: claim };

        claims += 1;

        return { ok: true, token: `token-${String(claims)}` };
      }

      if (channel === WORKFLOW_RUNS_CHANNEL) {
        if (options.throwOnRead === true) throw new Error("the bridge rejected");

        return typeof answer === "function" ? answer(payload) : answer;
      }

      throw new Error(`unexpected channel: ${channel}`);
    },
  };

  return { bridge, calls };
}

/** The claim calls the fake bridge recorded. */
function claimCalls(calls: readonly BridgeCall[]): BridgeCall[] {
  return calls.filter((call) => call.channel === BRIDGE_CHANNEL_NAMES.conversationBind);
}

/** The read calls the fake bridge recorded. */
function readCalls(calls: readonly BridgeCall[]): BridgeCall[] {
  return calls.filter((call) => call.channel === WORKFLOW_RUNS_CHANNEL);
}

describe("a successful reading", () => {
  it("claims this pane's own tab and passes the claim, never the pair", async () => {
    const { bridge, calls } = fakeBridge();
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const load = await loader.load(SCOPE);

    expect(load.kind).toBe("reading");

    const claim = claimCalls(calls)[0]?.payload as Record<string, unknown> | undefined;

    // A derived tab id, so this claim never replaces the pane's own binding.
    expect(claim?.["kind"]).toBe("claim");
    expect(claim?.["tabId"]).toBe("instance-1:workflow-runs");
    expect(claim?.["agentId"]).toBe("agent-a");
    expect(claim?.["conversationId"]).toBe("conversation-a");

    // The request carries the claim only: the route builds the scope from it.
    expect(readCalls(calls)[0]?.payload).toEqual({ claim: "token-1" });
  });

  it("maps every run onto the shape the shared section draws", async () => {
    const { bridge } = fakeBridge();
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const load = await loader.load(SCOPE);

    expect(load.reading).toEqual({
      agentId: "agent-a",
      conversationId: "conversation-a",
      // The window travels with the reading, so the page can state it without a
      // second request and without a number of its own.
      retentionMs: 300_000,
      runs: [
        {
          processId: "task-1",
          status: "running",
          description: "three reviewers over one diff",
          startedAtMs: 1_700_000_000_000,
          progress: {
            agentsTotal: 3,
            agentsDone: 1,
            agentsFailed: 0,
            agentsRunning: 2,
            totalTokens: 1200,
          },
        },
      ],
    });
    expect(load.retentionMs).toBe(300_000);
    expect(load.detail).toBeNull();
  });

  it("releases the claim once the read is spent", async () => {
    const { bridge, calls } = fakeBridge();
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    await loader.load(SCOPE);
    // The release is fire-and-forget; one microtask turn is enough for the fake.
    await Promise.resolve();

    const release = claimCalls(calls).at(-1)?.payload as Record<string, unknown> | undefined;

    expect(release?.["kind"]).toBe("release");
    expect(release?.["token"]).toBe("token-1");
  });
});

describe("an empty window", () => {
  it("carries the empty reading and the window that travels with it", async () => {
    const { bridge } = fakeBridge({ answer: answerWith([]) });
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const load = await loader.load(SCOPE);

    expect(load.kind).toBe("empty");
    // The empty reading still travels: a run the previous reading listed and
    // this one does not is reported as no longer listed.
    expect(load.reading?.runs).toEqual([]);
    // ...and it carries the window, which the maintenance command's output states.
    expect(load.reading?.retentionMs).toBe(300_000);
    expect(load.retentionMs).toBe(300_000);
    // No sentence: the strip draws nothing at all for an empty list, so a detail
    // here would be a string no surface could show.
    expect(load.detail).toBeNull();
  });

  it("states the window in seconds when the engine did not use whole minutes", () => {
    expect(emptySentenceOf(90_000)).toBe(
      "the engine lists no runs for this conversation; finished runs are kept for 90 seconds after they finish",
    );
    expect(emptySentenceOf(null)).toBe("the engine lists no runs for this conversation");
  });
});

describe("a failure is never an empty list", () => {
  it("keeps the engine's sentence and hands the page nothing to draw", async () => {
    const { bridge } = fakeBridge({
      answer: {
        ok: false,
        code: "refused",
        detail: "the workflow registry is unavailable right now",
        engineText: "the workflow registry is unavailable right now",
      },
    });
    const codes: string[] = [];
    const loader = createWorkflowRunsLoader({
      invoke: bridge.invoke,
      tabId: "instance-1",
      log: (code) => codes.push(code),
    });

    const load = await loader.load(SCOPE);

    expect(load.kind).toBe("failed");
    expect(load.reading).toBeNull();
    expect(load.detail).toBe("the workflow registry is unavailable right now");
    // The failure's sentence is what the page draws; the shell log keeps the code
    // and never the text, so a diagnostic sink cannot leak engine prose.
    expect(codes).toContain("workflowRuns.failed");
    expect(codes.join(" ")).not.toContain("registry is unavailable");
  });

  it("answers a rejected bridge as a stated failure, not as no runs", async () => {
    const { bridge } = fakeBridge({ throwOnRead: true });
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const load = await loader.load(SCOPE);

    expect(load.kind).toBe("failed");
    expect(load.reading).toBeNull();
    expect(load.detail).not.toBe("");
  });

  it("answers an unreadable answer as a stated failure", async () => {
    for (const answer of [
      undefined,
      null,
      "answer",
      { ok: true },
      { ok: false, code: "made-up" },
    ]) {
      const { bridge } = fakeBridge({ answer });
      const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

      const load = await loader.load(SCOPE);

      expect(load.kind).toBe("failed");
      expect(load.reading).toBeNull();
    }
  });

  it("states a claim the pane could not obtain, and asks for nothing", async () => {
    for (const claim of ["not-ready", "refused"] as const) {
      const { bridge, calls } = fakeBridge({ claim });
      const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

      const load = await loader.load(SCOPE);

      expect(load.kind).toBe("failed");
      expect(load.reading).toBeNull();
      expect(load.detail).toContain("no verified claim");
      expect(readCalls(calls)).toHaveLength(0);
    }
  });
});

describe("a reading that is not this page's", () => {
  it("drops an answer stamped with another pair", async () => {
    const { bridge } = fakeBridge({
      answer: {
        ok: true,
        reading: {
          agentId: "agent-a",
          conversationId: "conversation-b",
          retentionMs: 300_000,
          empty: false,
          runs: [RUN],
        },
      },
    });
    const codes: string[] = [];
    const loader = createWorkflowRunsLoader({
      invoke: bridge.invoke,
      tabId: "instance-1",
      log: (code) => codes.push(code),
    });

    const load = await loader.load(SCOPE);

    expect(load.kind).toBe("dropped");
    expect(load.reading).toBeNull();
    expect(codes).toContain("workflowRuns.otherPair");
  });

  it("drops the first answer when the pair changed while it was in flight", async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();

    const { bridge } = fakeBridge({
      // Keyed on the claim the request presents, so the assertion does not depend
      // on which read reached the bridge first.
      answer: (payload: unknown) => {
        const claim = (payload as { readonly claim?: unknown }).claim;

        return claim === "token-1" ? first.promise : second.promise;
      },
    });
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const before = loader.load(SCOPE);
    // The page moved while the first read was waiting for its answer.
    const after = loader.load(OTHER);

    first.settle(answerWith());
    const late: WorkflowRunsLoad = await before;

    expect(late.kind).toBe("dropped");
    expect(late.reading).toBeNull();

    second.settle({
      ok: true,
      reading: {
        agentId: "agent-a",
        conversationId: "conversation-b",
        retentionMs: 300_000,
        empty: false,
        runs: [{ ...RUN, taskId: "task-other" }],
      },
    });

    const current: WorkflowRunsLoad = await after;

    expect(current.kind).toBe("reading");
    expect(current.reading?.conversationId).toBe("conversation-b");
    expect(current.reading?.runs[0]?.processId).toBe("task-other");
  });

  it("drops an answer that arrives after the page cancelled the read", async () => {
    const pending = deferred<unknown>();
    const { bridge } = fakeBridge({ answer: () => pending.promise });
    const loader = createWorkflowRunsLoader({ invoke: bridge.invoke, tabId: "instance-1" });

    const load = loader.load(SCOPE);

    loader.cancel();
    pending.settle(answerWith());

    expect((await load).kind).toBe("dropped");
  });
});
