/**
 * The concurrent-work page's host direction.
 *
 * The panel's own suite proves what the shared body draws from an injection; it
 * can prove nothing about who produced that injection. This suite covers the
 * half that talks to the child: the three subscriptions the readings come from,
 * the one command the page may send, the read-only transcript route, and the
 * engine's reason a queued row left. The claims below are the ones a screenshot
 * cannot show:
 *
 * - a read is answered from the values the child already pushed, and a movement
 *   nobody asked for is posted as an update under the pair it belongs to;
 * - a removal names the engine's capability with the page's own pair, and maps
 *   the three reply shapes onto the page's three arms;
 * - a departure for another conversation is not forwarded;
 * - an answer for a pair the panel has left is dropped rather than painted.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreFrame } from "../../core/ipc.js";
import { QUEUE_DEPARTURES_SELECTOR } from "../../shared/queue-departures.js";
import {
  createConcurrencyPageLink,
  type ConcurrencyPageLink,
  type ConcurrencyPageLinkDeps,
} from "../concurrency-page-link.js";
import type { TrustedBinding } from "../command-path.js";

/** The pair the host confirms in the ordinary case. */
const PAIR: TrustedBinding = { agentId: "agent-a", conversationId: "default" };

/** The pair a re-bind moves the panel to. */
const OTHER: TrustedBinding = { agentId: "agent-b", conversationId: "other" };

/** One control frame's JSON text, as the child sends it. */
function viewFrame(
  instanceId: string,
  selector: string,
  value: unknown,
  params: Record<string, unknown> = { conversationId: PAIR.conversationId },
): string {
  return JSON.stringify({
    v: 1,
    ch: "control",
    seq: 0,
    t: "session.view",
    reqId: instanceId,
    body: { instanceId, selector, params, revision: 1, epoch: 1, value },
  });
}

/** One harness over the link and the four seams it was built from. */
interface Harness {
  readonly link: ConcurrencyPageLink;
  /** Every message posted to the panel, in order. */
  readonly posted: Record<string, unknown>[];
  /** Every session request text sent to the child, in order. */
  readonly requests: string[];
  /** Every command sent to the child, in order. */
  readonly calls: CommandCall[];
  /** Deliver one frame from the child. */
  deliver(payload: string): void;
  /** Move the pair the host would report. */
  bind(next: TrustedBinding | null): void;
  /** Report one child phase, as the window's status listener would. */
  phase(next: string): void;
  /** The last posted message of one kind. */
  last(kind: string): Record<string, unknown> | undefined;
}

/**
 * Build one link over fake seams.
 *
 * @param reply what the command route answers; defaults to a refusal
 * @param binding the first pair the host reports
 * @returns the harness a case drives
 */
function harness(
  reply: (call: CommandCall) => Promise<CommandReply> = async () => ({
    ok: false,
    code: "REJECTED",
    detail: "the engine refused",
  }),
  binding: TrustedBinding | null = PAIR,
): Harness {
  const posted: Record<string, unknown>[] = [];
  const requests: string[] = [];
  const calls: CommandCall[] = [];
  const listeners = new Set<(frame: CoreFrame) => void>();
  const statusListeners = new Set<(status: { readonly phase: string }) => void>();

  let current: TrustedBinding | null = binding;

  const deps: ConcurrencyPageLinkDeps = {
    post: (message) => {
      posted.push(message as Record<string, unknown>);
    },
    invoke: async (call) => {
      calls.push(call);

      return reply(call);
    },
    binding: () => current,
    sessionRequest: (payload) => {
      requests.push(payload);

      return true;
    },
    frames: {
      onFrame: (listener) => {
        listeners.add(listener);

        return () => {
          listeners.delete(listener);
        };
      },
    },
    onStatus: (listener) => {
      statusListeners.add(listener);

      return () => {
        statusListeners.delete(listener);
      };
    },
    log: () => undefined,
  };

  return {
    link: createConcurrencyPageLink(deps),
    posted,
    requests,
    calls,
    deliver(payload) {
      for (const listener of [...listeners]) {
        listener({ kind: "frame", channel: "control", payload });
      }
    },
    bind(next) {
      current = next;
    },
    phase(next) {
      for (const listener of [...statusListeners]) {
        listener({ phase: next });
      }
    },
    last(kind) {
      return [...posted].reverse().find((message) => message["kind"] === kind);
    },
  };
}

/** @param harness one harness @returns the subscription requests it sent */
function subscriptions(
  harness: Harness,
): { instanceId: string; selector: string; conversationId: unknown }[] {
  return harness.requests
    .map(
      (text) =>
        JSON.parse(text) as {
          t: string;
          body: { instanceId: string; selector: string; params: { conversationId: unknown } };
        },
    )
    .filter((frame) => frame.t === "session.subscribe")
    .map((frame) => ({
      instanceId: frame.body.instanceId,
      selector: frame.body.selector,
      conversationId: frame.body.params.conversationId,
    }));
}

/** The ready queue the child's `entity.queue` value carries. */
const QUEUE_VALUE = {
  conversationId: PAIR.conversationId,
  items: [{ id: "q-1", content: "One more question" }],
  count: 1,
};

/** The flat run list the child's `entity.subagents` value carries. */
const RUNS_VALUE = [
  {
    subagentId: "run-1",
    parentAgentId: "agent-a",
    conversationId: "sub-conversation",
    type: "General-purpose",
    description: "Audit the tests",
    status: "running",
    totalTokens: 12,
    durationMs: 900,
    error: null,
  },
];

/** The nested view the child's `view.subagentTree` value carries. */
const TREE_VALUE = [
  {
    subagentId: "run-1",
    status: "running",
    children: [],
    totalTokens: 12,
    durationMs: 900,
    error: null,
  },
];

describe("createConcurrencyPageLink", () => {
  it("subscribes the three selectors of the pair it draws, once", () => {
    const test = harness();

    test.link.receive({ kind: "concurrency.page.request", requestId: "r-1", action: "read" });
    test.link.receive({ kind: "concurrency.page.request", requestId: "r-2", action: "read" });

    expect(subscriptions(test)).toEqual([
      {
        instanceId: "concurrency-page:queue",
        selector: "entity.queue",
        conversationId: PAIR.conversationId,
      },
      {
        instanceId: "concurrency-page:runs",
        selector: "entity.subagents",
        conversationId: PAIR.conversationId,
      },
      {
        instanceId: "concurrency-page:tree",
        selector: "view.subagentTree",
        conversationId: PAIR.conversationId,
      },
    ]);
  });

  it("answers a read with the two readings, and posts a movement nobody asked for", () => {
    const test = harness();

    test.link.receive({ kind: "concurrency.page.request", requestId: "r-1", action: "read" });

    const first = test.last("concurrency.page.answer");

    expect(first?.["requestId"]).toBe("r-1");
    expect(first?.["result"]).toEqual({
      ok: true,
      value: {
        state: "readings",
        readings: { queue: { kind: "loading" }, subagents: { kind: "loading" } },
      },
    });

    test.deliver(viewFrame("concurrency-page:queue", "entity.queue", QUEUE_VALUE));
    test.deliver(viewFrame("concurrency-page:runs", "entity.subagents", RUNS_VALUE));
    test.deliver(viewFrame("concurrency-page:tree", "view.subagentTree", TREE_VALUE));

    const update = test.last("concurrency.page.update");

    expect(update?.["binding"]).toEqual({ ...PAIR });
    expect(update?.["readings"]).toEqual({
      queue: {
        kind: "ready",
        turns: [{ itemId: "q-1", text: "One more question", paused: false }],
      },
      subagents: {
        kind: "ready",
        runs: [
          {
            subagentId: "run-1",
            label: "Audit the tests",
            status: "running",
            depth: 0,
            totalTokens: 12,
            durationMs: 900,
            error: null,
          },
        ],
      },
    });

    test.link.receive({ kind: "concurrency.page.request", requestId: "r-2", action: "read" });

    expect(test.last("concurrency.page.answer")?.["result"]).toEqual({
      ok: true,
      value: {
        state: "readings",
        readings: {
          queue: {
            kind: "ready",
            turns: [{ itemId: "q-1", text: "One more question", paused: false }],
          },
          subagents: {
            kind: "ready",
            runs: [
              {
                subagentId: "run-1",
                label: "Audit the tests",
                status: "running",
                depth: 0,
                totalTokens: 12,
                durationMs: 900,
                error: null,
              },
            ],
          },
        },
      },
    });
  });

  it("removes one row through the engine's capability and the page's own pair", async () => {
    const test = harness(async () => ({
      ok: true,
      completion: "answered",
      data: { success: true, item_id: "q-1" },
    }));

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.calls).toEqual([
      {
        capability: "queue.remove",
        body: { item_id: "q-1" },
        runtime: { agent_id: PAIR.agentId, conversation_id: PAIR.conversationId },
      },
    ]);
    expect(test.last("concurrency.page.answer")?.["result"]).toEqual({
      ok: true,
      value: { state: "removal", removed: true },
    });
  });

  it("reads the engine's refusal as a failure, never as a removal", async () => {
    const test = harness(async () => ({
      ok: false,
      code: "REJECTED",
      detail: "the engine refused the removal",
      engineText: "queue item is not removable",
    }));

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.last("concurrency.page.answer")?.["result"]).toEqual({
      ok: false,
      failure: {
        kind: "engine",
        message: "the engine refused the removal",
        engineText: "queue item is not removable",
      },
    });
  });

  it("reports the engine's own `success: false` as already gone", async () => {
    const test = harness(async () => ({
      ok: true,
      completion: "answered",
      data: { success: false },
    }));

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.last("concurrency.page.answer")?.["result"]).toEqual({
      ok: true,
      value: { state: "removal", removed: false },
    });
  });

  it("reports a receipt this build cannot read as malformed, not as absent", async () => {
    const test = harness(async () => ({ ok: true, completion: "answered", data: { item_id: "" } }));

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.last("concurrency.page.answer")?.["result"]).toMatchObject({
      ok: false,
      failure: { kind: "malformed" },
    });
  });

  it("forwards a departure of the conversation it draws, and not another's", () => {
    const test = harness();

    test.deliver(
      viewFrame(
        "queue-departures",
        QUEUE_DEPARTURES_SELECTOR,
        {
          conversationId: OTHER.conversationId,
          departures: [{ itemId: "q-9", disposition: "cancelled" }],
        },
        { conversationId: OTHER.conversationId },
      ),
    );

    expect(test.last("concurrency.page.departures")).toBeUndefined();

    test.deliver(
      viewFrame(
        "queue-departures",
        QUEUE_DEPARTURES_SELECTOR,
        {
          conversationId: PAIR.conversationId,
          departures: [{ itemId: "q-1", disposition: "dequeued" }],
        },
        { conversationId: PAIR.conversationId },
      ),
    );

    expect(test.last("concurrency.page.departures")).toEqual({
      kind: "concurrency.page.departures",
      conversationId: PAIR.conversationId,
      departures: [{ itemId: "q-1", disposition: "dequeued" }],
    });
  });

  it("drops an answer for a pair the panel has left, and says what it shows now", async () => {
    /** The answer the remove call is waiting for, held until the pair moves. */
    const pending: { settle: ((reply: CommandReply) => void) | null } = { settle: null };

    const test = harness(
      () =>
        new Promise<CommandReply>((resolve) => {
          pending.settle = resolve;
        }),
    );

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    test.bind(OTHER);
    pending.settle?.({ ok: true, completion: "answered", data: { success: true, item_id: "q-1" } });

    // The construction announcement is the first binding; the dropped answer is
    // what makes the link state the pair it shows now.
    await vi.waitFor(() =>
      expect(
        test.posted.filter((message) => message["kind"] === "concurrency.page.binding"),
      ).toHaveLength(2),
    );

    expect(test.posted.filter((message) => message["kind"] === "concurrency.page.answer")).toEqual(
      [],
    );
    expect(test.last("concurrency.page.binding")).toEqual({
      kind: "concurrency.page.binding",
      binding: { ...OTHER },
    });
  });

  it("refuses a removal before the host has a confirmed conversation", () => {
    const test = harness(undefined, null);

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "remove",
      itemId: "q-1",
    });

    expect(test.calls).toEqual([]);
    expect(test.last("concurrency.page.answer")).toMatchObject({
      requestId: "r-1",
      binding: null,
      result: { ok: false, failure: { kind: "refused" } },
    });
  });

  it("answers a transcript request for a run with no conversation of its own", async () => {
    const test = harness(async () => ({
      ok: true,
      completion: "answered",
      data: { success: true, item_id: "q-1" },
    }));

    test.deliver(
      viewFrame("concurrency-page:runs", "entity.subagents", [
        { ...RUNS_VALUE[0], conversationId: null, parentAgentId: null },
      ]),
    );

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "transcript",
      subagentId: "run-1",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.last("concurrency.page.answer")?.["result"]).toEqual({
      ok: true,
      value: {
        state: "transcript",
        transcript: {
          ok: false,
          failure: {
            kind: "refused",
            message: "the run recorded no conversation of its own to read",
            engineText: null,
          },
        },
      },
    });
    // Nothing was read: the pair a transcript would need is the one fact missing.
    expect(test.calls).toEqual([]);
  });

  it("refuses a transcript for a run it is not listing", async () => {
    const test = harness();

    test.link.receive({
      kind: "concurrency.page.request",
      requestId: "r-1",
      action: "transcript",
      subagentId: "run-gone",
    });

    await vi.waitFor(() => expect(test.last("concurrency.page.answer")).toBeDefined());

    expect(test.last("concurrency.page.answer")?.["result"]).toMatchObject({
      ok: false,
      failure: { kind: "refused" },
    });
  });

  it("subscribes again to a child that just reached ready", () => {
    const test = harness();

    test.link.receive({ kind: "concurrency.page.request", requestId: "r-1", action: "read" });

    // The first `ready` is a child that just started, and it knows nothing
    // about the subscriptions this link sent before it existed.
    test.phase("ready");
    expect(subscriptions(test)).toHaveLength(6);

    // The same phase reported again is not a new child: nothing leaves.
    test.phase("ready");
    expect(subscriptions(test)).toHaveLength(6);

    // A child that stopped and started is a new process with an empty
    // subscription table, so the three selectors are said again.
    test.phase("stopped");
    test.phase("ready");

    expect(subscriptions(test)).toHaveLength(9);
  });

  it("releases its three subscriptions when the document goes", () => {
    const test = harness();

    test.link.receive({ kind: "concurrency.page.request", requestId: "r-1", action: "read" });
    test.link.dispose();

    const releases = test.requests
      .map((text) => JSON.parse(text) as { t: string; body: { selector: string } })
      .filter((frame) => frame.t === "session.unsubscribe");

    expect(releases.map((frame) => frame.body.selector)).toEqual([
      "entity.queue",
      "entity.subagents",
      "view.subagentTree",
    ]);
  });
});
