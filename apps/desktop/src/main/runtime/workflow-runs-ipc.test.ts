/**
 * The workflow-run route: whose runs one read returns, and what a failure is.
 *
 * The route is pure bookkeeping over four ports, so every case here drives those
 * ports directly. The facts under test are the ones the section depends on: the
 * read is scoped by the claim and never by the request, the reading carries the
 * pair it was read for, and a failed read is never answered as an empty reading.
 */

import { describe, expect, it } from "vitest";

import type { WorkflowRunsReply } from "../../shared/channels/workflow.js";
import {
  registerWorkflowRunsIpc,
  type WorkflowExecutionsOutcomeLike,
  type WorkflowRunsIpcMain,
  type WorkflowRunsScope,
} from "./workflow-runs-ipc.js";

/** One live claim: the token, the window and generation it was issued to. */
interface Claim {
  readonly token: string;
  readonly senderKey: string;
  readonly generation: number;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The ports a test drives the route through. */
function harness(
  options: {
    readonly claims?: readonly Claim[];
    readonly outcome?: WorkflowExecutionsOutcomeLike;
    readonly read?: (scope: WorkflowRunsScope) => Promise<WorkflowExecutionsOutcomeLike>;
  } = {},
) {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();
  const removed: string[] = [];
  const calls: WorkflowRunsScope[] = [];
  const claims = options.claims ?? [];
  const outcome: WorkflowExecutionsOutcomeLike = options.outcome ?? {
    ok: true,
    value: { runs: [], retentionMs: 300_000, empty: true },
  };

  const ipc: WorkflowRunsIpcMain = {
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      removed.push(channel);
      handlers.delete(channel);
    },
  };

  const bindings = {
    resolve(senderKey: string, generation: number, token: string) {
      const claim = claims.find(
        (candidate) =>
          candidate.token === token &&
          candidate.senderKey === senderKey &&
          candidate.generation === generation,
      );

      return claim === undefined
        ? null
        : { agentId: claim.agentId, conversationId: claim.conversationId };
    },
  };

  const ledger = {
    keyOf(sender: unknown) {
      const value =
        typeof sender === "object" && sender !== null
          ? (sender as { readonly id?: unknown })["id"]
          : undefined;

      return typeof value === "string" ? value : null;
    },
    generationOf(sender: unknown) {
      const value =
        typeof sender === "object" && sender !== null
          ? (sender as { readonly generation?: unknown })["generation"]
          : undefined;

      return typeof value === "number" ? value : 0;
    },
  };

  const dispose = registerWorkflowRunsIpc({
    ipc,
    bindings,
    ledger,
    read: {
      read: (scope) => {
        calls.push(scope);

        return options.read === undefined ? Promise.resolve(outcome) : options.read(scope);
      },
    },
  });

  /** Invoke the registered handler the way `ipcMain` would. */
  async function invoke(
    request: unknown,
    sender: unknown = { id: "window-1", generation: 7 },
  ): Promise<WorkflowRunsReply> {
    const handler = handlers.get("bridge:control.workflow.runs");

    if (handler === undefined) throw new Error("the route registered no handler");

    return (await handler({ sender }, request)) as WorkflowRunsReply;
  }

  return { calls, dispose, handlers, invoke, removed };
}

/** One claim on the pair the section is drawing. */
const CLAIM: Claim = {
  token: "claim-a",
  senderKey: "window-1",
  generation: 7,
  agentId: "agent-a",
  conversationId: "conversation-a",
};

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

describe("the workflow-run route", () => {
  it("registers one handler and removes it on dispose", () => {
    const { handlers, removed, dispose } = harness();

    expect([...handlers.keys()]).toEqual(["bridge:control.workflow.runs"]);

    dispose();

    expect(removed).toEqual(["bridge:control.workflow.runs"]);
    expect(handlers.size).toBe(0);

    // A second dispose is a no-op rather than a second removal.
    dispose();
    expect(removed).toHaveLength(1);
  });

  it("reads the claim's pair and stamps the reading with it", async () => {
    const { calls, invoke } = harness({
      claims: [CLAIM],
      outcome: { ok: true, value: { runs: [RUN], retentionMs: 300_000, empty: false } },
    });

    const reply = await invoke({ claim: "claim-a" });

    expect(calls).toEqual([{ agentId: "agent-a", conversationId: "conversation-a" }]);
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading.agentId).toBe("agent-a");
    expect(reply.reading.conversationId).toBe("conversation-a");
    expect(reply.reading.retentionMs).toBe(300_000);
    expect(reply.reading.empty).toBe(false);
    // The projection carries exactly the members the section draws.
    expect(reply.reading.runs).toEqual([RUN]);
  });

  it("never reads another pane's conversation", async () => {
    const other: Claim = {
      token: "claim-b",
      senderKey: "window-2",
      generation: 3,
      agentId: "agent-b",
      conversationId: "conversation-b",
    };
    const { calls, invoke } = harness({
      claims: [CLAIM, other],
      read: async (scope) => ({
        ok: true,
        value: {
          runs: [{ ...RUN, taskId: `task-${scope.conversationId}` }],
          retentionMs: 300_000,
          empty: false,
        },
      }),
    });

    const first = await invoke({ claim: "claim-a" }, { id: "window-1", generation: 7 });
    const second = await invoke({ claim: "claim-b" }, { id: "window-2", generation: 3 });

    expect(calls).toEqual([
      { agentId: "agent-a", conversationId: "conversation-a" },
      { agentId: "agent-b", conversationId: "conversation-b" },
    ]);

    expect(first.ok && first.reading.runs[0]?.taskId).toBe("task-conversation-a");
    expect(second.ok && second.reading.runs[0]?.taskId).toBe("task-conversation-b");

    // A claim presented by the window it was not issued to resolves to nothing,
    // so the route refuses instead of reading whichever pair it can find.
    const crossed = await invoke({ claim: "claim-b" }, { id: "window-1", generation: 7 });

    expect(crossed.ok).toBe(false);
    if (crossed.ok) return;
    expect(crossed.code).toBe("not-claimed");
    expect(calls).toHaveLength(2);
  });

  it("answers an empty successful reading as a reading, not as a failure", async () => {
    const { invoke } = harness({
      claims: [CLAIM],
      outcome: { ok: true, value: { runs: [], retentionMs: 300_000, empty: true } },
    });

    const reply = await invoke({ claim: "claim-a" });

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading.runs).toEqual([]);
    expect(reply.reading.empty).toBe(true);
    // The window is what lets the reader explain the empty list.
    expect(reply.reading.retentionMs).toBe(300_000);
  });

  it("keeps the engine's refusal sentence and never answers it as a reading", async () => {
    const { invoke } = harness({
      claims: [CLAIM],
      outcome: {
        ok: false,
        failure: {
          code: "refused",
          message: "the workflow registry is unavailable right now",
          engineText: "the workflow registry is unavailable right now",
        },
      },
    });

    const reply = await invoke({ claim: "claim-a" });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;

    expect(reply.code).toBe("refused");
    expect(reply.detail).toBe("the workflow registry is unavailable right now");
    expect(reply.engineText).toBe("the workflow registry is unavailable right now");
    expect("reading" in reply).toBe(false);
  });

  it("classifies the engine client's codes into the crossing's own", async () => {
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
      const { invoke } = harness({
        claims: [CLAIM],
        outcome: {
          ok: false,
          failure: { code: coreCode, message: "a sentence", engineText: null },
        },
      });

      const reply = await invoke({ claim: "claim-a" });

      expect(reply.ok).toBe(false);
      if (reply.ok) continue;
      expect(reply.code).toBe(expected);
    }
  });

  it("refuses a request with no usable claim, and reads nothing", async () => {
    for (const request of [undefined, null, "claim-a", [], {}, { claim: "" }, { claim: 7 }]) {
      const { calls, invoke } = harness({ claims: [CLAIM] });

      const reply = await invoke(request);

      expect(reply.ok).toBe(false);
      if (reply.ok) continue;
      expect(reply.code).toBe("invalid-request");
      expect(calls).toHaveLength(0);
    }
  });

  it("refuses a claim this window and generation do not hold, and reads nothing", async () => {
    for (const sender of [
      { id: "window-2", generation: 7 },
      { id: "window-1", generation: 8 },
      { id: undefined, generation: 7 },
      null,
    ]) {
      const { calls, invoke } = harness({ claims: [CLAIM] });

      const reply = await invoke({ claim: "claim-a" }, sender);

      expect(reply.ok).toBe(false);
      if (reply.ok) continue;
      expect(reply.code).toBe("not-claimed");
      expect(calls).toHaveLength(0);
    }
  });

  it("answers a read that throws instead of leaving the page waiting", async () => {
    const { invoke } = harness({
      claims: [CLAIM],
      read: async () => {
        throw new Error("the port exploded");
      },
    });

    const reply = await invoke({ claim: "claim-a" });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.code).toBe("unavailable");
    expect(reply.detail).not.toContain("exploded");
  });

  it("refuses a reading whose run cannot be carried whole", async () => {
    const { invoke } = harness({
      claims: [CLAIM],
      outcome: {
        ok: true,
        value: {
          runs: [{ ...RUN, totalTokens: "many" } as unknown as typeof RUN],
          retentionMs: 300_000,
          empty: false,
        },
      },
    });

    const reply = await invoke({ claim: "claim-a" });

    expect(reply.ok).toBe(false);
    if (reply.ok) return;
    expect(reply.code).toBe("unreadable-answer");
  });
});
