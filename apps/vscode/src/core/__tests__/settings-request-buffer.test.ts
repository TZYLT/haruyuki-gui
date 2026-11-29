/**
 * The core child's pre-wiring settings buffer.
 *
 * The real sequence the editor produced was: panel opened, start began, one
 * settings request arrived, then the engine reported ready. Without the buffer
 * that request fell through to the session store and vanished, and the settings
 * document waited out its own timeout. These cases pin the two halves of the fix
 * on a fake transport: an unrelated payload is still not owned, and a settings
 * action held before the host exists is replayed to it exactly once, in order.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createSettingsRequestBuffer,
  isSettingsActionPayload,
  SETTINGS_REQUEST_BUFFER_LIMIT,
} from "../settings-request-buffer.js";

/** One well-formed settings action text. */
function action(requestId: string, name = "readProviders"): string {
  return JSON.stringify({ kind: "settings.action", requestId, action: name, params: null });
}

describe("the settings request buffer", () => {
  it("recognises only the settings action family", () => {
    expect(isSettingsActionPayload(action("req-1"))).toBe(true);
    expect(isSettingsActionPayload(JSON.stringify({ kind: "settings.home.read" }))).toBe(false);
    expect(isSettingsActionPayload("not json")).toBe(false);
  });

  it("does not own a session payload while no host exists", () => {
    const buffer = createSettingsRequestBuffer();

    expect(buffer.defer(JSON.stringify({ kind: "session.select" }))).toBe(false);
    expect(buffer.size()).toBe(0);
  });

  it("replays held actions in order once the host exists", () => {
    const buffer = createSettingsRequestBuffer();
    const handle = vi.fn((_payload: string) => true);

    expect(buffer.defer(action("req-1"))).toBe(true);
    expect(buffer.defer(action("req-2", "readModels"))).toBe(true);
    expect(buffer.size()).toBe(2);

    buffer.flush({ handle });

    expect(handle.mock.calls.map(([payload]) => JSON.parse(payload))).toEqual([
      { kind: "settings.action", requestId: "req-1", action: "readProviders", params: null },
      { kind: "settings.action", requestId: "req-2", action: "readModels", params: null },
    ]);
    expect(buffer.size()).toBe(0);

    // A second flush must not replay what the host already answered.
    buffer.flush({ handle });
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it("stays bounded and still owns an overflowing settings action", () => {
    const buffer = createSettingsRequestBuffer(1);

    expect(buffer.defer(action("req-1"))).toBe(true);
    expect(buffer.defer(action("req-2"))).toBe(true);
    expect(buffer.size()).toBe(1);

    const handle = vi.fn(() => true);
    buffer.flush({ handle });

    expect(handle).toHaveBeenCalledTimes(1);
    expect(SETTINGS_REQUEST_BUFFER_LIMIT).toBeGreaterThan(1);
  });

  it("drops held requests when the lifetime ends", () => {
    const buffer = createSettingsRequestBuffer();
    buffer.defer(action("req-1"));
    buffer.clear();

    const handle = vi.fn(() => true);
    buffer.flush({ handle });

    expect(handle).not.toHaveBeenCalled();
  });
});
