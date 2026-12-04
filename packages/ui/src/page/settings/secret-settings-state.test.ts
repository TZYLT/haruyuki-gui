/**
 * The secrets state machine, tested without React.
 *
 * The kata is the write protocol: an accepted apply is not a saved key, and the
 * only path to `confirmed` is a read that agrees with the plan. The cases below
 * pin every branch of that path -- refusal, missing key, key that would not go
 * away, and a failed verification read -- because a machine that confirmed on the
 * reply would pass a "save works" test while showing a state it never observed.
 *
 * The last case is about secret discipline: it feeds a value-shaped string
 * through the reply and asserts it changes nothing, because the reply's names are
 * the request's account of itself and not evidence about the list.
 */

import { describe, expect, it } from "vitest";

import type { SettingsFailure, Settled } from "../settings-main/contract.js";
import {
  beginSecretApply,
  beginSecretRequest,
  initialSecretSettingsState,
  retrySecretRead,
  secretBusyPlan,
  secretPendingRequest,
  secretRowsOf,
  secretWriteNotice,
  selectSecretAgent,
  settleSecretApply,
  settleSecretRequest,
  type SecretApplyPlan,
  type SecretKeyRow,
  type SecretSettingsState,
  type SecretTicket,
} from "./secret-settings-state.js";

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

/** The read ticket the state owes, asserted to exist. */
function readTicket(state: SecretSettingsState): SecretTicket {
  const ticket = secretPendingRequest(state);

  if (ticket === null) throw new Error("expected a pending request");

  return ticket;
}

/** Walk a ready state through one agreed read. */
function readyState(agentId = "agent-a", keys: readonly string[] = []): SecretSettingsState {
  const initial = initialSecretSettingsState(agentId);
  const ticket = readTicket(initial);
  const loading = beginSecretRequest(initial, ticket);
  const rows: readonly SecretKeyRow[] = keys.map((key) => ({ key }));

  return settleSecretRequest(loading, ticket, ok(rows));
}

/** One plan with both halves. */
function plan(setKeys: readonly string[], unsetKeys: readonly string[] = []): SecretApplyPlan {
  return { setKeys, unsetKeys };
}

/** Walk a ready state into its verification read. */
function afterAcceptedApply(
  state: SecretSettingsState,
  applied: SecretApplyPlan,
): SecretSettingsState {
  const saving = beginSecretApply(state, applied);

  return settleSecretApply(saving, ok(["ignored-by-design"]));
}

describe("secret read", () => {
  it("asks for the list as soon as it has an agent", () => {
    const state = initialSecretSettingsState("agent-a");
    const ticket = readTicket(state);

    expect(ticket).toMatchObject({ agentId: "agent-a", epoch: 0, purpose: "read" });
    expect(state.read.phase).toBe("idle");
  });

  it("sorts and de-duplicates the rows a read reports", () => {
    const state = readyState("agent-a", ["b", "a", "b", ""]);

    expect(secretRowsOf(state).map((row) => row.key)).toEqual(["a", "b"]);
  });

  it("keeps the confirmed rows when a later read fails, and reads again on request", () => {
    const reading = readyState("agent-a", ["token"]);
    const ticket = readTicket({ ...reading, read: { phase: "idle", failure: null } });
    const loading = beginSecretRequest(reading, ticket);
    const failedRead = settleSecretRequest(loading, ticket, failed(failure("read", "offline")));

    expect(failedRead.read.phase).toBe("failed");
    expect(secretRowsOf(failedRead).map((row) => row.key)).toEqual(["token"]);
    expect(secretPendingRequest(failedRead)).toBeNull();

    const retried = retrySecretRead(failedRead);

    expect(secretPendingRequest(retried)).toMatchObject({ purpose: "read" });
  });

  it("drops an answer that belongs to the agent shown before", () => {
    const initial = initialSecretSettingsState("agent-a");
    const stale = readTicket(initial);
    const switched = selectSecretAgent(initial, "agent-b");
    const settled = settleSecretRequest(
      beginSecretRequest(switched, stale),
      stale,
      ok([{ key: "from-agent-a" }]),
    );

    expect(secretRowsOf(settled)).toEqual([]);
    expect(settled.read.phase).toBe("idle");
    expect(secretPendingRequest(settled)).toMatchObject({ agentId: "agent-b", purpose: "read" });
  });
});

describe("secret apply", () => {
  it("refuses to start before the list has been read", () => {
    const idle = initialSecretSettingsState("agent-a");

    expect(beginSecretApply(idle, plan(["token"]))).toBe(idle);
  });

  it("records only the key names of the batch it sends", () => {
    const saving = beginSecretApply(readyState(), plan([" token ", "token"]));

    expect(saving.write).toMatchObject({ kind: "saving", plan: { setKeys: ["token"] } });
    expect(JSON.stringify(saving)).not.toContain("value");
  });

  it("refuses a plan that touches nothing", () => {
    const ready = readyState();

    expect(beginSecretApply(ready, plan(["  "]))).toBe(ready);
    expect(beginSecretApply(ready, plan([], []))).toBe(ready);
  });

  it("treats a key named in both halves as a set", () => {
    const saving = beginSecretApply(readyState(), plan(["token"], ["token"]));

    expect(saving.write).toMatchObject({
      kind: "saving",
      plan: { setKeys: ["token"], unsetKeys: [] },
    });
  });

  it("does not treat an accepted reply as the outcome", () => {
    const verifying = afterAcceptedApply(readyState(), plan(["token"]));

    expect(verifying.write.kind).toBe("verifying");
    expect(secretPendingRequest(verifying)).toMatchObject({ purpose: "verify" });
  });

  it("fails the write when the host refuses it", () => {
    const saving = beginSecretApply(readyState(), plan(["token"]));
    const refused = settleSecretApply(saving, failed(failure("save", "not allowed")));

    expect(refused.write.kind).toBe("failed");
    expect(secretWriteNotice(refused)).toMatchObject({ kind: "failed" });
    expect(secretPendingRequest(refused)).toBeNull();
  });

  it("confirms only when the verification read shows the key present", () => {
    const verifying = afterAcceptedApply(readyState("agent-a", ["old"]), plan(["token"]));
    const ticket = readTicket(verifying);
    const loading = beginSecretRequest(verifying, ticket);
    const confirmed = settleSecretRequest(loading, ticket, ok([{ key: "old" }, { key: "token" }]));

    expect(confirmed.write.kind).toBe("confirmed");
    expect(secretRowsOf(confirmed).map((row) => row.key)).toEqual(["old", "token"]);
    expect(secretWriteNotice(confirmed)).toEqual({ kind: "confirmed" });
  });

  it("confirms a removal only when the verification read shows the key gone", () => {
    const verifying = afterAcceptedApply(readyState("agent-a", ["old"]), plan([], ["old"]));
    const ticket = readTicket(verifying);
    const loading = beginSecretRequest(verifying, ticket);
    const confirmed = settleSecretRequest(loading, ticket, ok([]));

    expect(confirmed.write.kind).toBe("confirmed");
    expect(secretRowsOf(confirmed)).toEqual([]);
  });

  it("says unconfirmed when the key it stored is missing from the read", () => {
    const verifying = afterAcceptedApply(readyState(), plan(["token"]));
    const ticket = readTicket(verifying);
    const loading = beginSecretRequest(verifying, ticket);
    const unconfirmed = settleSecretRequest(loading, ticket, ok([]));

    expect(unconfirmed.write).toMatchObject({
      kind: "unconfirmed",
      mismatched: ["token"],
    });
    expect(secretWriteNotice(unconfirmed)).toMatchObject({ kind: "unconfirmed" });
  });

  it("says unconfirmed when a key it removed is still listed", () => {
    const verifying = afterAcceptedApply(readyState("agent-a", ["old"]), plan([], ["old"]));
    const ticket = readTicket(verifying);
    const loading = beginSecretRequest(verifying, ticket);
    const unconfirmed = settleSecretRequest(loading, ticket, ok([{ key: "old" }]));

    expect(unconfirmed.write).toMatchObject({ kind: "unconfirmed", mismatched: ["old"] });
  });

  it("says unconfirmed when the verification read itself fails", () => {
    const verifying = afterAcceptedApply(readyState(), plan(["token"]));
    const ticket = readTicket(verifying);
    const loading = beginSecretRequest(verifying, ticket);
    const unconfirmed = settleSecretRequest(loading, ticket, failed(failure("read", "offline")));

    expect(unconfirmed.write).toMatchObject({
      kind: "unconfirmed",
      failure: { phase: "effect", detail: "offline" },
    });
    expect(secretRowsOf(unconfirmed)).toEqual([]);
  });

  it("drops a verification answer that belongs to another epoch", () => {
    const verifying = afterAcceptedApply(readyState(), plan(["token"]));
    const ticket = readTicket(verifying);
    const switched = selectSecretAgent(verifying, "agent-b");
    const settled = settleSecretRequest(beginSecretRequest(switched, ticket), ticket, ok([]));

    expect(settled.write.kind).toBe("idle");
    expect(secretRowsOf(settled)).toEqual([]);
  });

  it("keeps one write at a time", () => {
    const saving = beginSecretApply(readyState(), plan(["token"]));

    expect(secretBusyPlan(saving)).toEqual({ setKeys: ["token"], unsetKeys: [] });
    expect(beginSecretApply(saving, plan(["other"]))).toBe(saving);
  });

  it("lets a second write start once the first is confirmed", () => {
    const confirming = afterAcceptedApply(readyState(), plan(["token"]));
    const ticket = readTicket(confirming);
    const confirmed = settleSecretRequest(
      beginSecretRequest(confirming, ticket),
      ticket,
      ok([{ key: "token" }]),
    );
    const second = beginSecretApply(confirmed, plan(["other"]));

    expect(second.write.kind).toBe("saving");
  });
});
