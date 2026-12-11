/**
 * The lock's public refusal surface.
 *
 * The refusal has two audiences: a program branches on the stable code and the
 * holder fields, and a person reads the sentence. Both are asserted here so a
 * later reworded message cannot silently drop the pid or the remedy a host
 * renders.
 */

import { describe, expect, it } from "vitest";

import { HOME_LOCK_HELD, HomeLockHeldError, isHomeLockHeldError } from "./home-lock-contract";
import type { HomeLockHolder } from "./home-lock-holder";

const STARTED_AT = Date.parse("2026-01-02T03:04:05.000Z");
const HEARTBEAT_AT = Date.parse("2026-01-02T03:04:07.000Z");

/** @returns a holder view shaped like one read from a claim directory */
function holder(overrides: Partial<HomeLockHolder> = {}): HomeLockHolder {
  return {
    pid: 4_242,
    hostPid: 4_242,
    shell: "desktop",
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    alive: true,
    stale: false,
    legacy: false,
    ...overrides,
  };
}

describe("HomeLockHeldError", () => {
  it("carries the stable code, the home and the holder", () => {
    const error = new HomeLockHeldError("/homes/one", holder({ enginePid: 4_243 }));

    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("HomeLockHeldError");
    expect(error.code).toBe(HOME_LOCK_HELD);
    expect(error.home).toBe("/homes/one");
    expect(error.holder?.enginePid).toBe(4_243);
  });

  it("names the holder, its shell and the remedy a person acts on", () => {
    const message = new HomeLockHeldError("/homes/one", holder({ enginePid: 4_243 })).message;

    expect(message).toContain('"/homes/one"');
    expect(message).toContain("pid 4242");
    expect(message).toContain("from the desktop shell");
    expect(message).toContain("engine pid 4243");
    expect(message).toContain("2026-01-02T03:04:05.000Z");
    expect(message).toContain("last heartbeat 2026-01-02T03:04:07.000Z");
    expect(message).toContain("the process is alive");
    expect(message).toContain("choose another directory");
  });

  it("says the claim is still being written when no holder is readable", () => {
    const message = new HomeLockHeldError("/homes/one", null).message;

    expect(message).toContain("still being written");
    expect(message).toContain("choose another directory");
    expect(message).not.toContain("pid");
  });
});

describe("isHomeLockHeldError", () => {
  it("accepts an instance and a structural copy", () => {
    expect(isHomeLockHeldError(new HomeLockHeldError("/homes/one", null))).toBe(true);
    expect(isHomeLockHeldError({ code: HOME_LOCK_HELD, home: "/homes/one" })).toBe(true);
  });

  it("rejects values that cannot be a props-instantiated refusal", () => {
    expect(isHomeLockHeldError(null)).toBe(false);
    expect(isHomeLockHeldError(undefined)).toBe(false);
    expect(isHomeLockHeldError("HOME_LOCK_HELD")).toBe(false);
    expect(isHomeLockHeldError({ code: "OTHER_CODE", home: "/homes/one" })).toBe(false);
    expect(isHomeLockHeldError({ code: HOME_LOCK_HELD })).toBe(false);
    expect(isHomeLockHeldError(new Error("not a refusal"))).toBe(false);
  });
});
