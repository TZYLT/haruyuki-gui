/**
 * Tests for the session settings state machine.
 *
 * The properties worth protecting are the ones a component cannot show on its
 * own: that an answer for another pair never paints, that a refusal keeps the
 * value still in force, that "accepted, never confirmed" is not drawn as a
 * failure, and that a write cannot be sent without a pair to address.
 */

import { describe, expect, it } from "vitest";

import type { SessionReading, SessionScope, Settled } from "./contract.js";
import {
  beginRead,
  beginWrite,
  cwdWriteRequest,
  initialSessionState,
  modeWriteRequest,
  readRequest,
  rulesOf,
  selectScope,
  settleRead,
  settleWrite,
  toolsetWriteRequest,
  toolsetsOf,
  type SessionSettingsState,
} from "./session-state.js";

const scopeA: SessionScope = { agentId: "agent-a", conversationId: "conversation-a" };
const scopeB: SessionScope = { agentId: "agent-b", conversationId: "conversation-b" };

function readingFor(scope: SessionScope, generation: number, cwd: string | null): SessionReading {
  return {
    scope,
    generation,
    permissionMode: "standard",
    permissionModeLock: "unlocked",
    rules: { state: "none" },
    cwd,
    cwdRevision: 4,
    toolsets: { state: "listed", choices: [{ id: "auto", label: "auto" }] },
    toolsetPreference: "auto",
  };
}

function readyState(scope: SessionScope, generation: number, cwd: string): SessionSettingsState {
  const selected = selectScope(initialSessionState(), scope, generation);
  const request = readRequest(selected);
  if (request === null) throw new Error("the fixture needs a readable scope");

  return settleRead(beginRead(selected), request, {
    ok: true,
    value: readingFor(scope, generation, cwd),
  });
}

describe("selectScope", () => {
  it("starts with no scope, nothing read and nothing pending", () => {
    const state = initialSessionState();

    expect(state.scope).toBeNull();
    expect(state.load).toBe("idle");
    expect(state.reading).toBeNull();
    expect(readRequest(state)).toBeNull();
  });

  it("copies the host's generation verbatim on a pair change, and never invents one", () => {
    // The shell refuses a request tagged with a generation it did not issue, so a
    // page that added one here would be refused for the rest of its life.
    const first = selectScope(initialSessionState(), scopeA, 1);
    const second = selectScope(first, scopeB, 1);

    expect(second.generation).toBe(1);
    expect(second.scope).toEqual(scopeB);
    expect(readRequest(second)?.request).toEqual({ scope: scopeB, generation: 1 });
  });

  it("moves its own epoch on a pair change, which is what invalidates answers", () => {
    const first = selectScope(initialSessionState(), scopeA, 1);
    const second = selectScope(first, scopeB, 1);

    expect(second.epoch).toBeGreaterThan(first.epoch);
  });

  it("keeps the host's zero rather than treating it as 'no generation'", () => {
    // The desktop's counter starts at zero and accepts zero; a page that refused
    // to ask until a bump would show an empty session on every fresh window.
    const state = selectScope(initialSessionState(), scopeA, 0);

    expect(state.generation).toBe(0);
    expect(readRequest(state)?.request).toEqual({ scope: scopeA, generation: 0 });
  });

  it("follows the host backwards after a restart instead of holding a higher number", () => {
    const state = readyState(scopeA, 5, "/work/a");
    const restarted = selectScope(state, scopeA, 1);

    expect(restarted.generation).toBe(1);
    expect(restarted.reading).toBeNull();
    expect(restarted.epoch).toBeGreaterThan(state.epoch);
  });

  it("keeps the confirmed reading when the same pair is re-selected at the same generation", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const again = selectScope(state, scopeA, 1);

    expect(again).toBe(state);
    expect(again.reading?.cwd).toBe("/work/a");
  });

  it("drops the reading when the host reports a reconnect with a higher generation", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const reconnected = selectScope(state, scopeA, 2);

    expect(reconnected.reading).toBeNull();
    expect(reconnected.load).toBe("idle");
  });

  it("clears everything when the pair is removed", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const cleared = selectScope(state, null, 1);

    expect(cleared.scope).toBeNull();
    expect(cleared.reading).toBeNull();
    expect(cleared.load).toBe("idle");
  });
});

describe("settleRead", () => {
  it("applies an answer for the pair on screen", () => {
    const state = selectScope(initialSessionState(), scopeA, 1);
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleRead(state, request, {
      ok: true,
      value: readingFor(scopeA, 1, "/work/a"),
    });

    expect(settled.load).toBe("ready");
    expect(settled.reading?.cwd).toBe("/work/a");
  });

  it("drops an answer that arrived after the pair changed, and says so", () => {
    const onA = selectScope(initialSessionState(), scopeA, 1);
    const requestA = readRequest(onA);
    if (requestA === null) throw new Error("the fixture needs a readable scope");

    const movedToB = selectScope(onA, scopeB, 1);
    const settled = settleRead(movedToB, requestA, {
      ok: true,
      value: readingFor(scopeA, 1, "/work/a"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.discarded?.received).toEqual(scopeA);
    expect(settled.discarded?.expected).toEqual(scopeB);
  });

  it("applies the strict host's answer for a pair it just switched to", () => {
    // The desktop's exact check: it refuses a request whose generation is not the
    // one it is serving, and it stamps its answer with that same number. A page
    // that invented a higher generation here would be refused, and would discard
    // the answer it did get, forever.
    const onA = selectScope(initialSessionState(), scopeA, 1);
    const onB = selectScope(onA, scopeB, 1);
    const ticket = readRequest(onB);

    if (ticket === null) throw new Error("the fixture needs a readable scope");

    expect(ticket.request.generation).toBe(1);

    const settled = settleRead(onB, ticket, { ok: true, value: readingFor(scopeB, 1, "/work/b") });

    expect(settled.load).toBe("ready");
    expect(settled.reading?.cwd).toBe("/work/b");
    expect(settled.discarded).toBeNull();
  });

  it("keeps an earlier answer out after A -> B -> A, though pair and generation match", () => {
    // Nothing else can tell these apart: the scope is the same and the host's
    // generation never moved, so only the local epoch marks the question.
    const onA = selectScope(initialSessionState(), scopeA, 1);
    const ticketA = readRequest(onA);

    if (ticketA === null) throw new Error("the fixture needs a readable scope");

    const onB = selectScope(onA, scopeB, 1);
    const backOnA = selectScope(onB, scopeA, 1);
    const settled = settleRead(backOnA, ticketA, {
      ok: true,
      value: readingFor(scopeA, 1, "/work/a-early"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.discarded).not.toBeNull();
    expect(settled.discarded?.expected).toEqual(scopeA);

    // The question that is on screen now still settles normally.
    const current = readRequest(backOnA);

    if (current === null) throw new Error("the fixture needs a readable scope");

    const now = settleRead(backOnA, current, {
      ok: true,
      value: readingFor(scopeA, 1, "/work/a-now"),
    });

    expect(now.reading?.cwd).toBe("/work/a-now");
  });

  it("drops an answer stamped with a stale generation even for the current pair", () => {
    const state = selectScope(initialSessionState(), scopeA, 3);
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleRead(state, request, {
      ok: true,
      value: readingFor(scopeA, 2, "/work/stale"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.discarded).not.toBeNull();
  });

  it("drops an answer whose reading names another pair, even when the request matches", () => {
    const state = selectScope(initialSessionState(), scopeA, 1);
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleRead(state, request, {
      ok: true,
      value: readingFor(scopeB, 1, "/work/b"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.discarded?.received).toEqual(scopeB);
  });

  it("counts repeated discards instead of swallowing the second one", () => {
    const state = selectScope(initialSessionState(), scopeA, 1);
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const once = settleRead(state, request, { ok: true, value: readingFor(scopeB, 1, "/b") });
    const twice = settleRead(once, request, { ok: true, value: readingFor(scopeB, 1, "/b") });

    expect(twice.discarded?.seq).toBe(2);
  });

  it("keeps the previous reading when a read fails", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleRead(state, request, {
      ok: false,
      failure: { phase: "read", detail: null },
    });

    expect(settled.load).toBe("failed");
    expect(settled.reading?.cwd).toBe("/work/a");
  });
});

describe("writes", () => {
  it("will not start without a pair", () => {
    const state = beginWrite(initialSessionState(), "cwd");

    expect(state.pending).toBe("none");
    expect(cwdWriteRequest(state, "/work/a")).toBeNull();
    expect(toolsetWriteRequest(state, "auto")).toBeNull();
    expect(modeWriteRequest(state, "acceptEdits")).toBeNull();
    expect(modeWriteRequest(state, "")).toBeNull();
  });

  it("builds a ticket whose wire half carries only the host's generation", () => {
    const state = selectScope(initialSessionState(), scopeA, 2);

    expect(cwdWriteRequest(state, "/work/next")).toEqual({
      request: { scope: scopeA, generation: 2, cwd: "/work/next" },
      epoch: state.epoch,
    });
    expect(toolsetWriteRequest(state, "auto")).toEqual({
      request: { scope: scopeA, generation: 2, preference: "auto" },
      epoch: state.epoch,
    });
    expect(modeWriteRequest(state, "acceptEdits")).toEqual({
      request: { scope: scopeA, generation: 2, mode: "acceptEdits" },
      epoch: state.epoch,
    });
  });

  it("refuses a second write while one is travelling", () => {
    const state = beginWrite(selectScope(initialSessionState(), scopeA, 1), "cwd");
    const second = beginWrite(state, "toolset");

    expect(second.pending).toBe("cwd");
  });

  it("replaces the reading with the host's re-read after a confirmed write", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const travelling = beginWrite(state, "cwd");
    const request = cwdWriteRequest(travelling, "/work/b");
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleWrite(travelling, request, "cwd", {
      ok: true,
      value: readingFor(scopeA, 1, "/work/b"),
    });

    expect(settled.pending).toBe("none");
    expect(settled.reading?.cwd).toBe("/work/b");
  });

  it("keeps the value in force when the write was refused", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const travelling = beginWrite(state, "toolset");
    const request = toolsetWriteRequest(travelling, "none");
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleWrite(travelling, request, "toolset", {
      ok: false,
      failure: { phase: "save", detail: "refused" },
    });

    expect(settled.pending).toBe("none");
    expect(settled.reading?.toolsetPreference).toBe("auto");
    expect(settled.failure?.phase).toBe("save");
    expect(settled.unconfirmed).toBeNull();
  });

  it("reports an accepted-but-unconfirmed write as unconfirmed, not as a refusal", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const travelling = beginWrite(state, "cwd");
    const request = cwdWriteRequest(travelling, "/work/b");
    if (request === null) throw new Error("the fixture needs a readable scope");

    const settled = settleWrite(travelling, request, "cwd", {
      ok: false,
      failure: { phase: "effect", detail: null },
    });

    expect(settled.unconfirmed?.phase).toBe("effect");
    expect(settled.failure).toBeNull();
    expect(settled.reading?.cwd).toBe("/work/a");
    expect(settled.pending).toBe("none");
  });

  it("does not settle a write after A -> B -> A", () => {
    const onA = selectScope(initialSessionState(), scopeA, 1);
    const travelling = beginWrite(onA, "cwd");
    const ticket = cwdWriteRequest(travelling, "/work/b");

    if (ticket === null) throw new Error("the fixture needs a readable scope");

    const onB = selectScope(travelling, scopeB, 1);
    const backOnA = selectScope(onB, scopeA, 1);
    const settled = settleWrite(backOnA, ticket, "cwd", {
      ok: true,
      value: readingFor(scopeA, 1, "/work/b"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.pending).toBe("none");
    expect(settled.discarded).not.toBeNull();
  });

  it("drops a write's answer that arrived after the pair changed", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const travelling = beginWrite(state, "cwd");
    const request = cwdWriteRequest(travelling, "/work/b");
    if (request === null) throw new Error("the fixture needs a readable scope");

    const movedToB = selectScope(travelling, scopeB, 1);
    const settled = settleWrite(movedToB, request, "cwd", {
      ok: true,
      value: readingFor(scopeA, 1, "/work/b"),
    });

    expect(settled.reading).toBeNull();
    expect(settled.discarded).not.toBeNull();
    expect(settled.pending).toBe("none");
  });
});

describe("what the surface may draw", () => {
  it("does not claim there are no rules before anything was read", () => {
    expect(rulesOf(initialSessionState()).state).toBe("unreadable");
  });

  it("does not claim there is no toolset catalogue before anything was read", () => {
    expect(toolsetsOf(initialSessionState()).state).toBe("absent");
  });

  it("keeps an empty rule list apart from an unreadable one", () => {
    const state = readyState(scopeA, 1, "/work/a");
    const reading: SessionReading = {
      ...readingFor(scopeA, 1, "/work/a"),
      rules: { state: "none" },
    };
    const withNone = settleRead(state, readRequest(state)!, { ok: true, value: reading });

    expect(rulesOf(withNone).state).toBe("none");

    const withUnreadable = settleRead(state, readRequest(state)!, {
      ok: true,
      value: {
        ...readingFor(scopeA, 1, "/work/a"),
        rules: { state: "unreadable", reason: "no-scope" },
      },
    });

    expect(rulesOf(withUnreadable).state).toBe("unreadable");
  });
});

describe("a failed read and a stale answer are different states", () => {
  it("records the failure for the current pair", () => {
    const state = selectScope(initialSessionState(), scopeA, 1);
    const request = readRequest(state);
    if (request === null) throw new Error("the fixture needs a readable scope");

    const result: Settled<SessionReading> = {
      ok: false,
      failure: { phase: "read", detail: "no-scope" },
    };
    const settled = settleRead(state, request, result);

    expect(settled.load).toBe("failed");
    expect(settled.discarded).toBeNull();
  });
});
