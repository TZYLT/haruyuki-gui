/**
 * The live session source: which questions one scope asks, and which answers are
 * allowed to become the current reading.
 *
 * The pipe is a fake, because the subject here is the frame discipline: the
 * instance ids it mints, the unsubscribes and on-demand reads it sends, and the
 * instance / selector / epoch / revision / request-id agreement an answer needs
 * before it is accepted. No test reads a real store.
 */

import { describe, expect, it } from "vitest";

import type { ApprovalEntity, ContextView } from "@haruyuki/protocol";

import type { CoreFrame } from "../../core/ipc.js";
import type { FactScope } from "../workspace-status-facts.js";
import {
  createWorkspaceStatusSource,
  type WorkspaceFrameConnection,
  type WorkspaceFrameRuntime,
  type WorkspaceStatusSource,
} from "../workspace-status-source.js";

const HOME = "C:/workspace";

const PAIR: FactScope = { home: HOME, agentId: "agent-a", conversationId: "conversation-a" };
const OTHER: FactScope = { home: HOME, agentId: "agent-a", conversationId: "conversation-b" };
const AGENT: FactScope = { home: HOME, agentId: "agent-a", conversationId: null };

/** One request the source sent, parsed out of its frame text. */
interface SentRequest {
  readonly home: string;
  readonly type: string;
  readonly instanceId: string;
  readonly selector: string;
  readonly reqId: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** The child pipe, recording what leaves and delivering what the test chooses. */
interface Pipe {
  readonly sent: SentRequest[];
  readonly logs: string[];
  readonly runtime: WorkspaceFrameRuntime;
  /** The connection the fake runtime hands a frame listener. */
  connection: WorkspaceFrameConnection;
  /** Deliver one pushed view for a selector's newest instance. */
  deliver(
    selector: string,
    value: unknown,
    options?: {
      readonly epoch?: number;
      readonly revision?: number;
      readonly instanceId?: string;
      readonly channel?: "control" | "stream";
    },
  ): void;
  /** Answer the newest on-demand request for a selector. */
  deliverResult(
    selector: string,
    value: unknown,
    options?: {
      readonly epoch?: number;
      readonly revision?: number;
      readonly reqId?: string;
      readonly ok?: boolean;
    },
  ): void;
  /** The instance id of a selector's newest subscription. */
  instanceFor(selector: string): string | undefined;
  /** The request id of a selector's newest on-demand read. */
  reqIdFor(selector: string): string | undefined;
  /** How many times a selector was asked on demand. */
  selectCount(selector: string): number;
}

/** @param accept whether the fake child accepts a request @returns the pipe */
function pipeThatAccepts(accept = true): Pipe {
  const sent: SentRequest[] = [];
  const logs: string[] = [];
  let listener: ((frame: CoreFrame, connection: WorkspaceFrameConnection) => void) | null = null;

  const pipe: Pipe = {
    sent,
    logs,
    connection: { home: HOME, generation: 1, phase: "connected" },
    runtime: {
      sessionRequest: (home, payload) => {
        const parsed = JSON.parse(payload) as {
          t?: unknown;
          body?: { instanceId?: unknown; selector?: unknown; params?: unknown };
          reqId?: unknown;
        };
        const body = parsed.body ?? {};

        sent.push({
          home,
          type: typeof parsed.t === "string" ? parsed.t : "",
          instanceId: typeof body.instanceId === "string" ? body.instanceId : "",
          selector: typeof body.selector === "string" ? body.selector : "",
          reqId: typeof parsed.reqId === "string" ? parsed.reqId : "",
          params:
            typeof body.params === "object" && body.params !== null
              ? (body.params as Readonly<Record<string, unknown>>)
              : {},
        });

        return accept;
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
          channel: options.channel ?? "control",
          payload: JSON.stringify({
            t: "session.view",
            body: {
              instanceId: options.instanceId ?? pipe.instanceFor(selector) ?? "",
              selector,
              params: {},
              revision: options.revision ?? 1,
              epoch: options.epoch ?? 1,
              value,
            },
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
            body:
              options.ok === false
                ? { ok: false, selector, code: "SESSION_BAD_PARAMS" }
                : {
                    ok: true,
                    selector,
                    params: {},
                    revision: options.revision ?? 1,
                    epoch: options.epoch ?? 1,
                    value,
                  },
            reqId: options.reqId ?? pipe.reqIdFor(selector) ?? "",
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
    selectCount: (selector) =>
      sent.filter((entry) => entry.type === "session.select" && entry.selector === selector).length,
  };

  return pipe;
}

/** Build the source over one pipe, collecting its diagnostic codes. */
function sourceOver(pipe: Pipe): WorkspaceStatusSource {
  return createWorkspaceStatusSource({
    runtime: pipe.runtime,
    log: (code) => {
      pipe.logs.push(code);
    },
  });
}

/** One approval row with the contract's required fields. */
function approvalRow(requestId: string): ApprovalEntity {
  return {
    requestId,
    agentId: "agent-a",
    conversationId: "conversation-a",
    toolName: "shell",
    input: {},
    toolCallId: null,
    suggestions: [],
    blockedPath: null,
    state: "pending",
    requestedAt: null,
  };
}

/** One context reading. */
function contextView(overrides: Partial<ContextView> = {}): ContextView {
  return {
    tokens: 1000,
    limit: 20000,
    source: "agent-config",
    percentage: 5,
    parts: null,
    estimated: false,
    ...overrides,
  };
}

/** One navigation row. */
function navRow(
  conversationId: string,
  streaming: boolean,
  badge = 0,
): Readonly<Record<string, unknown>> {
  return {
    conversationId,
    title: conversationId,
    badge,
    badgeCapped: false,
    streaming,
    incomplete: false,
    pinned: false,
    lastActivityAt: null,
    problem: null,
  };
}

/** The pushed slots one pair subscription sends, in order. */
const PAIR_PUSHES = [
  "entity.device",
  "view.pendingApprovals",
  "view.nav",
  "entity.conversation",
  "view.context",
  "view.subagentTree",
];

describe("the workspace facts' live session source", () => {
  it("subscribes the fixed pushed slots and asks the two on-demand reads", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    expect(source.read({ scope: PAIR, generation: 3 })).toBeNull();

    const subscribes = pipe.sent.filter((entry) => entry.type === "session.subscribe");
    const selects = pipe.sent.filter((entry) => entry.type === "session.select");

    expect(subscribes.map((entry) => entry.selector)).toEqual(PAIR_PUSHES);
    expect(new Set(subscribes.map((entry) => entry.instanceId)).size).toBe(subscribes.length);
    expect(subscribes.every((entry) => entry.home === HOME)).toBe(true);
    // The generation is part of every name, so a set from another child cannot be
    // mistaken for this one's.
    expect(subscribes.every((entry) => entry.instanceId.includes("-3-"))).toBe(true);
    // Every pushed slot names its own instance in the parameters too, which is how
    // one selector keys a per-instance view.
    expect(subscribes.every((entry) => typeof entry.params["instanceId"] === "string")).toBe(true);
    expect(subscribes[1]?.params).toMatchObject({
      agentId: "agent-a",
      conversationId: "conversation-a",
    });
    // The navigation parameters are the caller's: no pinned list, no claim about
    // further pages, and no write back to the engine's ordering.
    expect(subscribes[2]?.params).toMatchObject({ agentId: "agent-a", pinned: [], hasMore: false });

    // The context question names the pair, because every agent calls its primary
    // conversation `default`: the selector answers a figure only when the row
    // proves the id belongs to this agent.
    expect(subscribes[4]?.params).toMatchObject({
      conversationId: "conversation-a",
      agentId: "agent-a",
    });

    // A subscription to a turn or subagent selector would never push, so both are
    // asked as one-shot reads instead.
    expect(selects.map((entry) => entry.selector)).toEqual(["entity.turns", "entity.subagents"]);
    expect(selects.every((entry) => entry.instanceId === "")).toBe(true);
    expect(selects.every((entry) => entry.reqId !== "")).toBe(true);
  });

  it("subscribes only the agent slots when no conversation is selected", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: AGENT, generation: 1 });

    expect(
      pipe.sent
        .filter((entry) => entry.type === "session.subscribe")
        .map((entry) => entry.selector),
    ).toEqual(["entity.device", "view.pendingApprovals", "view.nav"]);
    expect(pipe.sent.filter((entry) => entry.type === "session.select")).toEqual([]);

    const approvals = pipe.sent.find((entry) => entry.selector === "view.pendingApprovals");

    expect(approvals?.params).toMatchObject({ agentId: "agent-a" });
    expect("conversationId" in (approvals?.params ?? {})).toBe(false);
  });

  it("builds the reading from the pushed views and the on-demand answers", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();

    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "acceptEdits" } });
    pipe.deliver("view.pendingApprovals", [approvalRow("req-1")]);
    pipe.deliver("entity.conversation", { conversationId: "conversation-a", agentId: "agent-a" });
    pipe.deliver("view.context", contextView());
    pipe.deliverResult("entity.turns", [{ open: true }, { open: false }]);
    pipe.deliverResult("entity.subagents", [{ status: "running" }, { status: "completed" }]);

    const reading = source.read({ scope: PAIR, generation: 1 });

    expect(reading?.home).toBe(HOME);
    expect(reading?.runningTurns).toBe(1);
    expect(reading?.runningSubagents).toBe(1);
    expect(reading?.devices.get("agent-a")).toEqual({ permissionMode: "acceptEdits" });
    expect(reading?.ownerOf.get("conversation-a")).toBe("agent-a");
    expect(reading?.context.get("conversation-a")).toEqual(contextView());
    expect(reading?.approvals.map((row) => row.requestId)).toEqual(["req-1"]);
    expect([...(reading?.available ?? [])].sort()).toEqual([
      "approvals",
      "concurrency",
      "context",
      "permission",
    ]);
  });

  it("keeps the context figure unknown when the selector refused to attribute it", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });

    // The selector answers `null` when the row cannot prove the pair - the same
    // conversation id under two agents. The sidebar reports no figure rather than
    // borrowing one, and the line that would draw it states nothing.
    pipe.deliver("view.context", null);

    const reading = source.read({ scope: PAIR, generation: 1 });

    expect(reading?.context.size).toBe(0);
    expect(reading?.available.has("context")).toBe(false);
  });

  it("reports nothing until at least one answer, then only the groups that answered", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();

    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "standard" } });

    const reading = source.read({ scope: PAIR, generation: 1 });

    expect([...(reading?.available ?? [])]).toEqual(["permission"]);
    expect(reading?.approvals).toEqual([]);
    expect(reading?.context.size).toBe(0);
    expect(reading?.runningTurns).toBeNull();
    expect(reading?.runningSubagents).toBeNull();
  });

  it("keeps one unanswered running figure unknown instead of zero", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    pipe.deliverResult("entity.turns", [{ open: true }]);

    const reading = source.read({ scope: PAIR, generation: 1 });

    expect(reading?.runningTurns).toBe(1);
    expect(reading?.runningSubagents).toBeNull();
    expect(reading?.available.has("concurrency")).toBe(true);
  });

  it("drops a pushed view for another instance, another selector, an older epoch or revision", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    pipe.deliver("view.context", contextView({ tokens: 10 }), { epoch: 5, revision: 2 });
    expect(source.read({ scope: PAIR, generation: 1 })?.context.get("conversation-a")?.tokens).toBe(
      10,
    );

    // An older epoch is a previous connection's answer.
    pipe.deliver("view.context", contextView({ tokens: 90 }), { epoch: 4, revision: 9 });
    expect(source.read({ scope: PAIR, generation: 1 })?.context.get("conversation-a")?.tokens).toBe(
      10,
    );

    // The same epoch cannot move backwards by revision.
    pipe.deliver("view.context", contextView({ tokens: 70 }), { epoch: 5, revision: 1 });
    expect(source.read({ scope: PAIR, generation: 1 })?.context.get("conversation-a")?.tokens).toBe(
      10,
    );

    // A newer revision in the same epoch is the current answer.
    pipe.deliver("view.context", contextView({ tokens: 80 }), { epoch: 5, revision: 3 });
    expect(source.read({ scope: PAIR, generation: 1 })?.context.get("conversation-a")?.tokens).toBe(
      80,
    );

    // Another selection's frame cannot match this set's instances.
    pipe.deliver("view.context", contextView({ tokens: 99 }), { instanceId: "someone-else" });
    expect(source.read({ scope: PAIR, generation: 1 })?.context.get("conversation-a")?.tokens).toBe(
      80,
    );

    // The right instance with another selector is not this slot's answer.
    pipe.deliver(
      "entity.device",
      { agentId: "agent-a", view: { permissionMode: "strict" } },
      {
        instanceId: pipe.instanceFor("view.context") ?? "",
      },
    );
    expect(source.read({ scope: PAIR, generation: 1 })?.devices.get("agent-a")).toBeUndefined();
  });

  it("drops an on-demand answer that is not the newest request or is not a proof", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    const first = pipe.reqIdFor("entity.turns") ?? "";

    pipe.deliverResult("entity.turns", [{ open: true }], { reqId: first });
    expect(source.read({ scope: PAIR, generation: 1 })?.runningTurns).toBe(1);

    // The same request id cannot answer twice.
    pipe.deliverResult("entity.turns", [{ open: true }, { open: true }], { reqId: first });
    expect(source.read({ scope: PAIR, generation: 1 })?.runningTurns).toBe(1);

    // A refusal is not an answer, and neither is a fresh id nobody asked with.
    pipe.deliverResult("entity.turns", [{ open: true }], { ok: false });
    pipe.deliverResult("entity.turns", [{ open: true }], {
      reqId: "workspace-facts-select-nobody",
    });
    expect(source.read({ scope: PAIR, generation: 1 })?.runningTurns).toBe(1);
  });

  it("asks for the turn count again when the selected row's streaming moves", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    expect(pipe.selectCount("entity.turns")).toBe(1);

    // The first navigation answer establishes the row's streaming state and reads
    // the count once, because nothing was known before it.
    pipe.deliver("view.nav", { rows: [navRow("conversation-a", false, 4)], hasMore: false });
    expect(pipe.selectCount("entity.turns")).toBe(2);

    // A badge change on another row is not a turn change: no new read.
    pipe.deliver(
      "view.nav",
      {
        rows: [navRow("conversation-a", false, 9), navRow("conversation-b", false)],
        hasMore: false,
      },
      { revision: 2 },
    );
    expect(pipe.selectCount("entity.turns")).toBe(2);

    // The selected row starting to stream is.
    pipe.deliver(
      "view.nav",
      { rows: [navRow("conversation-a", true), navRow("conversation-b", false)], hasMore: false },
      { revision: 3 },
    );
    expect(pipe.selectCount("entity.turns")).toBe(3);

    // An answer already held is replaced by the newer request's answer.
    pipe.deliverResult("entity.turns", [{ open: true }], { revision: 3 });
    expect(source.read({ scope: PAIR, generation: 1 })?.runningTurns).toBe(1);
  });

  it("asks for the subagent count again when the subagent tree moves", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    expect(pipe.selectCount("entity.subagents")).toBe(1);

    pipe.deliver("view.subagentTree", [{ subagentId: "run-1", status: "running", children: [] }]);
    expect(pipe.selectCount("entity.subagents")).toBe(2);

    pipe.deliverResult("entity.subagents", [{ status: "running" }, { status: "running" }], {
      revision: 2,
    });
    expect(source.read({ scope: PAIR, generation: 1 })?.runningSubagents).toBe(2);
  });

  it("answers the sidebar's live rows from the navigation view", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    expect(source.live.rows()).toEqual([]);

    pipe.deliver("view.nav", {
      rows: [
        { ...navRow("conversation-a", true, 4), unread: 2 },
        navRow("conversation-b", false, 3),
      ],
      hasMore: true,
    });

    // An approval-only composite badge is no evidence of an unread turn.
    expect(source.live.rows()).toEqual([
      { agentId: "agent-a", conversationId: "conversation-a", streaming: true, unread: 2 },
      { agentId: "agent-a", conversationId: "conversation-b", streaming: false },
    ]);
  });

  it("ignores a frame from another home or from a connection that is not up", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });

    pipe.connection = { home: "C:/elsewhere", generation: 1, phase: "connected" };
    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "standard" } });
    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();

    pipe.connection = { home: HOME, generation: 1, phase: "disconnected" };
    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "standard" } });
    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();
  });

  it("moves the subscriptions when the scope moves, releasing the previous set", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });

    const first = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId);

    source.read({ scope: OTHER, generation: 1 });

    const releases = pipe.sent.filter((entry) => entry.type === "session.unsubscribe");

    expect(releases.map((entry) => entry.instanceId)).toEqual(first);
    expect(releases.every((entry) => entry.home === HOME)).toBe(true);

    const second = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId)
      .slice(first.length);

    expect(second).toHaveLength(first.length);
    expect(second.some((instanceId) => first.includes(instanceId))).toBe(false);
    // The on-demand reads are re-issued for the new conversation as well.
    expect(pipe.sent.filter((entry) => entry.type === "session.select")).toHaveLength(4);
  });

  it("moves the subscriptions when the generation moves, even with the same scope", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });

    const first = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId);

    source.read({ scope: PAIR, generation: 2 });

    const fresh = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId)
      .slice(first.length);

    expect(fresh.every((instanceId) => instanceId.includes("-2-"))).toBe(true);
    expect(pipe.sent.filter((entry) => entry.type === "session.unsubscribe")).toHaveLength(
      first.length,
    );
  });

  it("releases everything on reset and starts clean on the next read", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);

    source.read({ scope: PAIR, generation: 1 });
    pipe.deliver("view.nav", { rows: [navRow("conversation-a", true)], hasMore: false });

    expect(source.live.rows()).toHaveLength(1);

    const first = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId);

    source.reset();

    expect(
      pipe.sent
        .filter((entry) => entry.type === "session.unsubscribe")
        .map((entry) => entry.instanceId),
    ).toEqual(first);
    expect(source.live.rows()).toEqual([]);
    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();
  });

  it("logs a refused request instead of throwing", () => {
    const pipe = pipeThatAccepts(false);
    const source = sourceOver(pipe);

    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();
    expect(pipe.logs).toContain("WORKSPACE_FACT_SUBSCRIBE_REFUSED");
    expect(pipe.logs).toContain("WORKSPACE_FACT_SELECT_REFUSED");
  });

  it("notifies subscribers for every accepted answer and stops after dispose", () => {
    const pipe = pipeThatAccepts();
    const source = sourceOver(pipe);
    const seen: number[] = [];

    source.subscribe(() => {
      seen.push(1);
    });
    source.live.subscribe(() => {
      seen.push(1);
    });
    source.read({ scope: PAIR, generation: 1 });
    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "standard" } });

    expect(seen).toHaveLength(2);

    const first = pipe.sent
      .filter((entry) => entry.type === "session.subscribe")
      .map((entry) => entry.instanceId);

    source.dispose();

    expect(source.dispose()).toBeUndefined();
    expect(
      pipe.sent
        .filter((entry) => entry.type === "session.unsubscribe")
        .map((entry) => entry.instanceId),
    ).toEqual(first);

    pipe.deliver("entity.device", { agentId: "agent-a", view: { permissionMode: "strict" } });

    expect(source.read({ scope: PAIR, generation: 1 })).toBeNull();
    expect(seen).toHaveLength(2);
  });
});
