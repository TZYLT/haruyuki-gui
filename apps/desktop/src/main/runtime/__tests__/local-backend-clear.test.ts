/**
 * The local `/clear` permission point's rules.
 *
 * What is under test is the proof, not the command: every case feeds a different
 * engine reading and checks the action or the reason that comes back. The two
 * cases that matter most are the ones a naive implementation gets wrong -- a
 * normalised `backend` that says `"local"` while the handshake said nothing, and
 * a raw backend that is local but on a build the behaviour was never measured on.
 * Both must refuse.
 */

import { describe, expect, it } from "vitest";

import type { AppServerInfo } from "@haruyuki/core";

import {
  CLEAR_COMMAND_PATH,
  clearSupportOf,
  createLocalClearPermissionPoint,
  decideLocalClear,
  MEASURED_LOCAL_CLEAR_ENGINE,
  type LocalClearReading,
} from "../local-backend-clear.js";

/**
 * One handshake, as a caller would pass it.
 *
 * `backend` is the facade's normalised field and is set to `"local"` on purpose:
 * a module that trusted it would pass the raw-frame cases below that are supposed
 * to fail. Only the raw frame carries what the engine actually said.
 *
 * @param raw the untouched handshake frame
 * @param engineVersion the build the handshake reported
 * @returns the reading a caller would hand the decision
 */
function reading(
  raw: unknown,
  engineVersion: string = MEASURED_LOCAL_CLEAR_ENGINE,
): LocalClearReading {
  const appServerInfo: AppServerInfo = {
    protocolVersion: 1,
    engineVersion,
    backend: "local",
    raw,
  };

  return { ready: true, appServerInfo };
}

describe("decideLocalClear", () => {
  it("refuses when the caller has no reading at all", () => {
    expect(decideLocalClear(null)).toEqual({
      ok: false,
      reason: "engine-not-ready",
      evidence: { backend: null, engineVersion: null },
    });
  });

  it("refuses when the engine is connected but no longer ready", () => {
    // The facade keeps the last handshake after a connection is lost, so a
    // handshake on its own is not evidence of a live backend.
    const last = reading({ backend: "local" });

    expect(decideLocalClear({ ...last, ready: false })).toEqual({
      ok: false,
      reason: "engine-not-ready",
      evidence: { backend: "local", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses when there is no handshake to read", () => {
    expect(decideLocalClear({ ready: true, appServerInfo: null })).toEqual({
      ok: false,
      reason: "backend-unreported",
      evidence: { backend: null, engineVersion: null },
    });
  });

  it("refuses an api backend", () => {
    const verdict = decideLocalClear(reading({ backend: "api" }));

    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? null : verdict.reason).toBe("backend-api");
  });

  it("refuses a backend word outside the documented pair", () => {
    const verdict = decideLocalClear(reading({ backend: "remote" }));

    expect(verdict.ok).toBe(false);
    expect(verdict.ok ? null : verdict.reason).toBe("backend-unrecognized");
  });

  it("refuses when the handshake carried no backend word, even if the normalised field says local", () => {
    // The strict case: `AppServerInfo.backend` is the facade's fallback and reads
    // `"local"` here, while the frame itself says nothing. The fallback is not a
    // proof and must not become one.
    const verdict = decideLocalClear(reading({ protocol_version: 1 }));

    expect(verdict).toEqual({
      ok: false,
      reason: "backend-unreported",
      evidence: { backend: null, engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses a raw frame that is not an object", () => {
    for (const raw of [null, "local", 7, ["local"]]) {
      const verdict = decideLocalClear(reading(raw));

      expect(verdict.ok).toBe(false);
      expect(verdict.ok ? null : verdict.reason).toBe("backend-unreported");
    }
  });

  it("supports the measured local build and names the new-conversation action", () => {
    expect(decideLocalClear(reading({ backend: "local" }))).toEqual({
      ok: true,
      action: "new-conversation-navigation",
      evidence: { backend: "local", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses a local backend on a build the behaviour was never measured on", () => {
    for (const engineVersion of ["0.6.0", "0.7.1", "0.7.0-candidate", ""]) {
      const verdict = decideLocalClear(reading({ backend: "local" }, engineVersion));

      expect(verdict.ok).toBe(false);
      expect(verdict.ok ? null : verdict.reason).toBe("engine-unmeasured");
    }
  });

  it("refuses when the local build reported no version", () => {
    const appServerInfo = {
      protocolVersion: 1,
      engineVersion: "",
      backend: "local",
      raw: { backend: "local" },
    } as const;

    expect(decideLocalClear({ ready: true, appServerInfo })).toEqual({
      ok: false,
      reason: "engine-unmeasured",
      evidence: { backend: "local", engineVersion: "" },
    });
  });
});

describe("clearSupportOf", () => {
  it("advertises the path only when the proof holds", () => {
    const supported = decideLocalClear(reading({ backend: "local" }));
    const refused = decideLocalClear(reading({ backend: "api" }));

    expect(clearSupportOf(supported)).toEqual({ support: "supported", reason: null });
    expect(clearSupportOf(refused)).toEqual({ support: "unsupported", reason: "backend-api" });
  });
});

describe("createLocalClearPermissionPoint", () => {
  it("answers for the engine as it is now, not as it was when built", () => {
    let current: LocalClearReading | null = { ready: true, appServerInfo: null };
    const point = createLocalClearPermissionPoint(() => current);

    // Built before any handshake: the point refuses rather than caching a no.
    expect(point.path).toBe(CLEAR_COMMAND_PATH);
    expect(point.support()).toBe("unsupported");
    expect(point.refusal()).toBe("backend-unreported");

    current = reading({ backend: "local" });

    expect(point.support()).toBe("supported");
    expect(point.refusal()).toBeNull();
    expect(point.verdict()).toEqual({
      ok: true,
      action: "new-conversation-navigation",
      evidence: { backend: "local", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });

    // A hosted backend after a reconnect withdraws the advertisement again.
    current = reading({ backend: "api" });

    expect(point.support()).toBe("unsupported");
    expect(point.refusal()).toBe("backend-api");
  });
});
