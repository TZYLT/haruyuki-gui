/**
 * Focused tests for the projection that turns one decoded status into the reading
 * a settings surface draws.
 *
 * What these protect is the mapping of refusals: an absent or unreadable rule
 * list, toolset catalogue or lock must reach the page as its own arm, never as
 * "none" or as permission. The fixtures are values, so a failure names the arm
 * rather than a transport.
 */

import { describe, expect, it } from "vitest";

import type { DeviceSettingsView, DeviceStatusReading } from "./settings-device-status.js";
import { readingOf } from "./session-settings-reading.js";

const scope = { agentId: "agent-a", conversationId: "conversation-a" } as const;

/** One authoritative status for {@link scope}, with the view fields under test. */
function statusOf(
  view: Partial<DeviceSettingsView>,
): Extract<DeviceStatusReading, { outcome: "authoritative" }> {
  return {
    outcome: "authoritative",
    generation: 4,
    eventSeq: 12,
    idempotencyKey: "status:12",
    scope: { agent_id: "agent-a", conversation_id: "conversation-a" },
    view: {
      permissionMode: null,
      permissionModeLock: { state: "absent" },
      cwd: null,
      cwdRevision: null,
      rules: { state: "none", reported: "absent" },
      toolsets: { state: "absent" },
      preference: { state: "absent" },
      currentToolset: { state: "absent" },
      ...view,
    },
  };
}

const target = { pair: scope } as const;

describe("the projection carries the caller's pair and the frame's generation", () => {
  it("stamps what the answer is about", () => {
    const reading = readingOf(target, statusOf({}));

    expect(reading.scope).toBe(scope);
    expect(reading.generation).toBe(4);
  });
});

describe("the lock is flattened without ever becoming permission", () => {
  it("passes the engine's own answer through", () => {
    expect(
      readingOf(target, statusOf({ permissionModeLock: { state: "unlocked" } })).permissionModeLock,
    ).toBe("unlocked");
    expect(
      readingOf(target, statusOf({ permissionModeLock: { state: "locked" } })).permissionModeLock,
    ).toBe("locked");
  });

  it("keeps an absent field apart from an unreadable one, and both read only", () => {
    expect(readingOf(target, statusOf({})).permissionModeLock).toBe("unreported");
    expect(
      readingOf(target, statusOf({ permissionModeLock: { state: "invalid" } })).permissionModeLock,
    ).toBe("unreadable");
  });
});

describe("refusals keep their own arm", () => {
  it("separates an absent catalogue from an empty one", () => {
    expect(readingOf(target, statusOf({})).toolsets).toEqual({ state: "absent" });
    expect(readingOf(target, statusOf({ toolsets: { state: "empty" } })).toolsets).toEqual({
      state: "listed",
      choices: [],
    });
  });

  it("separates an unreadable rule list from a listed one", () => {
    expect(
      readingOf(target, statusOf({ rules: { state: "invalid", reason: "shape" } })).rules,
    ).toEqual({ state: "unreadable", reason: "shape" });
    expect(
      readingOf(target, statusOf({ rules: { state: "none", reported: "absent" } })).rules,
    ).toEqual({ state: "none" });
  });

  it("shows an unrecognised preference as the engine spelled it", () => {
    expect(
      readingOf(target, statusOf({ preference: { state: "unknown", reported: "future" } }))
        .toolsetPreference,
    ).toBe("future");
  });
});
