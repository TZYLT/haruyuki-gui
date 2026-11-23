import { describe, expect, it } from "vitest";

import {
  asPermissionMode,
  DEFAULT_PERMISSION_MODE,
  PERMISSION_MODE_FIELD,
  type PermissionMode,
} from "./permission-mode.js";

/** The four modes the engine's own union accepts. */
const ENGINE_MODES: readonly PermissionMode[] = [
  "standard",
  "acceptEdits",
  "unrestricted",
  "strict",
];

describe("the permission mode a shell starts a runtime in", () => {
  it("is standard, the mode in which a write asks", () => {
    // Not `unrestricted`: in that mode the engine never asks, so an approval
    // surface would never be given anything to draw and its absence would look
    // like a missing feature rather than a decision.
    expect(DEFAULT_PERMISSION_MODE).toBe("standard");
  });

  it("names a mode the engine actually accepts", () => {
    expect(ENGINE_MODES).toContain(DEFAULT_PERMISSION_MODE);
  });

  it("sends the mode as a top-level field, which is where the engine reads it", () => {
    // The engine reads `mode` beside `agent_id`, not inside `body`. A mode sent
    // inside the body is ignored without an error, and the symptom is silence.
    expect(PERMISSION_MODE_FIELD).toBe("mode");
  });
});

describe("narrowing a claimed permission mode", () => {
  it("accepts each of the four the engine accepts", () => {
    for (const mode of ENGINE_MODES) {
      expect(asPermissionMode(mode), mode).toBe(mode);
    }
  });

  it("refuses an unknown string rather than defaulting to a wider mode", () => {
    // The failure mode this guards: a typo falling back to something permissive
    // would quietly hand the agent more than the reader agreed to.
    for (const value of ["", "Standard", "standard ", "yolo", "none", 0, null, undefined, {}]) {
      expect(asPermissionMode(value), String(value)).toBeNull();
    }
  });

  it("does not accept unrestricted by accident", () => {
    // `unrestricted` is a legal mode, so it narrows cleanly - the point of this
    // case is that reaching it is always an explicit request, never a fallback.
    expect(asPermissionMode("unrestricted")).toBe("unrestricted");
    expect(asPermissionMode(undefined)).toBeNull();
  });
});
