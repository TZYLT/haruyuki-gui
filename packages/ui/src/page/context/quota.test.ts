/**
 * The quota section's rules, tested away from the drawing.
 *
 * What these cases pin:
 *
 * - **the boundary reader keeps absences** - a withheld percentage stays `null`,
 *   a window with no name is not renamed, and a payload this build cannot read is
 *   refused rather than filled in;
 * - **a window is measured only with all three members** - name, share and reset -
 *   so a page can never print a percentage it derived from two of three;
 * - **nothing is added to a reported figure** - the complement of a used share is
 *   not computed here at all, so a page cannot print an arithmetic result the
 *   engine never sent;
 * - **a reset instant is epoch seconds converted once**, and a figure that is not
 *   a usable number is an unknown reset rather than a date in 1970;
 * - **a failure is classified by what it says about the account** - the engine's
 *   two answers about the read itself map onto the section's own reasons, and a
 *   broken transport never claims an account is missing.
 */

import { describe, expect, it } from "vitest";

import type { QuotaReading, QuotaWindow } from "./quota.js";
import {
  durationOf,
  measuredWindowsOf,
  quotaStateOfFailure,
  quotaWindowsOf,
  readQuotaState,
  resetInstantOf,
  windowIsMeasured,
} from "./quota.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/** One reset instant, in the epoch seconds the payload carries. */
const RESETS_AT = 1767225600;

/**
 * One window.
 *
 * @param overrides members to replace
 * @returns the window
 */
function window(overrides: Partial<QuotaWindow> = {}): QuotaWindow {
  return {
    label: "5h",
    usedPercent: 58,
    windowDurationMins: 300,
    resetsAt: RESETS_AT,
    ...overrides,
  };
}

/**
 * One reading.
 *
 * @param overrides members to replace
 * @returns the reading
 */
function reading(overrides: Partial<QuotaReading> = {}): QuotaReading {
  return {
    providerName: "chatgpt",
    planType: "plus",
    limitReached: false,
    rateLimitReachedType: null,
    primary: window(),
    secondary: window({ label: "weekly", windowDurationMins: 10080 }),
    additional: [],
    credits: null,
    individualLimit: null,
    ...overrides,
  };
}

/* ------------------------------------------------------------------------- */
/* The boundary reader                                                       */
/* ------------------------------------------------------------------------- */

describe("readQuotaState", () => {
  it("narrows a ready state and keeps the withheld figures absent", () => {
    const state = readQuotaState({
      status: "ready",
      reading: {
        providerName: "chatgpt",
        planType: "plus",
        limitReached: false,
        rateLimitReachedType: null,
        primary: { label: "5h", usedPercent: null, windowDurationMins: 300, resetsAt: null },
        secondary: null,
        additional: [],
        credits: null,
        individualLimit: null,
      },
    });

    expect(state?.status).toBe("ready");
    if (state?.status !== "ready") return;

    expect(state.reading.primary?.usedPercent).toBeNull();
    expect(state.reading.primary?.resetsAt).toBeNull();
    expect(state.reading.secondary).toBeNull();
  });

  it("narrows the three answer arms and the two absence arms", () => {
    expect(readQuotaState({ status: "hidden" })?.status).toBe("hidden");
    expect(readQuotaState({ status: "loading" })?.status).toBe("loading");
    expect(
      readQuotaState({ status: "unavailable", reason: "not-connected", detail: "none" })?.status,
    ).toBe("unavailable");
    expect(readQuotaState({ status: "error", detail: "timed out" })?.status).toBe("error");
  });

  it("refuses a state it cannot read instead of inventing one", () => {
    const cases: unknown[] = [
      null,
      "ready",
      [],
      { status: "unknown" },
      { status: "unavailable", reason: "broken", detail: "x" },
      { status: "unavailable", reason: "not-connected" },
      { status: "error" },
      { status: "ready" },
      { status: "ready", reading: { providerName: "" } },
      {
        status: "ready",
        reading: {
          ...reading(),
          primary: { label: "  ", usedPercent: 1, windowDurationMins: 60, resetsAt: 1 },
        },
      },
      {
        status: "ready",
        reading: { ...reading(), primary: { label: "5h", usedPercent: "58" } },
      },
      { status: "ready", reading: { ...reading(), additional: "none" } },
      { status: "ready", reading: { ...reading(), additional: [null] } },
    ];

    for (const value of cases) {
      expect(readQuotaState(value)).toBeNull();
    }
  });

  it("reports an unreadable credit object as absent rather than as zero", () => {
    const state = readQuotaState({
      status: "ready",
      reading: { ...reading(), credits: { availableCount: "many" } },
    });

    expect(state?.status).toBe("ready");
    if (state?.status !== "ready") return;

    expect(state.reading.credits).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The windows                                                               */
/* ------------------------------------------------------------------------- */

describe("quotaWindowsOf", () => {
  it("draws the two named positions before the additional ones", () => {
    const windows = quotaWindowsOf(
      reading({ additional: [window({ label: "o3" }), window({ label: "o4-mini" })] }),
    );

    expect(windows.map((entry) => entry.label)).toEqual(["5h", "weekly", "o3", "o4-mini"]);
  });

  it("draws nothing when the account reported no window", () => {
    expect(quotaWindowsOf(reading({ primary: null, secondary: null }))).toEqual([]);
  });
});

describe("windowIsMeasured", () => {
  it("requires a name, a used share and a reset instant", () => {
    expect(windowIsMeasured(window())).toBe(true);
    expect(windowIsMeasured(window({ usedPercent: null }))).toBe(false);
    expect(windowIsMeasured(window({ resetsAt: null }))).toBe(false);
    expect(windowIsMeasured(window({ label: "   " }))).toBe(false);
  });

  it("keeps an unmeasured window in the reading and out of the measured list", () => {
    const subject = reading({ primary: window({ usedPercent: null }) });

    expect(quotaWindowsOf(subject)).toHaveLength(2);
    expect(measuredWindowsOf(subject).map((entry) => entry.label)).toEqual(["weekly"]);
  });

  it("reports no measured window when every window withheld its share", () => {
    const subject = reading({
      primary: window({ usedPercent: null }),
      secondary: window({ label: "weekly", usedPercent: null }),
    });

    expect(measuredWindowsOf(subject)).toEqual([]);
  });
});

/* ------------------------------------------------------------------------- */
/* The figures                                                               */
/* ------------------------------------------------------------------------- */

describe("durationOf", () => {
  it("uses the unit that fits the window", () => {
    expect(durationOf(300)).toEqual({ unit: "hours", count: 5 });
    expect(durationOf(10080)).toEqual({ unit: "days", count: 7 });
    expect(durationOf(45)).toEqual({ unit: "minutes", count: 45 });
  });

  it("answers null for an absent or unusable length", () => {
    expect(durationOf(null)).toBeNull();
    expect(durationOf(0)).toBeNull();
    expect(durationOf(-5)).toBeNull();
  });
});

describe("resetInstantOf", () => {
  it("reads the epoch seconds the service normalized", () => {
    expect(resetInstantOf(RESETS_AT)?.toISOString()).toBe("2026-01-01T00:00:00.000Z");
  });

  it("answers null rather than a date in 1970", () => {
    expect(resetInstantOf(null)).toBeNull();
    expect(resetInstantOf(-1)).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

describe("quotaStateOfFailure", () => {
  it("maps the engine's two answers about the read onto the section's reasons", () => {
    expect(
      quotaStateOfFailure({ code: "not-connected", message: "No provider is connected." }),
    ).toEqual({
      status: "unavailable",
      reason: "not-connected",
      detail: "No provider is connected.",
    });
    expect(
      quotaStateOfFailure({ code: "unsupported-target", message: "Not for this store." }),
    ).toEqual({
      status: "unavailable",
      reason: "unsupported-target",
      detail: "Not for this store.",
    });
  });

  it("keeps every other engine refusal as one refusal arm", () => {
    for (const code of ["refused", "rate-limited", "invalid-request"]) {
      const state = quotaStateOfFailure({ code, message: "No." });

      expect(state.status).toBe("unavailable");
      if (state.status !== "unavailable") continue;

      expect(state.reason).toBe("refused");
    }
  });

  it("never turns a broken transport into a missing account", () => {
    for (const code of ["TIMEOUT", "NOT_CONNECTED", "SEND_FAILED", "MALFORMED_RESPONSE"]) {
      const state = quotaStateOfFailure({ code, message: "The socket closed." });

      expect(state.status).toBe("error");
    }
  });
});
