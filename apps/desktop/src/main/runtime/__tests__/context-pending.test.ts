/**
 * The main process's pending-prefix read.
 *
 * Four layers are pinned here, each at the seam it owns: an engine answer becomes
 * the flags and names the page reads, an engine refusal becomes "refused" (with
 * `not_supported` told apart from an ordinary no), a question nobody answered
 * becomes "no answer" rather than an empty list, and an untrusted IPC payload
 * becomes a request or a refusal.
 *
 * The request body is asserted field by field, because the agent id travelling
 * with the conversation is the one thing this module has to get right and the one
 * thing a reader of the code cannot check by eye: the engine keys its implicit
 * `default` conversation by agent, so a wrong id answers another agent's report
 * instead of failing.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { CONTEXT_PENDING_CHANNEL } from "../../../shared/channels/context-pending.js";
import {
  CONTEXT_PENDING_BAD_REQUEST,
  CONTEXT_PENDING_NO_REPORT,
  readContextPending,
  readContextPendingRequest,
  registerContextPendingIpc,
  type ContextPendingIpcMain,
} from "../context-pending.js";

/** The pair this shell reads. */
const REQUEST = { agentId: "agent-local-1", conversationId: "conv-1" } as const;

/** One report, as the engine answers it. */
function reportOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    has_snapshot: true,
    memory: { reachable: true, unapplied_commits: [], diff_stat: "" },
    system_changed: false,
    skills_changed: false,
    tools: { added: [], removed: [], changed: false },
    model: { changed: false },
    model_settings_changed: false,
    dirty: false,
    has_pending: false,
    ...overrides,
  };
}

/** One answered command reply carrying a pending report. */
function answered(report: Record<string, unknown> = reportOf()): CommandReply {
  return { ok: true, completion: "answered", data: { report } };
}

/** The call one read makes, captured from the invoker. */
interface Capture {
  call: CommandCall | null;
}

/** An invoker that answers once and records the call. */
function invokerOf(reply: CommandReply | Error, capture?: Capture) {
  return async (call: CommandCall): Promise<CommandReply> => {
    if (capture !== undefined) capture.call = call;

    if (reply instanceof Error) throw reply;

    return reply;
  };
}

describe("readContextPending: the pair that travels", () => {
  it("sends both ids as the capability's own fields", async () => {
    const capture: Capture = { call: null };

    await readContextPending(invokerOf(answered(), capture), REQUEST);

    expect(capture.call).toEqual({
      capability: "context.pending",
      body: { conversation_id: "conv-1", agent_id: "agent-local-1" },
    });
  });
});

describe("readContextPending: the report becomes facts", () => {
  it("carries the four flags and the tool names", async () => {
    const reply = answered(
      reportOf({
        has_snapshot: true,
        has_pending: true,
        dirty: true,
        memory: { reachable: false, unapplied_commits: [], diff_stat: "" },
        tools: { changed: true, added: [], removed: [] },
      }),
    );

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "report",
      report: {
        hasSnapshot: true,
        hasPending: true,
        dirty: true,
        memoryReachable: false,
        tools: { changed: true, added: [], removed: [] },
      },
    });
  });

  it("keeps memory out of play when the engine sends no reachable flag", async () => {
    const reply = answered(reportOf({ memory: { unapplied_commits: [], diff_stat: "" } }));

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "report",
      report: {
        hasSnapshot: true,
        hasPending: false,
        dirty: false,
        tools: { changed: false, added: [], removed: [] },
      },
    });
  });

  it("keeps the tool names it was given", async () => {
    const reply = answered(
      reportOf({ tools: { changed: true, added: ["read"], removed: ["write"] } }),
    );

    const outcome = await readContextPending(invokerOf(reply), REQUEST);

    expect(outcome).toMatchObject({ report: { tools: { added: ["read"], removed: ["write"] } } });
  });
});

describe("readContextPending: no answer versus a refusal", () => {
  it("tells the engine's not_supported apart from an ordinary refusal", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "REJECTED",
      detail:
        "the engine refused request r-1: not_supported: context_pending requires the local backend",
    };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "refused",
      unsupported: true,
      reason:
        "the engine refused request r-1: not_supported: context_pending requires the local backend",
    });
  });

  it("treats a transport that says 'unknown command' as unsupported", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "UNKNOWN_COMMAND",
      detail: "the engine does not implement this capability",
    };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toMatchObject({
      kind: "refused",
      unsupported: true,
    });
  });

  it("keeps not_found and not_available as refusals, not as a capability gap", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "REJECTED",
      detail: "the engine refused request r-1: not_found: conversation conv-1 not found",
    };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toMatchObject({
      kind: "refused",
      unsupported: false,
    });
  });

  it("keeps a timeout as no answer, which is not a statement about the engine", async () => {
    const reply: CommandReply = { ok: false, code: "TIMEOUT", detail: "the request timed out" };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: "the request timed out",
    });
  });

  it("keeps a missing channel as no answer too", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
      detail: "the command channel is not available",
    };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: "the command channel is not available",
    });
  });

  it("treats a runtime that hides the capability as unsupported", async () => {
    const reply: CommandReply = {
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
      detail: "the capability is not available on this runtime",
    };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toMatchObject({
      kind: "refused",
      unsupported: true,
    });
  });

  it("keeps an accepted-but-unanswered command as no answer", async () => {
    const reply: CommandReply = { ok: true, completion: "accepted" };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: CONTEXT_PENDING_NO_REPORT,
    });
  });

  it("keeps a payload with no report as no answer", async () => {
    const reply: CommandReply = { ok: true, completion: "answered", data: {} };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: CONTEXT_PENDING_NO_REPORT,
    });
  });

  it("refuses a report that omits a flag rather than defaulting it", async () => {
    // `dirty: false` is a claim the engine compared the working tree; a frame that
    // never carried the field did not make it.
    const { dirty: _dirty, ...rest } = reportOf();
    const reply: CommandReply = { ok: true, completion: "answered", data: { report: rest } };

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: CONTEXT_PENDING_NO_REPORT,
    });
  });

  it("refuses a report whose tool block is not the documented shape", async () => {
    const reply = answered(reportOf({ tools: { changed: "yes", added: [], removed: [] } }));

    await expect(readContextPending(invokerOf(reply), REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: CONTEXT_PENDING_NO_REPORT,
    });
  });

  it("keeps a thrown call as no answer", async () => {
    await expect(
      readContextPending(invokerOf(new Error("socket closed")), REQUEST),
    ).resolves.toEqual({ kind: "no-answer", reason: "socket closed" });
  });

  it("keeps a runtime with no command client as no answer", async () => {
    await expect(readContextPending(undefined, REQUEST)).resolves.toEqual({
      kind: "no-answer",
      reason: "the command channel is not available",
    });
  });
});

describe("readContextPendingRequest", () => {
  it("reads the pair off a well formed request", () => {
    expect(readContextPendingRequest({ conversationId: "conv-1", agentId: "agent-1" })).toEqual({
      conversationId: "conv-1",
      agentId: "agent-1",
    });
  });

  it("refuses a request that names no agent, so the pair is never guessed", () => {
    // The implicit `default` conversation is keyed by agent: a missing or wrong
    // id answers another agent's report instead of failing.
    expect(readContextPendingRequest({ conversationId: "conv-1" })).toBeNull();
    expect(readContextPendingRequest({ conversationId: "conv-1", agentId: "" })).toBeNull();
    expect(readContextPendingRequest({ agentId: "agent-1" })).toBeNull();
    expect(readContextPendingRequest("conv-1")).toBeNull();
    expect(readContextPendingRequest(null)).toBeNull();
  });
});

describe("registerContextPendingIpc", () => {
  it("registers one handler on the pending channel and answers through it", async () => {
    const ipc = fakeIpc();

    registerContextPendingIpc({ ipc, invoke: invokerOf(answered()) });

    const listener = ipc.handlers.get(CONTEXT_PENDING_CHANNEL);

    if (listener === undefined) throw new Error("no handler was registered");

    await expect(listener({}, REQUEST)).resolves.toMatchObject({ kind: "report" });
  });

  it("answers a malformed request without calling the engine", async () => {
    const ipc = fakeIpc();
    const invoke = vi.fn().mockResolvedValue(answered());

    registerContextPendingIpc({ ipc, invoke });

    const listener = ipc.handlers.get(CONTEXT_PENDING_CHANNEL);

    if (listener === undefined) throw new Error("no handler was registered");

    await expect(listener({}, { conversationId: "conv-1" })).resolves.toEqual({
      kind: "no-answer",
      reason: CONTEXT_PENDING_BAD_REQUEST,
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("removes the handler once, and only once", () => {
    const ipc = fakeIpc();
    const dispose = registerContextPendingIpc({ ipc, invoke: invokerOf(answered()) });

    dispose();
    dispose();

    expect(ipc.handlers.has(CONTEXT_PENDING_CHANNEL)).toBe(false);
  });
});

/** A registered handler, as the fake keeps it. */
type Listener = (event: unknown, request?: unknown) => Promise<unknown> | unknown;

/** A fake `ipcMain` that keeps its handlers reachable by channel. */
function fakeIpc(): ContextPendingIpcMain & { handlers: Map<string, Listener> } {
  const handlers = new Map<string, Listener>();

  return {
    handlers,
    handle(channel, listener) {
      handlers.set(channel, listener);
    },
    removeHandler(channel) {
      handlers.delete(channel);
    },
  };
}
