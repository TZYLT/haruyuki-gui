// @vitest-environment node
/**
 * The autostart value machine: every transition is a pure function, so the
 * rules can be asserted without a renderer.
 *
 * The cases that matter are the two arms a settings switch usually hides: a
 * host that refuses while resolving (it answers with the state the machine
 * still holds) and a host that cannot be reached at all (the promise rejects).
 * The first must replace the drawn state with the read-back and quote the host's
 * reason; the second must leave the confirmed state untouched and quote the
 * rejection. One case covers the guarded no-request arms, which are what make a
 * repeated press free rather than a second machine call.
 */

import { describe, expect, it, vi } from "vitest";

import {
  autostartCanToggle,
  autostartChecked,
  autostartReason,
  beginAutostartRead,
  beginAutostartToggle,
  initialAutostartState,
  readAutostart,
  selectAutostartScope,
  settleAutostartRead,
  settleAutostartToggle,
  writeAutostart,
  type AutostartActions,
  type AutostartReading,
  type AutostartState,
} from "./autostart-state.js";

/** One confirmed reading of a supported home. */
const OFF: AutostartReading = {
  enabled: false,
  home: "C:\\Users\\reader\\Haruyuki",
  supported: true,
};

/** The same home, on. */
const ON: AutostartReading = { ...OFF, enabled: true };

/** A ready state drawn from one reading. */
function ready(view: AutostartReading, scope = "home-a"): AutostartState {
  return settleAutostartRead(initialAutostartState(scope), { kind: "reading", view });
}

/** A host whose two verbs are fakes. */
function actions(overrides: Partial<AutostartActions> = {}): AutostartActions {
  return {
    readAutostartState: vi.fn(async () => OFF),
    setAutostart: vi.fn(async () => ON),
    ...overrides,
  };
}

describe("the autostart state machine", () => {
  it("starts loading for the home it was bound to", () => {
    const state = initialAutostartState("home-a");

    expect(state.phase).toBe("loading");
    expect(state.scope).toBe("home-a");
    expect(state.view).toBeNull();
    expect(state.busy).toBe(false);
  });

  it("keeps a reading while the same home is shown", () => {
    const state = ready(OFF);

    expect(selectAutostartScope(state, "home-a")).toBe(state);
  });

  it("resets to loading for another home", () => {
    const state = selectAutostartScope(ready(OFF), "home-b");

    expect(state).toEqual(initialAutostartState("home-b"));
  });

  it("folds a read's answer into a ready state", () => {
    const state = ready(ON);

    expect(state.phase).toBe("ready");
    expect(state.view).toEqual(ON);
    expect(state.failure).toBeNull();
  });

  it("draws a read rejection as a failed phase and keeps the last reading", () => {
    const state = settleAutostartRead(ready(OFF), {
      kind: "failed",
      detail: "the bridge is unavailable",
    });

    expect(state.phase).toBe("failed");
    expect(state.failure).toBe("the bridge is unavailable");
    expect(state.view).toEqual(OFF);
    expect(autostartCanToggle(state)).toBe(false);
  });

  it("clears the previous notice when a read begins", () => {
    const written = settleAutostartToggle(beginAutostartToggle(ready(OFF), true), {
      kind: "reading",
      view: ON,
    });

    expect(written.notice).toEqual({ kind: "confirmed" });
    expect(beginAutostartRead(written).notice).toBeNull();
  });

  it("does not send a state the reading already holds", () => {
    const state = ready(OFF);

    expect(beginAutostartToggle(state, false)).toBe(state);
  });

  it("does not send while another write is outstanding", () => {
    const busy = beginAutostartToggle(ready(OFF), true);

    expect(beginAutostartToggle(busy, false)).toBe(busy);
  });

  it("does not send on an unsupported platform", () => {
    const unsupported = ready({ enabled: false, home: "", supported: false, reason: "no Windows" });

    expect(autostartCanToggle(unsupported)).toBe(false);
    expect(beginAutostartToggle(unsupported, true)).toBe(unsupported);
  });

  it("records the request and waits for the answer", () => {
    const busy = beginAutostartToggle(ready(OFF), true);

    expect(busy.busy).toBe(true);
    expect(busy.pending).toBe(true);
    expect(autostartChecked(busy)).toBe(false);
  });

  it("draws the answer to an applied write and confirms it", () => {
    const state = settleAutostartToggle(beginAutostartToggle(ready(OFF), true), {
      kind: "reading",
      view: ON,
    });

    expect(autostartChecked(state)).toBe(true);
    expect(state.busy).toBe(false);
    expect(state.notice).toEqual({ kind: "confirmed" });
  });

  it("draws a refused write as the read-back state and quotes the reason", () => {
    const state = settleAutostartToggle(beginAutostartToggle(ready(ON), false), {
      kind: "reading",
      view: {
        ...ON,
        reason: "The task could not be verified as this home's, so it was not deleted.",
      },
    });

    expect(autostartChecked(state)).toBe(true);
    expect(state.notice).toEqual({
      kind: "failed",
      detail: "The task could not be verified as this home's, so it was not deleted.",
    });
  });

  it("leaves the confirmed reading in place when the write rejects", () => {
    const state = settleAutostartToggle(beginAutostartToggle(ready(ON), false), {
      kind: "failed",
      detail: "Task Scheduler: Access is denied.",
    });

    expect(autostartChecked(state)).toBe(true);
    expect(state.view).toEqual(ON);
    expect(state.busy).toBe(false);
    expect(state.notice).toEqual({ kind: "failed", detail: "Task Scheduler: Access is denied." });
  });

  it("reports the host's reason only when it is not blank", () => {
    expect(autostartReason(ready(OFF))).toBeNull();
    expect(autostartReason(ready({ ...OFF, reason: "   " }))).toBeNull();
    expect(autostartReason(ready({ ...OFF, reason: "the task reads as unknown" }))).toBe(
      "the task reads as unknown",
    );
  });

  it("reads through the injected verbs and folds a rejection into a message", async () => {
    const ok = await readAutostart(actions());
    const missing = await readAutostart(
      actions({ readAutostartState: vi.fn(async () => Promise.reject(new Error("offline"))) }),
    );
    const odd = await readAutostart(
      actions({ readAutostartState: vi.fn(async () => Promise.reject("offline")) }),
    );

    expect(ok).toEqual({ kind: "reading", view: OFF });
    expect(missing).toEqual({ kind: "failed", detail: "offline" });
    expect(odd).toEqual({ kind: "failed", detail: "offline" });
  });

  it("writes through the injected verbs and folds a rejection into a message", async () => {
    const ok = await writeAutostart(actions(), true);
    const refused = await writeAutostart(
      actions({ setAutostart: vi.fn(async () => Promise.reject(new Error("Access is denied."))) }),
      true,
    );

    expect(ok).toEqual({ kind: "reading", view: ON });
    expect(refused).toEqual({ kind: "failed", detail: "Access is denied." });
  });
});
