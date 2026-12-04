/**
 * The experiments state machine, tested without React.
 *
 * The kata is the same protocol as secrets, on a switchboard: a write's reply is a
 * receipt, and only a fresh read that agrees with the requested state becomes
 * `confirmed`. The cases pin both directions of disagreement -- the read still
 * says off after "turn on", and the read still says on after "turn off" -- plus a
 * failed verification read, because an environment variable pinning a feature is
 * exactly the situation where the reply and the outcome differ.
 */

import { describe, expect, it } from "vitest";

import type { SettingsFailure, Settled } from "../settings-main/contract.js";
import {
  beginExperimentRequest,
  beginExperimentToggle,
  experimentBusyToggle,
  experimentPendingRequest,
  experimentRowsOf,
  experimentWriteNotice,
  initialExperimentSettingsState,
  retryExperimentRead,
  selectExperimentScope,
  settleExperimentRequest,
  settleExperimentToggle,
  type ExperimentRow,
  type ExperimentSettingsState,
  type ExperimentTicket,
  type ExperimentToggle,
} from "./experiment-settings-state.js";

/** One settled success. */
function ok<T>(value: T): Settled<T> {
  return { ok: true, value };
}

/** One settled failure. */
function failed<T>(failure: SettingsFailure): Settled<T> {
  return { ok: false, failure };
}

/** A failure for a phase. */
function failure(phase: SettingsFailure["phase"], detail: string | null = null): SettingsFailure {
  return { phase, detail };
}

/** One row with a fixed state. */
function row(id: string, enabled: boolean): ExperimentRow {
  return {
    id,
    label: id,
    description: `${id} description`,
    envVar: null,
    enabled,
    source: "override",
  };
}

/** The read ticket the state owes, asserted to exist. */
function readTicket(state: ExperimentSettingsState): ExperimentTicket {
  const ticket = experimentPendingRequest(state);

  if (ticket === null) throw new Error("expected a pending request");

  return ticket;
}

/** Walk a state through one agreed read. */
function readyState(
  rows: readonly ExperimentRow[],
  scopeKey = "device-1",
): ExperimentSettingsState {
  const initial = initialExperimentSettingsState(scopeKey);
  const ticket = readTicket(initial);

  return settleExperimentRequest(beginExperimentRequest(initial, ticket), ticket, ok(rows));
}

/** Walk a ready state into its verification read. */
function afterAcceptedToggle(
  state: ExperimentSettingsState,
  toggle: ExperimentToggle,
): ExperimentSettingsState {
  const saving = beginExperimentToggle(state, toggle);

  return settleExperimentToggle(saving, ok([row(toggle.id, toggle.enabled)]));
}

/** Settle the verification read with the given rows. */
function verify(
  state: ExperimentSettingsState,
  rows: readonly ExperimentRow[],
): ExperimentSettingsState {
  const ticket = readTicket(state);

  return settleExperimentRequest(beginExperimentRequest(state, ticket), ticket, ok(rows));
}

describe("experiment read", () => {
  it("asks for the switchboard without an agent scope", () => {
    const state = initialExperimentSettingsState("device-1");
    const ticket = readTicket(state);

    expect(ticket).toMatchObject({ scopeKey: "device-1", epoch: 0, purpose: "read" });
    expect("agentId" in ticket).toBe(false);
  });

  it("sorts and de-duplicates the rows a read reports", () => {
    // A duplicate id keeps the last row the answer carried, and the drawn order
    // is by id rather than arrival order.
    const state = readyState([row("b", false), row("a", true), row("a", false), row("", true)]);

    expect(experimentRowsOf(state).map((candidate) => candidate.id)).toEqual(["a", "b"]);
    expect(experimentRowsOf(state)[0]).toMatchObject({ enabled: false });
  });

  it("keeps the confirmed rows when a later read fails, and reads again on request", () => {
    const reading = readyState([row("diffs", true)]);
    const ticket = readTicket({ ...reading, read: { phase: "idle", failure: null } });
    const failedRead = settleExperimentRequest(
      beginExperimentRequest(reading, ticket),
      ticket,
      failed(failure("read", "offline")),
    );

    expect(failedRead.read.phase).toBe("failed");
    expect(experimentRowsOf(failedRead).map((candidate) => candidate.id)).toEqual(["diffs"]);
    expect(experimentPendingRequest(failedRead)).toBeNull();
    expect(experimentPendingRequest(retryExperimentRead(failedRead))).toMatchObject({
      purpose: "read",
    });
  });

  it("drops an answer that belongs to the context shown before", () => {
    const initial = initialExperimentSettingsState("device-1");
    const stale = readTicket(initial);
    const switched = selectExperimentScope(initial, "device-2");
    const settled = settleExperimentRequest(
      beginExperimentRequest(switched, stale),
      stale,
      ok([row("diffs", true)]),
    );

    expect(experimentRowsOf(settled)).toEqual([]);
    expect(experimentPendingRequest(settled)).toMatchObject({ scopeKey: "device-2" });
  });
});

describe("experiment write", () => {
  it("refuses to start before the board has been read", () => {
    const idle = initialExperimentSettingsState("device-1");

    expect(beginExperimentToggle(idle, { id: "diffs", enabled: true })).toBe(idle);
  });

  it("does not move the drawn switch on the press", () => {
    const ready = readyState([row("diffs", false)]);
    const saving = beginExperimentToggle(ready, { id: "diffs", enabled: true });

    expect(saving.write.kind).toBe("saving");
    expect(experimentRowsOf(saving)[0]).toMatchObject({ enabled: false });
    expect(experimentBusyToggle(saving)).toEqual({ id: "diffs", enabled: true });
  });

  it("does not treat an accepted reply as the outcome", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });

    expect(verifying.write.kind).toBe("verifying");
    expect(experimentRowsOf(verifying)[0]).toMatchObject({ enabled: false });
    expect(experimentPendingRequest(verifying)).toMatchObject({ purpose: "verify" });
  });

  it("fails the write when the host refuses it", () => {
    const saving = beginExperimentToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });
    const refused = settleExperimentToggle(saving, failed(failure("save", "not allowed")));

    expect(refused.write.kind).toBe("failed");
    expect(experimentWriteNotice(refused)).toMatchObject({ kind: "failed" });
    expect(experimentPendingRequest(refused)).toBeNull();
  });

  it("confirms a switch the re-read shows in the requested state", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });
    const confirmed = verify(verifying, [row("diffs", true)]);

    expect(confirmed.write.kind).toBe("confirmed");
    expect(experimentRowsOf(confirmed)[0]).toMatchObject({ enabled: true });
    expect(experimentWriteNotice(confirmed)).toEqual({ kind: "confirmed" });
  });

  it("says unconfirmed when the re-read still shows the switch off", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });
    const unconfirmed = verify(verifying, [row("diffs", false)]);

    expect(unconfirmed.write).toMatchObject({ kind: "unconfirmed", mismatched: ["diffs"] });
    expect(experimentWriteNotice(unconfirmed)).toMatchObject({ kind: "unconfirmed" });
  });

  it("says unconfirmed when the re-read still shows the switch on", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", true)]), {
      id: "diffs",
      enabled: false,
    });
    const unconfirmed = verify(verifying, [row("diffs", true)]);

    expect(unconfirmed.write).toMatchObject({ kind: "unconfirmed", mismatched: ["diffs"] });
    expect(experimentRowsOf(unconfirmed)[0]).toMatchObject({ enabled: true });
  });

  it("says unconfirmed when the experiment vanished from the re-read", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });
    const unconfirmed = verify(verifying, [row("memory_palace", true)]);

    expect(unconfirmed.write).toMatchObject({ kind: "unconfirmed", mismatched: ["diffs"] });
  });

  it("says unconfirmed when the verification read itself fails", () => {
    const verifying = afterAcceptedToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });
    const ticket = readTicket(verifying);
    const unconfirmed = settleExperimentRequest(
      beginExperimentRequest(verifying, ticket),
      ticket,
      failed(failure("read", "offline")),
    );

    expect(unconfirmed.write).toMatchObject({
      kind: "unconfirmed",
      failure: { phase: "effect", detail: "offline" },
    });
  });

  it("keeps one write at a time", () => {
    const saving = beginExperimentToggle(readyState([row("diffs", false)]), {
      id: "diffs",
      enabled: true,
    });

    expect(beginExperimentToggle(saving, { id: "diffs", enabled: false })).toBe(saving);
  });

  it("ignores a toggle with no id", () => {
    const ready = readyState([row("diffs", false)]);

    expect(beginExperimentToggle(ready, { id: "", enabled: true })).toBe(ready);
  });
});
