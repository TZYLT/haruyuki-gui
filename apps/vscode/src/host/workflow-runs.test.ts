/**
 * The panel's workflow-run channel: whose runs it answers, and what it drops.
 *
 * The channel is pure message handling over an injected binding, generation and
 * read, so every case drives those three. The facts under test are the ones the
 * page depends on: the pair comes from the host's own binding, an answer that
 * outlived its binding or activation is not posted, and a failure is never an
 * empty reading.
 */

import { describe, expect, it } from "vitest";

import {
  CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND,
  CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND,
  createWorkflowRunsChannel,
  type WorkflowRunsAnswer,
  type WorkflowRunsReadingView,
} from "./workflow-runs.js";
import type {
  WorkflowExecutionsOutcomeLike,
  WorkflowRunReadingLike,
  WorkflowRunsScope,
} from "./workflow-runs-read.js";

/** One deferred value a test resolves by hand. */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined;
  const promise = new Promise<T>((resolve) => {
    settle = resolve;
  });

  return { promise, settle };
}

/** One run, as the core reading carries it. */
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

/** A reading with the runs given, which a test may make deliberately malformed. */
function readingOf(runs: readonly unknown[] = [RUN]): WorkflowExecutionsOutcomeLike {
  return {
    ok: true,
    value: {
      runs: runs as unknown as readonly WorkflowRunReadingLike[],
      retentionMs: 300_000,
      empty: runs.length === 0,
    },
  };
}

/** One request frame. */
function request(requestId = "request-1"): Record<string, unknown> {
  return { kind: CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND, requestId };
}

/**
 * A channel over one binding cell, a generation cell and a fake read.
 */
function harness(
  options: {
    readonly binding?: { readonly agentId: string; readonly conversationId: string } | null;
    readonly generation?: number;
    readonly outcome?: WorkflowExecutionsOutcomeLike;
    readonly read?: (scope: WorkflowRunsScope) => Promise<WorkflowExecutionsOutcomeLike>;
  } = {},
) {
  const posts: WorkflowRunsAnswer[] = [];
  const calls: WorkflowRunsScope[] = [];
  let binding =
    options.binding === undefined
      ? { agentId: "agent-a", conversationId: "conversation-a" }
      : options.binding;
  let generation = options.generation ?? 1;

  const channel = createWorkflowRunsChannel({
    binding: () => binding,
    generation: () => generation,
    read: {
      read: (scope) => {
        calls.push(scope);

        return options.read === undefined
          ? Promise.resolve(options.outcome ?? readingOf())
          : options.read(scope);
      },
    },
    post: (message) => posts.push(message),
  });

  return {
    channel,
    calls,
    posts,
    setBinding(next: typeof binding): void {
      binding = next;
    },
    bumpGeneration(): void {
      generation += 1;
    },
  };
}

/** @param answer one posted answer @returns its reading, when it carried one */
function readingOfAnswer(answer: WorkflowRunsAnswer | undefined): WorkflowRunsReadingView | null {
  return answer !== undefined && answer.ok ? answer.reading : null;
}

describe("the panel's workflow-run channel", () => {
  it("pins the two message kinds the page spells separately", () => {
    // The webview module spells these too, because the shell publishes no shared
    // module for this family yet. These assertions are the half that fails when
    // one side changes alone.
    expect(CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND).toBe("conversation.workflow-runs.request");
    expect(CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND).toBe("conversation.workflow-runs.answer");
  });

  it("reads the host's confirmed pair, never a pair the document named", async () => {
    const harnessed = harness();

    // A document that tries to name a pair is answered from the binding anyway:
    // the extra members are not read.
    harnessed.channel.receive({
      ...request("request-1"),
      agentId: "agent-b",
      conversationId: "conversation-b",
    });

    await Promise.resolve();
    await Promise.resolve();

    expect(harnessed.calls).toEqual([{ agentId: "agent-a", conversationId: "conversation-a" }]);

    const answer = harnessed.posts[0];

    expect(answer?.kind).toBe(CONVERSATION_WORKFLOW_RUNS_ANSWER_KIND);
    expect(answer?.requestId).toBe("request-1");
    expect(readingOfAnswer(answer)?.agentId).toBe("agent-a");
    expect(readingOfAnswer(answer)?.conversationId).toBe("conversation-a");
    expect(readingOfAnswer(answer)?.runs).toEqual([RUN]);
    expect(readingOfAnswer(answer)?.retentionMs).toBe(300_000);
  });

  it("answers a document with no confirmed conversation instead of reading one", async () => {
    const harnessed = harness({ binding: null });

    harnessed.channel.receive(request());

    await Promise.resolve();

    const answer = harnessed.posts[0];

    expect(answer?.ok).toBe(false);
    if (answer === undefined || answer.ok) return;
    expect(answer.code).toBe("not-claimed");
    expect(harnessed.calls).toHaveLength(0);
  });

  it("drops an answer whose pair moved while the read was in flight", async () => {
    const pending = deferred<WorkflowExecutionsOutcomeLike>();
    const harnessed = harness({ read: () => pending.promise });

    harnessed.channel.receive(request());
    await Promise.resolve();

    harnessed.setBinding({ agentId: "agent-a", conversationId: "conversation-b" });
    pending.settle(readingOf());
    await Promise.resolve();
    await Promise.resolve();

    expect(harnessed.posts).toHaveLength(0);
  });

  it("drops an answer whose activation moved while the read was in flight", async () => {
    const pending = deferred<WorkflowExecutionsOutcomeLike>();
    const harnessed = harness({ read: () => pending.promise });

    harnessed.channel.receive(request());
    await Promise.resolve();

    harnessed.bumpGeneration();
    pending.settle(readingOf());
    await Promise.resolve();
    await Promise.resolve();

    expect(harnessed.posts).toHaveLength(0);
  });

  it("drops an answer that arrives after the document was disposed", async () => {
    const pending = deferred<WorkflowExecutionsOutcomeLike>();
    const harnessed = harness({ read: () => pending.promise });

    harnessed.channel.receive(request());
    await Promise.resolve();

    harnessed.channel.dispose();
    pending.settle(readingOf());
    await Promise.resolve();
    await Promise.resolve();

    expect(harnessed.posts).toHaveLength(0);
  });

  it("keeps the engine's refusal sentence and never answers it as a reading", async () => {
    const harnessed = harness({
      outcome: {
        ok: false,
        failure: {
          code: "refused",
          message: "the workflow registry is unavailable right now",
          engineText: "the workflow registry is unavailable right now",
        },
      },
    });

    harnessed.channel.receive(request());

    await Promise.resolve();
    await Promise.resolve();

    const answer = harnessed.posts[0];

    expect(answer?.ok).toBe(false);
    if (answer === undefined || answer.ok) return;
    expect(answer.code).toBe("refused");
    expect(answer.detail).toBe("the workflow registry is unavailable right now");
    expect(answer.engineText).toBe("the workflow registry is unavailable right now");
  });

  it("answers an empty successful read as an empty reading, not a failure", async () => {
    const harnessed = harness({ outcome: readingOf([]) });

    harnessed.channel.receive(request());

    await Promise.resolve();
    await Promise.resolve();

    const reading = readingOfAnswer(harnessed.posts[0]);

    expect(reading?.runs).toEqual([]);
    expect(reading?.empty).toBe(true);
    expect(reading?.retentionMs).toBe(300_000);
  });

  it("classifies each engine client code into the page's code", async () => {
    const cases: readonly [string, string][] = [
      ["invalid-request", "invalid-request"],
      ["unreadable-answer", "unreadable-answer"],
      ["REJECTED", "refused"],
      ["TIMEOUT", "timeout"],
      ["UNKNOWN_COMMAND", "unsupported"],
      ["MALFORMED_RESPONSE", "malformed-reply"],
      ["NOT_CONNECTED", "unavailable"],
      ["SEND_FAILED", "unavailable"],
      ["AUTH_FAILED", "unavailable"],
    ];

    for (const [coreCode, expected] of cases) {
      const harnessed = harness({
        outcome: {
          ok: false,
          failure: { code: coreCode, message: "a sentence", engineText: null },
        },
      });

      harnessed.channel.receive(request());

      await Promise.resolve();
      await Promise.resolve();

      const answer = harnessed.posts[0];

      expect(answer?.ok).toBe(false);
      if (answer === undefined || answer.ok) continue;
      expect(answer.code).toBe(expected);
    }
  });

  it("answers a read that throws instead of leaving the page waiting", async () => {
    const harnessed = harness({
      read: async () => {
        throw new Error("the route exploded");
      },
    });

    harnessed.channel.receive(request());

    await Promise.resolve();
    await Promise.resolve();

    const answer = harnessed.posts[0];

    expect(answer?.ok).toBe(false);
    if (answer === undefined || answer.ok) return;
    expect(answer.code).toBe("unavailable");
    expect(answer.detail).not.toContain("exploded");
  });

  it("refuses a reading whose run cannot be carried whole", async () => {
    const harnessed = harness({
      outcome: readingOf([{ ...RUN, totalTokens: "many" }]),
    });

    harnessed.channel.receive(request());

    await Promise.resolve();
    await Promise.resolve();

    const answer = harnessed.posts[0];

    expect(answer?.ok).toBe(false);
    if (answer === undefined || answer.ok) return;
    expect(answer.code).toBe("unreadable-answer");
  });

  it("ignores another family's message and its own family's unusable id", async () => {
    const harnessed = harness();

    harnessed.channel.receive({ kind: "page.open", pageId: "conversation" });
    harnessed.channel.receive({ kind: CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND });
    harnessed.channel.receive({ kind: CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND, requestId: "" });
    harnessed.channel.receive({ kind: CONVERSATION_WORKFLOW_RUNS_REQUEST_KIND, requestId: 7 });
    harnessed.channel.receive("a string");
    harnessed.channel.receive(null);

    await Promise.resolve();

    expect(harnessed.calls).toHaveLength(0);
    expect(harnessed.posts).toHaveLength(0);
  });
});
