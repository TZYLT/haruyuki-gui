/**
 * The local `/clear` permission point's rules, over the child's status snapshots.
 *
 * What is under test is the proof, not the command: every case feeds a different
 * snapshot and checks the action or the reason that comes back. The cases that
 * matter most are the ones a naive implementation gets wrong -- a ready snapshot
 * whose backend was never reported, and a local backend on a build the behaviour
 * was never measured on. Both must refuse. The snapshot is the child's own type,
 * so the test would fail to compile if the wire field this decision rests on were
 * removed.
 */

import { describe, expect, it } from "vitest";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import {
  CLEAR_COMMAND_PATH,
  clearSupportOf,
  createLocalClearPermissionPoint,
  decideLocalClear,
  MEASURED_LOCAL_CLEAR_ENGINE,
} from "../local-backend-clear.js";

/**
 * A ready snapshot, as the child reports one.
 *
 * @param extra fields to override on the ready snapshot
 * @returns the snapshot a host would hold after the child became ready
 */
function ready(extra: Partial<CoreStatusSnapshot> = {}): CoreStatusSnapshot {
  return {
    phase: "ready",
    cwd: "/work",
    source: "bundled",
    engineVersion: MEASURED_LOCAL_CLEAR_ENGINE,
    backend: "local",
    ...extra,
  };
}

describe("decideLocalClear", () => {
  it("refuses before the child reported any snapshot", () => {
    expect(decideLocalClear(undefined)).toEqual({
      ok: false,
      reason: "engine-not-ready",
      evidence: { backend: null, engineVersion: null },
    });
  });

  it("refuses every phase that is not ready, even when a backend rode along", () => {
    for (const phase of ["starting", "failed", "stopped"] as const) {
      // The child withdraws the backend with the connection; a snapshot that
      // still named one would not be evidence of a live backend either.
      const verdict = decideLocalClear(ready({ phase, backend: "local" }));

      expect(verdict.ok).toBe(false);
      expect(verdict.ok ? null : verdict.reason).toBe("engine-not-ready");
    }
  });

  it("refuses a ready snapshot with no backend word", () => {
    expect(decideLocalClear(ready({ backend: null }))).toEqual({
      ok: false,
      reason: "backend-unreported",
      evidence: { backend: null, engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses an older child that omitted the field entirely", () => {
    const snapshot = ready();
    delete (snapshot as { backend?: unknown }).backend;

    expect(decideLocalClear(snapshot)).toEqual({
      ok: false,
      reason: "backend-unreported",
      evidence: { backend: null, engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses an api backend", () => {
    expect(decideLocalClear(ready({ backend: "api" }))).toEqual({
      ok: false,
      reason: "backend-api",
      evidence: { backend: "api", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("supports the measured local build and names the new-conversation action", () => {
    expect(decideLocalClear(ready())).toEqual({
      ok: true,
      action: "new-conversation-navigation",
      evidence: { backend: "local", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });
  });

  it("refuses a local backend on a build the behaviour was never measured on", () => {
    for (const engineVersion of ["0.6.0", "0.7.1", "0.7.0-candidate", ""]) {
      expect(decideLocalClear(ready({ engineVersion }))).toEqual({
        ok: false,
        reason: "engine-unmeasured",
        evidence: { backend: "local", engineVersion },
      });
    }
  });

  it("refuses when the local build reported no version", () => {
    const { engineVersion: omitted, ...withoutVersion } = ready();

    expect(omitted).toBe(MEASURED_LOCAL_CLEAR_ENGINE);
    expect(decideLocalClear(withoutVersion)).toEqual({
      ok: false,
      reason: "engine-unmeasured",
      evidence: { backend: "local", engineVersion: null },
    });
  });
});

describe("clearSupportOf", () => {
  it("advertises the path only when the proof holds", () => {
    expect(clearSupportOf(decideLocalClear(ready()))).toEqual({
      support: "supported",
      reason: null,
    });
    expect(clearSupportOf(decideLocalClear(ready({ backend: "api" })))).toEqual({
      support: "unsupported",
      reason: "backend-api",
    });
  });
});

describe("createLocalClearPermissionPoint", () => {
  it("answers for the child's latest snapshot, not the one it was built with", () => {
    let current: CoreStatusSnapshot | undefined;
    const point = createLocalClearPermissionPoint(() => current);

    // No snapshot yet: the point refuses rather than caching a no.
    expect(point.path).toBe(CLEAR_COMMAND_PATH);
    expect(point.support()).toBe("unsupported");
    expect(point.refusal()).toBe("engine-not-ready");

    current = ready();

    expect(point.support()).toBe("supported");
    expect(point.refusal()).toBeNull();
    expect(point.verdict()).toEqual({
      ok: true,
      action: "new-conversation-navigation",
      evidence: { backend: "local", engineVersion: MEASURED_LOCAL_CLEAR_ENGINE },
    });

    // The child withdraws the backend when the connection ends, and the point
    // must stop advertising the path on that same snapshot.
    current = ready({ phase: "failed" });

    expect(point.support()).toBe("unsupported");
    expect(point.refusal()).toBe("engine-not-ready");
  });
});
