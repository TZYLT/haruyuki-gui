/**
 * The recall index's rules, tested without React.
 *
 * The kata is the cancel matrix: every combination of what the request reported
 * and what the re-read says, with the re-read winning each time. A test that only
 * covered "request says cancelled, read says cancelled" would pass while the
 * surface claimed a stop the engine never performed.
 */

import { describe, expect, it } from "vitest";

import {
  commandNotice,
  initialRecallIndexState,
  isBuildRunning,
  isIndexEmpty,
  isTransientCancelNotice,
  noticeAfterRead,
  readStateOf,
  scopeKeyOf,
  type RecallNotice,
} from "./index-state.js";
import { build, scope, space, status } from "./test-fixtures.js";

describe("recall scope key", () => {
  it("distinguishes two agents in the same conversation", () => {
    expect(scopeKeyOf(scope({ agentId: "agent-a" }))).not.toBe(
      scopeKeyOf(scope({ agentId: "agent-b" })),
    );
  });

  it("distinguishes two conversations of one agent", () => {
    expect(scopeKeyOf(scope({ conversationId: "conversation-1" }))).not.toBe(
      scopeKeyOf(scope({ conversationId: "conversation-2" })),
    );
  });

  it("starts in the loading state for the scope it was given", () => {
    const state = initialRecallIndexState("agent-a\u0000conversation-1");

    expect(state.read.kind).toBe("loading");
    expect(state.busy).toBe("read");
    expect(state.cancelArmed).toBe(false);
  });
});

describe("recall status predicates", () => {
  it("calls a disabled status with an existing space non-empty", () => {
    expect(isIndexEmpty(status({ enabled: false, space: space(), build: build() }))).toBe(false);
  });

  it("calls a status with no space, no build and the switch off empty", () => {
    expect(isIndexEmpty(status({ enabled: false, space: null, build: null }))).toBe(true);
  });

  it("reads a running build as running and a completed one as not", () => {
    expect(isBuildRunning(status({ build: build({ phase: "running" }) }))).toBe(true);
    expect(isBuildRunning(status({ build: build({ phase: "completed" }) }))).toBe(false);
    expect(isBuildRunning(status({ build: null }))).toBe(false);
  });
});

describe("read state", () => {
  it("keeps the engine's failure text on the error arm", () => {
    const state = readStateOf({
      ok: false,
      error: { code: "READ_FAILED", message: "engine says no" },
    });

    expect(state.kind).toBe("error");
    if (state.kind === "error") expect(state.error.message).toBe("engine says no");
  });
});

describe("notices after a command", () => {
  it("reports an accepted enable, and a started build separately", () => {
    const read = { ok: true as const, status: status({ enabled: true }) };

    expect(commandNotice("enable", { ok: true }, read)).toEqual({ kind: "enabled" });
    expect(commandNotice("enable", { ok: true, started: true }, read)).toEqual({
      kind: "enable-started-build",
    });
  });

  it("reports a refused command with the engine's sentence", () => {
    const read = { ok: true as const, status: status() };
    const notice = commandNotice(
      "build",
      { ok: false, error: { code: "BUSY", message: "another build owns the space" } },
      read,
    );

    expect(notice).toEqual({ kind: "action-failed", message: "another build owns the space" });
  });

  it("reports a build the engine accepted but did not start, with its reason", () => {
    const read = { ok: true as const, status: status({ build: null }) };
    const notice = commandNotice(
      "build",
      {
        ok: true,
        started: false,
        reason: "An embedding build is already running in this process.",
      },
      read,
    );

    expect(notice).toEqual({
      kind: "build-not-started",
      reason: "An embedding build is already running in this process.",
    });
  });

  it("lets the re-read decide a cancel in all four combinations", () => {
    const cancelled = {
      ok: true as const,
      status: status({ build: build({ phase: "cancelled" }) }),
    };
    const running = { ok: true as const, status: status({ build: build({ phase: "running" }) }) };

    // The request said it cancelled, and the read agrees.
    expect(commandNotice("cancel", { ok: true }, cancelled)).toEqual({
      kind: "cancel-outcome",
      phase: "cancelled",
    });
    // The request said it cancelled, but the read still says running.
    expect(commandNotice("cancel", { ok: true }, running)).toEqual({
      kind: "cancel-outcome",
      phase: "running",
    });
    // The request was refused while the build had already stopped.
    expect(
      commandNotice(
        "cancel",
        { ok: false, error: { code: "RACE", message: "No embedding build is running." } },
        cancelled,
      ),
    ).toEqual({ kind: "cancel-outcome", phase: "cancelled" });
    // The request was refused, and the read shows the build still running.
    expect(
      commandNotice(
        "cancel",
        { ok: false, error: { code: "RACE", message: "No embedding build is running." } },
        running,
      ),
    ).toEqual({ kind: "cancel-outcome", phase: "running" });
  });

  it("does not call a cancel confirmed when the re-read failed", () => {
    expect(
      commandNotice(
        "cancel",
        { ok: true },
        { ok: false, error: { code: "READ_FAILED", message: "" } },
      ),
    ).toEqual({ kind: "cancel-read-failed" });
  });

  it("reports a build that disappeared between the request and the read", () => {
    const read = { ok: true as const, status: status({ build: null }) };

    expect(commandNotice("cancel", { ok: true }, read)).toEqual({
      kind: "cancel-outcome",
      phase: null,
    });
  });
});

describe("notice after a plain read", () => {
  const warning: RecallNotice = { kind: "cancel-outcome", phase: "running" };
  const unconfirmed: RecallNotice = { kind: "cancel-read-failed" };

  it("clears a still-running cancellation warning when a later read is terminal", () => {
    for (const phase of ["cancelled", "completed", "failed"] as const) {
      const read = { ok: true as const, status: status({ build: build({ phase }) }) };

      expect(noticeAfterRead(warning, read)).toBeNull();
      expect(noticeAfterRead(unconfirmed, read)).toBeNull();
    }
  });

  it("clears the warning when the later read reports no build at all", () => {
    expect(noticeAfterRead(warning, { ok: true, status: status({ build: null }) })).toBeNull();
  });

  it("keeps the warning while the later read still says running", () => {
    const read = { ok: true as const, status: status({ build: build({ phase: "running" }) }) };

    expect(noticeAfterRead(warning, read)).toBe(warning);
    expect(noticeAfterRead(unconfirmed, read)).toBe(unconfirmed);
  });

  it("keeps the warning when the later read failed, because nothing is definitive", () => {
    const read = { ok: false as const, error: { code: "READ_FAILED", message: "no port" } };

    expect(noticeAfterRead(warning, read)).toBe(warning);
    expect(noticeAfterRead(unconfirmed, read)).toBe(unconfirmed);
  });

  it("never clears a real action failure", () => {
    const failure: RecallNotice = { kind: "action-failed", message: "the engine refused it" };
    const read = { ok: true as const, status: status({ build: build({ phase: "cancelled" }) }) };

    expect(isTransientCancelNotice(failure)).toBe(false);
    expect(noticeAfterRead(failure, read)).toBe(failure);
  });
});
