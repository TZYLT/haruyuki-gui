/**
 * The four workspace facts: scope filtering, the unknown answers, the connection
 * states, and one case that drives the real session source end to end.
 *
 * The readings are injected, so a case states the store's facts directly; the
 * cross-seam case builds the real source over a fake frame pipe, which is the
 * only seam the facts module and the frame contract share.
 */

import { describe, expect, it } from "vitest";

import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";

import type { CoreFrame } from "../../core/ipc.js";
import {
  createWorkspaceStatusFacts,
  type ConnectionFact,
  type DeviceReading,
  type FactGroup,
  type FactRequest,
  type SessionFactReading,
  type SessionFactSource,
  type WorkspaceStatusFacts,
} from "../workspace-status-facts.js";
import {
  createWorkspaceStatusSource,
  type WorkspaceFrameConnection,
  type WorkspaceFrameRuntime,
} from "../workspace-status-source.js";

const HOME = "C:/workspace";
const PAIR = { agentId: "agent-a", conversationId: "conversation-a" };
const OTHER_CONVERSATION = "conversation-b";

/** One device reading. */
function device(mode: string | null): DeviceReading {
  return { permissionMode: mode };
}

/** One context reading. */
function contextView(overrides: Partial<ContextView> = {}): ContextView {
  return {
    tokens: 4000,
    limit: 20000,
    source: "agent-config",
    percentage: 20,
    parts: null,
    estimated: false,
    ...overrides,
  };
}

/** One approval row with the contract's required fields. */
function approvalRow(
  overrides: Partial<ApprovalEntity> & {
    readonly requestId: string;
    readonly agentId: string;
    readonly conversationId: string;
  },
): ApprovalEntity {
  return {
    toolName: "shell",
    input: {},
    toolCallId: null,
    suggestions: [],
    blockedPath: null,
    state: "pending",
    requestedAt: null,
    ...overrides,
  };
}

/** One store reading, with every group available unless a case says otherwise. */
function readingOf(overrides: Partial<SessionFactReading> = {}): SessionFactReading {
  return {
    home: HOME,
    ownerOf: new Map(),
    devices: new Map(),
    context: new Map(),
    approvals: [],
    runningTurns: null,
    runningSubagents: null,
    available: new Set<FactGroup>(["permission", "context", "approvals", "concurrency"]),
    ...overrides,
  };
}

/** One connection, connected by default. */
function connectionOf(overrides: Partial<ConnectionFact> = {}): ConnectionFact {
  return { home: HOME, generation: 1, phase: "connected", ...overrides };
}

/** What the module's inputs look like while a test drives them. */
interface Harness {
  readonly facts: WorkspaceStatusFacts;
  readonly reads: FactRequest[];
  readonly logs: string[];
  readonly resets: () => number;
  readonly notifications: () => number;
  setConnection(next: Partial<ConnectionFact>): void;
  setSelection(
    next: {
      readonly agentId: string | null;
      readonly conversationId: string | null;
    } | null,
  ): void;
  setReading(next: SessionFactReading | null): void;
  emitConnection(): void;
  emitSession(): void;
}

/** Build the module over a recording source (or a real one, when given). */
function harness(
  options: {
    readonly connection?: Partial<ConnectionFact>;
    readonly selection?: {
      readonly agentId: string | null;
      readonly conversationId: string | null;
    } | null;
    readonly reading?: SessionFactReading | null;
    readonly session?: SessionFactSource;
    readonly throwOnRead?: boolean;
  } = {},
): Harness {
  let connection = connectionOf(options.connection);
  let selection =
    options.selection === undefined
      ? { agentId: PAIR.agentId, conversationId: PAIR.conversationId }
      : options.selection;
  let reading = options.reading === undefined ? readingOf() : options.reading;
  const reads: FactRequest[] = [];
  const logs: string[] = [];
  const connectionListeners = new Set<() => void>();
  const sessionListeners = new Set<() => void>();
  let resets = 0;
  let notifications = 0;

  const session: SessionFactSource = options.session ?? {
    read: (request) => {
      reads.push(request);

      if (options.throwOnRead === true) {
        throw new Error("the store is not readable");
      }

      return reading;
    },
    reset: () => {
      resets += 1;
    },
    subscribe: (listener) => {
      sessionListeners.add(listener);

      return () => {
        sessionListeners.delete(listener);
      };
    },
  };

  const facts = createWorkspaceStatusFacts({
    connection: () => connection,
    onConnectionChanged: (listener) => {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
    selection: () => selection,
    session,
    log: (code) => {
      logs.push(code);
    },
  });

  facts.onFactsChanged(() => {
    notifications += 1;
  });

  return {
    facts,
    reads,
    logs,
    resets: () => resets,
    notifications: () => notifications,
    setConnection: (next) => {
      connection = { ...connection, ...next };
    },
    setSelection: (next) => {
      selection = next;
    },
    setReading: (next) => {
      reading = next;
    },
    emitConnection: () => {
      for (const listener of [...connectionListeners]) listener();
    },
    emitSession: () => {
      for (const listener of [...sessionListeners]) listener();
    },
  };
}

/** One request the source sent, parsed out of its frame text. */
interface SentRequest {
  readonly type: string;
  readonly instanceId: string;
  readonly selector: string;
  readonly reqId: string;
}

/** The fake child pipe the cross-seam case drives. */
interface Pipe {
  readonly sent: SentRequest[];
  readonly runtime: WorkspaceFrameRuntime;
  connection: WorkspaceFrameConnection;
  deliver(
    selector: string,
    value: unknown,
    options?: { readonly epoch?: number; readonly revision?: number },
  ): void;
  deliverResult(
    selector: string,
    value: unknown,
    options?: { readonly epoch?: number; readonly revision?: number },
  ): void;
  instanceFor(selector: string): string | undefined;
  reqIdFor(selector: string): string | undefined;
}

/** @returns a pipe that accepts every request and records it */
function framePipe(): Pipe {
  const sent: SentRequest[] = [];
  let listener: ((frame: CoreFrame, connection: WorkspaceFrameConnection) => void) | null = null;

  const pipe: Pipe = {
    sent,
    connection: { home: HOME, generation: 1, phase: "connected" },
    runtime: {
      sessionRequest: (_home, payload) => {
        const parsed = JSON.parse(payload) as {
          t?: unknown;
          body?: { instanceId?: unknown; selector?: unknown };
          reqId?: unknown;
        };
        const body = parsed.body ?? {};

        sent.push({
          type: typeof parsed.t === "string" ? parsed.t : "",
          instanceId: typeof body.instanceId === "string" ? body.instanceId : "",
          selector: typeof body.selector === "string" ? body.selector : "",
          reqId: typeof parsed.reqId === "string" ? parsed.reqId : "",
        });

        return true;
      },
      onFrame: (next) => {
        listener = next;

        return () => {
          listener = null;
        };
      },
    },
    deliver: (selector, value, options = {}) => {
      listener?.(
        {
          kind: "frame",
          channel: "control",
          payload: JSON.stringify({
            t: "session.view",
            body: {
              instanceId: pipe.instanceFor(selector) ?? "",
              selector,
              params: {},
              revision: options.revision ?? 1,
              epoch: options.epoch ?? 1,
              value,
            },
            reqId: pipe.instanceFor(selector) ?? "",
          }),
        },
        pipe.connection,
      );
    },
    deliverResult: (selector, value, options = {}) => {
      listener?.(
        {
          kind: "frame",
          channel: "control",
          payload: JSON.stringify({
            t: "session.result",
            body: {
              ok: true,
              selector,
              params: {},
              revision: options.revision ?? 1,
              epoch: options.epoch ?? 1,
              value,
            },
            reqId: pipe.reqIdFor(selector) ?? "",
          }),
        },
        pipe.connection,
      );
    },
    instanceFor: (selector) =>
      sent
        .filter((entry) => entry.type === "session.subscribe" && entry.selector === selector)
        .at(-1)?.instanceId,
    reqIdFor: (selector) =>
      sent.filter((entry) => entry.type === "session.select" && entry.selector === selector).at(-1)
        ?.reqId,
  };

  return pipe;
}

/** One navigation row the store publishes. */
function navRow(conversationId: string, streaming: boolean): Readonly<Record<string, unknown>> {
  return {
    conversationId,
    title: conversationId,
    badge: 0,
    badgeCapped: false,
    streaming,
    incomplete: false,
    pinned: false,
    lastActivityAt: null,
    problem: null,
  };
}

describe("the workspace facts", () => {
  it("states the four facts for the selected pair", () => {
    const h = harness({
      reading: readingOf({
        ownerOf: new Map([[PAIR.conversationId, PAIR.agentId]]),
        devices: new Map([[PAIR.agentId, device("acceptEdits")]]),
        context: new Map([[PAIR.conversationId, contextView()]]),
        approvals: [approvalRow({ requestId: "req-1", ...PAIR })],
        runningTurns: 1,
        runningSubagents: 0,
      }),
    });

    const snapshot = h.facts.facts();

    expect(snapshot.scope).toEqual({ home: HOME, ...PAIR });
    expect(snapshot.generation).toBe(1);
    expect(snapshot.connection).toBe("connected");
    expect(snapshot.permission).toEqual({ state: "known", value: { mode: "acceptEdits" } });
    expect(snapshot.context).toEqual({ state: "known", value: contextView() });
    expect(snapshot.approvals).toMatchObject({ state: "known", value: { count: 1 } });
    expect(snapshot.concurrency).toEqual({
      state: "known",
      value: { runningTurns: 1, runningSubagents: 0 },
    });
    expect(h.reads).toEqual([{ scope: { home: HOME, ...PAIR }, generation: 1 }]);
  });

  it("keeps a decided or expired request out of the waiting count", () => {
    const h = harness({
      reading: readingOf({
        approvals: [
          approvalRow({ requestId: "req-1", ...PAIR }),
          approvalRow({ requestId: "req-2", ...PAIR, state: "decided" }),
          approvalRow({ requestId: "req-3", ...PAIR, state: "expired" }),
          approvalRow({ requestId: "req-4", ...PAIR }),
        ],
      }),
    });

    const approvals = h.facts.facts().approvals;

    expect(approvals.state).toBe("known");
    expect(
      approvals.state === "known" ? approvals.value.requests.map((row) => row.requestId) : [],
    ).toEqual(["req-1", "req-4"]);
  });

  it("answers for the whole agent when no conversation is selected", () => {
    const h = harness({
      selection: { agentId: PAIR.agentId, conversationId: null },
      reading: readingOf({
        ownerOf: new Map([[PAIR.conversationId, PAIR.agentId]]),
        devices: new Map([[PAIR.agentId, device("standard")]]),
        context: new Map([[PAIR.conversationId, contextView()]]),
        approvals: [
          approvalRow({
            requestId: "own-1",
            agentId: PAIR.agentId,
            conversationId: PAIR.conversationId,
          }),
          approvalRow({
            requestId: "own-2",
            agentId: PAIR.agentId,
            conversationId: OTHER_CONVERSATION,
          }),
          approvalRow({
            requestId: "foreign",
            agentId: "agent-b",
            conversationId: PAIR.conversationId,
          }),
        ],
        runningTurns: 1,
        runningSubagents: 1,
      }),
    });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "known", value: { mode: "standard" } });
    expect(snapshot.approvals).toMatchObject({ state: "known", value: { count: 2 } });
    expect(snapshot.context).toEqual({ state: "unknown", reason: "no-conversation" });
    // A home-wide running count would need every conversation's turns, so the
    // figure is unknown rather than a partial sum.
    expect(snapshot.concurrency).toEqual({ state: "unknown", reason: "no-conversation" });
  });

  it("refuses a conversation the session files under another agent", () => {
    const h = harness({
      selection: { agentId: PAIR.agentId, conversationId: OTHER_CONVERSATION },
      reading: readingOf({
        ownerOf: new Map([[OTHER_CONVERSATION, "agent-b"]]),
        devices: new Map([[PAIR.agentId, device("standard")]]),
        context: new Map([[OTHER_CONVERSATION, contextView()]]),
        approvals: [
          approvalRow({
            requestId: "req-1",
            agentId: "agent-b",
            conversationId: OTHER_CONVERSATION,
          }),
        ],
        runningTurns: 1,
        runningSubagents: 0,
      }),
    });

    const snapshot = h.facts.facts();

    expect(snapshot.context).toEqual({ state: "unknown", reason: "stale-scope" });
    expect(snapshot.approvals).toEqual({ state: "unknown", reason: "stale-scope" });
    expect(snapshot.concurrency).toEqual({ state: "unknown", reason: "stale-scope" });
    // The tier belongs to the selected agent, not to the conversation, so a
    // mis-filed selection does not make it unknown.
    expect(snapshot.permission).toEqual({ state: "known", value: { mode: "standard" } });
  });

  it("refuses a reading folded for another home", () => {
    const h = harness({
      reading: readingOf({
        home: "C:/elsewhere",
        ownerOf: new Map([[PAIR.conversationId, PAIR.agentId]]),
        devices: new Map([[PAIR.agentId, device("standard")]]),
        context: new Map([[PAIR.conversationId, contextView()]]),
      }),
    });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "unknown", reason: "stale-scope" });
    expect(snapshot.context).toEqual({ state: "unknown", reason: "stale-scope" });
    expect(snapshot.approvals).toEqual({ state: "unknown", reason: "stale-scope" });
    expect(snapshot.concurrency).toEqual({ state: "unknown", reason: "stale-scope" });
  });

  it("says unreported for a group the store has not answered", () => {
    const h = harness({
      reading: readingOf({
        ownerOf: new Map([[PAIR.conversationId, PAIR.agentId]]),
        available: new Set<FactGroup>(),
      }),
    });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "unknown", reason: "unreported" });
    expect(snapshot.context).toEqual({ state: "unknown", reason: "unreported" });
    expect(snapshot.approvals).toEqual({ state: "unknown", reason: "unreported" });
    expect(snapshot.concurrency).toEqual({ state: "unknown", reason: "unreported" });
  });

  it("keeps one unanswered running figure unknown instead of zero", () => {
    const h = harness({
      reading: readingOf({ runningTurns: 1, runningSubagents: null }),
    });

    const concurrency = h.facts.facts().concurrency;

    expect(concurrency).toEqual({
      state: "known",
      value: { runningTurns: 1, runningSubagents: null },
    });
  });

  it("says unreported while the source holds no reading at all", () => {
    const h = harness({ reading: null });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "unknown", reason: "unreported" });
    expect(snapshot.context).toEqual({ state: "unknown", reason: "unreported" });
  });

  it("states no-selection without asking the source", () => {
    const h = harness({ selection: null, reading: readingOf() });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "unknown", reason: "no-selection" });
    expect(snapshot.context).toEqual({ state: "unknown", reason: "no-selection" });
    expect(snapshot.approvals).toEqual({ state: "unknown", reason: "no-selection" });
    expect(snapshot.concurrency).toEqual({ state: "unknown", reason: "no-selection" });
    expect(h.reads).toHaveLength(0);
  });

  it("drops every fact when the child goes away, and keeps nothing", () => {
    const h = harness({
      reading: readingOf({
        ownerOf: new Map([[PAIR.conversationId, PAIR.agentId]]),
        devices: new Map([[PAIR.agentId, device("standard")]]),
        context: new Map([[PAIR.conversationId, contextView()]]),
        approvals: [approvalRow({ requestId: "req-1", ...PAIR })],
        runningTurns: 1,
        runningSubagents: 0,
      }),
    });

    expect(h.facts.facts().permission.state).toBe("known");

    h.setConnection({ phase: "disconnected" });
    h.emitConnection();

    const gone = h.facts.facts();

    expect(gone.permission).toEqual({ state: "unknown", reason: "disconnected" });
    expect(gone.context).toEqual({ state: "unknown", reason: "disconnected" });
    expect(gone.approvals).toEqual({ state: "unknown", reason: "disconnected" });
    expect(gone.concurrency).toEqual({ state: "unknown", reason: "disconnected" });
    // The connection change released the previous subscriptions.
    expect(h.resets()).toBe(1);

    h.setConnection({ phase: "starting" });

    expect(h.facts.facts().permission).toEqual({ state: "unknown", reason: "not-connected" });
  });

  it("notifies for a session publication and asks the source for the new scope on refresh", () => {
    const h = harness();
    const before = h.notifications();

    h.emitSession();
    expect(h.notifications()).toBe(before + 1);

    h.setSelection({ agentId: PAIR.agentId, conversationId: OTHER_CONVERSATION });
    h.facts.refresh();

    expect(h.reads.at(-1)).toEqual({
      scope: { home: HOME, agentId: PAIR.agentId, conversationId: OTHER_CONVERSATION },
      generation: 1,
    });
    expect(h.notifications()).toBe(before + 2);
  });

  it("does not re-point the source while no child is connected", () => {
    const h = harness({ connection: { phase: "starting" } });
    const before = h.reads.length;

    h.facts.refresh();

    expect(h.reads).toHaveLength(before);
  });

  it("treats a throwing source as unreported and logs the code", () => {
    const h = harness({ throwOnRead: true });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "unknown", reason: "unreported" });
    expect(h.logs).toContain("WORKSPACE_FACT_READ_FAILED");
  });

  it("stops reading and notifying after dispose", () => {
    const h = harness();
    const before = h.reads.length;

    h.facts.dispose();
    h.emitSession();
    h.facts.refresh();

    expect(h.reads).toHaveLength(before);
    expect(h.notifications()).toBe(0);
    expect(h.resets()).toBe(1);
  });

  it("carries real session frames through the source into the facts", () => {
    const pipe = framePipe();
    const source = createWorkspaceStatusSource({ runtime: pipe.runtime });
    const h = harness({ session: source });

    // The surface's refresh is what points the source at the selected pair.
    h.facts.refresh();

    const subscribes = pipe.sent.filter((entry) => entry.type === "session.subscribe");
    const selects = pipe.sent.filter((entry) => entry.type === "session.select");

    expect(subscribes.map((entry) => entry.selector)).toEqual([
      "entity.device",
      "view.pendingApprovals",
      "view.nav",
      "entity.conversation",
      "view.context",
      "view.subagentTree",
    ]);
    expect(selects.map((entry) => entry.selector)).toEqual(["entity.turns", "entity.subagents"]);

    pipe.deliver("entity.device", {
      agentId: PAIR.agentId,
      view: { permissionMode: "unrestricted" },
    });
    pipe.deliver("view.pendingApprovals", [approvalRow({ requestId: "req-1", ...PAIR })]);
    pipe.deliver("entity.conversation", {
      conversationId: PAIR.conversationId,
      agentId: PAIR.agentId,
    });
    pipe.deliver("view.context", contextView());
    pipe.deliverResult("entity.turns", [{ open: true }, { open: false }]);
    pipe.deliverResult("entity.subagents", [{ status: "running" }, { status: "completed" }]);
    pipe.deliver("view.nav", {
      rows: [navRow(PAIR.conversationId, true)],
      hasMore: false,
    });

    const snapshot = h.facts.facts();

    expect(snapshot.permission).toEqual({ state: "known", value: { mode: "unrestricted" } });
    expect(snapshot.context).toEqual({ state: "known", value: contextView() });
    expect(snapshot.approvals).toMatchObject({ state: "known", value: { count: 1 } });
    expect(snapshot.concurrency).toEqual({
      state: "known",
      value: { runningTurns: 1, runningSubagents: 1 },
    });

    // A turn closing is a navigation change; the source re-reads the count, and
    // the new answer reaches the fact without a second subscription.
    pipe.deliver(
      "view.nav",
      { rows: [navRow(PAIR.conversationId, false)], hasMore: false },
      { revision: 2 },
    );

    expect(
      pipe.sent.filter(
        (entry) => entry.type === "session.select" && entry.selector === "entity.turns",
      ),
    ).toHaveLength(3);

    pipe.deliverResult("entity.turns", [{ open: false }], { revision: 2 });

    expect(h.facts.facts().concurrency).toMatchObject({
      state: "known",
      value: { runningTurns: 0 },
    });

    source.dispose();
  });
});
