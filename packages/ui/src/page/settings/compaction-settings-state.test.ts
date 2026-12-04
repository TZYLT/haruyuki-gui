/**
 * The compaction settings state machine, tested without React.
 *
 * The kata is the save protocol: a requested value is not a stored one, and the
 * only path to a moved `value` is a `confirmed` outcome. The cases below pin
 * every branch of that path -- an unconfirmed save, a failed save, a re-read
 * that never arrived, and a late answer from another target -- because a machine
 * that adopted the requested value would pass a "save works" test while showing
 * a state it never observed.
 *
 * The other half is the local refusal: an out-of-range rate, a non-integer and a
 * mode this backend cannot run each stop before the host is called, which is the
 * only place the engine's store-it-anyway behaviour can be prevented.
 */

import { describe, expect, it } from "vitest";

import {
  COMPACTION_SETTINGS_STATE_LAYER,
  LOCAL_COMPACTION_MODE,
  MAX_COMPACTION_PERCENT,
  MIN_COMPACTION_PERCENT,
  beginCompactionRead,
  beginCompactionWrite,
  compactionBusy,
  compactionDraftOf,
  compactionPendingRead,
  compactionTargetOf,
  dismissCompactionWrite,
  initialCompactionSettingsState,
  parseCompactionDraft,
  retryCompactionRead,
  sameCompactionTarget,
  selectCompactionTarget,
  settleCompactionRead,
  settleCompactionWrite,
  type CompactionReadTicket,
  type CompactionSettingsState,
  type CompactionSettingsValue,
  type CompactionSettled,
  type CompactionTarget,
} from "./compaction-settings-state.js";

const HOME = "home-one";
const GENERATION = 4;

/** One confirmed reading, as the host would project it. */
const READING: CompactionSettingsValue = {
  mode: "sliding_window",
  modeSupported: true,
  percent: 30,
  prompt: "summarise the tail",
  clipChars: 4000,
};

/** The target the panel captured. */
function targetOf(agentId = "agent-a", home = HOME, generation = GENERATION): CompactionTarget {
  return { agentId, scope: { home, generation } };
}

/** One settled success. */
function ok<T>(value: T): CompactionSettled<T> {
  return { ok: true, value };
}

/** The read ticket the state owes, asserted to exist. */
function pendingTicket(state: CompactionSettingsState): CompactionReadTicket {
  const ticket = compactionPendingRead(state);

  if (ticket === null) throw new Error("expected a pending read");

  return ticket;
}

/** Walk a state through one agreed read. */
function readyState(reading: CompactionSettingsValue = READING): CompactionSettingsState {
  const initial = initialCompactionSettingsState(targetOf());
  const ticket = pendingTicket(initial);

  return settleCompactionRead(beginCompactionRead(initial, ticket), ticket, ok(reading));
}

describe("compaction target", () => {
  it("names the layer and keeps the offered rate in one place", () => {
    expect(COMPACTION_SETTINGS_STATE_LAYER).toBe("page/settings/compaction-settings-state");
    expect(LOCAL_COMPACTION_MODE).toBe("sliding_window");
    expect(MIN_COMPACTION_PERCENT).toBe(1);
    expect(MAX_COMPACTION_PERCENT).toBe(100);
  });

  it("has no target without both an agent and a connection", () => {
    expect(compactionTargetOf("", { home: HOME, generation: GENERATION })).toBeNull();
    expect(compactionTargetOf("agent-a", null)).toBeNull();
    expect(compactionTargetOf("agent-a", { home: HOME, generation: GENERATION })).toEqual(
      targetOf(),
    );
  });

  it("treats the same agent under the same connection as the same target", () => {
    expect(sameCompactionTarget(targetOf(), targetOf())).toBe(true);
    expect(sameCompactionTarget(targetOf(), targetOf("agent-b"))).toBe(false);
    expect(sameCompactionTarget(targetOf(), targetOf("agent-a", "home-two"))).toBe(false);
    expect(sameCompactionTarget(targetOf(), targetOf("agent-a", HOME, GENERATION + 1))).toBe(false);
    expect(sameCompactionTarget(null, null)).toBe(true);
    expect(sameCompactionTarget(targetOf(), null)).toBe(false);
  });

  it("starts clean when the agent changes and advances the epoch", () => {
    const ready = readyState();
    const next = selectCompactionTarget(ready, targetOf("agent-b"));

    expect(next.target).toEqual(targetOf("agent-b"));
    expect(next.epoch).toBe(ready.epoch + 1);
    expect(next.value).toBeNull();
    expect(next.read.phase).toBe("idle");
    expect(next.write.kind).toBe("idle");
  });

  it("keeps the state when the target is resubmitted as an equal value", () => {
    const ready = readyState();

    expect(selectCompactionTarget(ready, targetOf())).toBe(ready);
  });

  it("starts clean when the engine home or generation changes", () => {
    const ready = readyState();

    expect(selectCompactionTarget(ready, targetOf("agent-a", "home-two")).epoch).toBe(
      ready.epoch + 1,
    );
    expect(
      selectCompactionTarget(ready, targetOf("agent-a", HOME, GENERATION + 1)).value,
    ).toBeNull();
  });
});

describe("compaction read", () => {
  it("owes a read as soon as it has a target", () => {
    const state = initialCompactionSettingsState(targetOf());

    expect(pendingTicket(state)).toEqual({ target: targetOf(), epoch: 0 });
    expect(state.read.phase).toBe("idle");
  });

  it("owes no read without a target", () => {
    expect(compactionPendingRead(initialCompactionSettingsState(null))).toBeNull();
  });

  it("draws the reading once the answer arrives", () => {
    const state = readyState();

    expect(state.read.phase).toBe("ready");
    expect(state.value).toEqual(READING);
  });

  it("keeps the last confirmed value when a later read fails", () => {
    const ready = readyState();
    const ticket = { target: targetOf(), epoch: ready.epoch };
    const state = retryCompactionRead({
      ...ready,
      read: { phase: "failed", failure: { phase: "read", code: "UNKNOWN", detail: null } },
    });

    const settled = settleCompactionRead(beginCompactionRead(state, ticket), ticket, {
      ok: false,
      failure: { phase: "read", code: "NOT_CONNECTED", detail: "offline" },
    });

    expect(settled.value).toEqual(READING);
    expect(settled.read).toEqual({
      phase: "failed",
      failure: { phase: "read", code: "NOT_CONNECTED", detail: "offline" },
    });
  });

  it("drops a read that answers after the target moved", () => {
    const initial = initialCompactionSettingsState(targetOf());
    const ticket = pendingTicket(initial);
    const moved = selectCompactionTarget(initial, targetOf("agent-b"));

    expect(settleCompactionRead(moved, ticket, ok(READING))).toBe(moved);
  });

  it("drops a read that answers after the connection generation moved", () => {
    const initial = initialCompactionSettingsState(targetOf());
    const ticket = pendingTicket(initial);
    const moved = selectCompactionTarget(initial, targetOf("agent-a", HOME, GENERATION + 1));

    expect(beginCompactionRead(moved, ticket)).toBe(moved);
    expect(settleCompactionRead(moved, ticket, ok(READING))).toBe(moved);
  });

  it("retries only from a failed read", () => {
    const ready = readyState();

    expect(retryCompactionRead(ready)).toBe(ready);
    expect(
      retryCompactionRead({
        ...ready,
        read: { phase: "failed", failure: { phase: "read", code: "UNKNOWN", detail: null } },
      }).read.phase,
    ).toBe("idle");
  });
});

describe("compaction save", () => {
  it("starts only from a confirmed reading and records its ticket", () => {
    const initial = initialCompactionSettingsState(targetOf());

    expect(beginCompactionWrite(initial, { mode: null, percent: 50 })).toBe(initial);

    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: null, percent: 50 });

    expect(saving.write).toMatchObject({
      kind: "saving",
      change: { mode: null, percent: 50 },
      ticket: { target: targetOf(), epoch: ready.epoch },
    });
    expect(compactionBusy(saving)).toBe(true);
  });

  it("refuses a change with no field", () => {
    const ready = readyState();

    expect(beginCompactionWrite(ready, { mode: null, percent: null })).toBe(ready);
  });

  it("adopts the confirmed reading", () => {
    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: null, percent: 50 });
    const settled = settleCompactionWrite(
      saving,
      ok({
        kind: "confirmed",
        value: { ...READING, percent: 50 },
        changed: { mode: null, percent: 50 },
      }),
    );

    expect(settled.value?.percent).toBe(50);
    expect(settled.write).toMatchObject({ kind: "confirmed" });
    expect(compactionBusy(settled)).toBe(false);
  });

  it("rolls the value back and records what disagreed when the save is unconfirmed", () => {
    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: null, percent: 50 });
    const settled = settleCompactionWrite(
      saving,
      ok({
        kind: "unconfirmed",
        value: { ...READING, percent: 30 },
        changed: { mode: null, percent: 50 },
        mismatched: ["percent"],
      }),
    );

    expect(settled.value).toEqual(READING);
    expect(settled.write).toEqual({
      kind: "unconfirmed",
      change: { mode: null, percent: 50 },
      mismatched: ["percent"],
      couldNotReRead: false,
    });
  });

  it("says the re-read never arrived when the outcome carries no reading", () => {
    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: "sliding_window", percent: null });
    const settled = settleCompactionWrite(
      saving,
      ok({
        kind: "unconfirmed",
        value: null,
        changed: { mode: "sliding_window", percent: null },
        mismatched: [],
      }),
    );

    expect(settled.value).toEqual(READING);
    expect(settled.write).toMatchObject({ kind: "unconfirmed", couldNotReRead: true });
  });

  it("keeps the value when the save failed", () => {
    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: null, percent: 50 });
    const settled = settleCompactionWrite(saving, {
      ok: false,
      failure: { phase: "save", code: "REFUSED", detail: "not allowed" },
    });

    expect(settled.value).toEqual(READING);
    expect(settled.write).toEqual({
      kind: "failed",
      change: { mode: null, percent: 50 },
      failure: { phase: "save", code: "REFUSED", detail: "not allowed" },
    });
  });

  it("drops a save that answers after the target moved", () => {
    const ready = readyState();
    const saving = beginCompactionWrite(ready, { mode: null, percent: 50 });
    const moved = selectCompactionTarget(saving, targetOf("agent-b"));

    expect(
      settleCompactionWrite(
        moved,
        ok({
          kind: "confirmed",
          value: { ...READING, percent: 50 },
          changed: { mode: null, percent: 50 },
        }),
      ),
    ).toBe(moved);
  });

  it("dismisses a finished notice but never a travelling save", () => {
    const ready = readyState();
    const confirmed = settleCompactionWrite(
      beginCompactionWrite(ready, { mode: null, percent: 50 }),
      ok({
        kind: "confirmed",
        value: { ...READING, percent: 50 },
        changed: { mode: null, percent: 50 },
      }),
    );

    expect(dismissCompactionWrite(confirmed).write.kind).toBe("idle");

    const saving = beginCompactionWrite(readyState(), { mode: null, percent: 50 });

    expect(dismissCompactionWrite(saving)).toBe(saving);
  });
});

describe("compaction draft", () => {
  it("selects the supported mode and draws the stored rate", () => {
    expect(compactionDraftOf(READING)).toEqual({ mode: "sliding_window", percent: "30" });
    expect(compactionDraftOf({ ...READING, mode: null, percent: null })).toEqual({
      mode: null,
      percent: "",
    });
  });

  it("selects nothing when the stored mode is not one this backend runs", () => {
    expect(compactionDraftOf({ ...READING, mode: "all", modeSupported: false })).toEqual({
      mode: null,
      percent: "30",
    });
  });

  it("sends only the field that changed", () => {
    const value = READING;

    expect(parseCompactionDraft(value, { mode: "sliding_window", percent: "55" })).toEqual({
      ok: true,
      change: { mode: null, percent: 55 },
    });
    expect(
      parseCompactionDraft({ ...value, mode: null }, { mode: "sliding_window", percent: "30" }),
    ).toEqual({ ok: true, change: { mode: "sliding_window", percent: null } });
  });

  it("refuses a draft that changes nothing", () => {
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "30" })).toEqual({
      ok: false,
      problem: "unchanged",
    });
    expect(parseCompactionDraft(READING, { mode: null, percent: "" })).toEqual({
      ok: false,
      problem: "unchanged",
    });
  });

  it("refuses a rate that is not a whole number in range", () => {
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "3.5" })).toEqual({
      ok: false,
      problem: "percent-not-integer",
    });
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "abc" })).toEqual({
      ok: false,
      problem: "percent-not-integer",
    });
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "0" })).toEqual({
      ok: false,
      problem: "percent-out-of-range",
    });
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "101" })).toEqual({
      ok: false,
      problem: "percent-out-of-range",
    });
  });

  it("accepts the whole range and trims surrounding spaces", () => {
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: " 1 " })).toEqual({
      ok: true,
      change: { mode: null, percent: 1 },
    });
    expect(parseCompactionDraft(READING, { mode: "sliding_window", percent: "100" })).toEqual({
      ok: true,
      change: { mode: null, percent: 100 },
    });
  });

  it("refuses a mode this backend cannot run", () => {
    expect(parseCompactionDraft(READING, { mode: "all", percent: "30" })).toEqual({
      ok: false,
      problem: "mode-unavailable",
    });
  });

  it("refuses before a reading exists", () => {
    expect(parseCompactionDraft(null, { mode: "sliding_window", percent: "30" })).toEqual({
      ok: false,
      problem: "not-ready",
    });
  });
});
