/**
 * The panel preference's messages and its read-back semantics.
 *
 * Every case drives the module directly: a recording `post` stands in for the
 * webview channel, and `receive` is handed the host messages a case builds. The
 * point of the file is what the page draws, not how a message is serialized.
 *
 * What each group protects, and therefore what turns red when it is removed:
 *
 * - the "wait for the answer" rule -- painting the requested value in `set`
 *   makes the third group's first assertion fail;
 * - the request names -- applying any answer, matched or not, makes the stale
 *   groups fail, and those are the cases a second window or a slow read produces;
 * - the refusal path -- a refused write that still flipped the switch, or that
 *   lost the host's sentence, fails the fourth group;
 * - the strict reader -- accepting a malformed state message would paint a value
 *   the host never reported, which the last group asserts against.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createSystemReminderPanelPreference,
  DEFAULT_SHOW_SYSTEM_REMINDERS,
  readSystemReminderAnswer,
  SYSTEM_REMINDER_REFUSED_KIND,
  SYSTEM_REMINDER_SAVE_FAILED,
  SYSTEM_REMINDER_STATE_KIND,
  type SystemReminderReadMessage,
  type SystemReminderWriteMessage,
} from "../system-reminder-preference.js";

/** A panel over a recording post. */
function createPanel(): {
  readonly preference: ReturnType<typeof createSystemReminderPanelPreference>;
  readonly posted: unknown[];
} {
  const posted: unknown[] = [];
  const preference = createSystemReminderPanelPreference({
    post: (message: unknown) => {
      posted.push(message);
    },
  });

  return { preference, posted };
}

/** @param message a posted message @returns its request name */
function idOf(message: unknown): string {
  return (message as { readonly id: string }).id;
}

/** One host answer that reports a stored value. */
function state(id: string, show: boolean): unknown {
  return { kind: SYSTEM_REMINDER_STATE_KIND, id, show };
}

/** One host answer that refuses a write. */
function refused(id: string, message: string): unknown {
  return { kind: SYSTEM_REMINDER_REFUSED_KIND, id, message };
}

describe("the default", () => {
  it("is off before the host has answered", () => {
    expect(DEFAULT_SHOW_SYSTEM_REMINDERS).toBe(false);

    const { preference } = createPanel();

    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });
});

describe("opening the panel", () => {
  it("asks the host for the stored value once", () => {
    const { preference, posted } = createPanel();

    preference.open();

    expect(posted).toHaveLength(1);

    const request = posted[0] as SystemReminderReadMessage;

    expect(request.kind).toBe("system-reminder.read");
    expect(request.id).not.toBe("");
  });

  it("adopts the value in the host's answer and tells a subscriber", () => {
    const { preference, posted } = createPanel();
    const listener = vi.fn();

    preference.subscribe(listener);
    preference.open();

    preference.receive(state(idOf(posted[0]), true));

    expect(preference.show).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("stays off when the answer states nothing usable", () => {
    const { preference, posted } = createPanel();

    preference.open();

    for (const answer of [null, 7, {}, { kind: SYSTEM_REMINDER_STATE_KIND, id: "x" }]) {
      preference.receive(answer);
    }

    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
    expect(posted).toHaveLength(1);
  });
});

describe("toggling", () => {
  it("sends the write without painting the requested value", () => {
    const { preference, posted } = createPanel();

    preference.set(true);

    expect(preference.show).toBe(false);
    expect(posted).toHaveLength(1);

    const request = posted[0] as SystemReminderWriteMessage;

    expect(request).toMatchObject({ kind: "system-reminder.write", show: true });
  });

  it("paints the value the host read back", () => {
    const { preference, posted } = createPanel();

    preference.set(true);
    preference.receive(state(idOf(posted[0]), true));

    expect(preference.show).toBe(true);
    expect(preference.failure).toBeNull();
  });

  it("keeps the previous state and the host's sentence on a refusal", () => {
    const { preference, posted } = createPanel();

    preference.open();
    preference.receive(state(idOf(posted[0]), true));

    preference.set(false);

    const writeId = idOf(posted[1]);

    preference.receive(refused(writeId, "The panel closed before the setting was stored."));

    expect(preference.show).toBe(true);
    expect(preference.failure).toBe("The panel closed before the setting was stored.");
  });

  it("falls back to its own sentence for an empty refusal", () => {
    const { preference, posted } = createPanel();

    preference.set(true);
    preference.receive(refused(idOf(posted[0]), ""));

    expect(preference.failure).toBe(SYSTEM_REMINDER_SAVE_FAILED);
    expect(preference.show).toBe(false);
  });

  it("retires the failure sentence when a later attempt starts", () => {
    const { preference, posted } = createPanel();

    preference.set(true);
    preference.receive(refused(idOf(posted[0]), "not stored"));

    const listener = vi.fn();

    preference.subscribe(listener);
    preference.set(false);

    expect(preference.failure).toBeNull();
    expect(listener).toHaveBeenCalled();
  });
});

describe("stale answers", () => {
  it("drops the opening read once the reader has toggled", () => {
    const { preference, posted } = createPanel();

    preference.open();

    const openId = idOf(posted[0]);

    preference.set(true);

    // The opening read answers late with the value another window still held.
    preference.receive(state(openId, false));

    expect(preference.show).toBe(false);

    // The write's own answer still lands.
    preference.receive(state(idOf(posted[1]), true));

    expect(preference.show).toBe(true);
  });

  it("drops an earlier write's answer after a later one", () => {
    const { preference, posted } = createPanel();

    preference.set(true);
    preference.set(true);

    preference.receive(state(idOf(posted[0]), false));
    expect(preference.show).toBe(false);

    preference.receive(state(idOf(posted[1]), true));
    expect(preference.show).toBe(true);
  });

  it("drops a refusal for a request the page abandoned", () => {
    const { preference, posted } = createPanel();

    preference.open();
    preference.set(true);
    preference.receive(refused(idOf(posted[0]), "the opening read failed"));

    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });

  it("says nothing when the opening read is refused", () => {
    const { preference, posted } = createPanel();

    preference.open();
    preference.receive(refused(idOf(posted[0]), "not readable"));

    expect(preference.show).toBe(false);
    expect(preference.failure).toBeNull();
  });
});

describe("the strict reader", () => {
  it("refuses a state message that names no boolean", () => {
    expect(
      readSystemReminderAnswer({ kind: SYSTEM_REMINDER_STATE_KIND, id: "a", show: "yes" }),
    ).toBeNull();
    expect(readSystemReminderAnswer({ kind: SYSTEM_REMINDER_STATE_KIND, id: "a" })).toBeNull();
    expect(readSystemReminderAnswer({ kind: SYSTEM_REMINDER_STATE_KIND, show: true })).toBeNull();
  });

  it("refuses an unknown or malformed message", () => {
    for (const raw of [
      null,
      undefined,
      42,
      "system-reminder.state",
      { kind: "something.else", id: "a", show: true },
      { kind: SYSTEM_REMINDER_REFUSED_KIND, id: "", message: "x" },
    ]) {
      expect(readSystemReminderAnswer(raw)).toBeNull();
    }
  });

  it("reads the two answers the host may send", () => {
    expect(
      readSystemReminderAnswer({ kind: SYSTEM_REMINDER_STATE_KIND, id: "a", show: true }),
    ).toEqual({
      kind: SYSTEM_REMINDER_STATE_KIND,
      id: "a",
      show: true,
    });
    expect(
      readSystemReminderAnswer({ kind: SYSTEM_REMINDER_REFUSED_KIND, id: "b", message: "no" }),
    ).toEqual({
      kind: SYSTEM_REMINDER_REFUSED_KIND,
      id: "b",
      message: "no",
    });
  });
});

describe("the drawn snapshot", () => {
  it("stays the same object until a fact changes", () => {
    const { preference, posted } = createPanel();

    const before = preference.snapshot();

    expect(preference.snapshot()).toBe(before);

    preference.open();
    preference.receive(state(idOf(posted[0]), true));

    const shown = preference.snapshot();

    expect(shown).not.toBe(before);
    expect(shown).toEqual({ show: true, failure: null });

    preference.set(false);
    preference.receive(refused(idOf(posted[1]), "not stored"));

    const failed = preference.snapshot();

    expect(failed).not.toBe(shown);
    expect(failed).toEqual({ show: true, failure: "not stored" });

    // Closing the failure clears it even when the stored value did not move.
    preference.set(true);
    preference.receive(state(idOf(posted[2]), true));

    expect(preference.snapshot()).toEqual({ show: true, failure: null });
  });
});

describe("disposal", () => {
  it("drops answers that arrive after the panel closed", () => {
    const { preference, posted } = createPanel();
    const listener = vi.fn();

    preference.subscribe(listener);
    preference.open();

    const id = idOf(posted[0]);

    preference.dispose();
    preference.receive(state(id, true));

    expect(preference.show).toBe(false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("sends nothing after disposal and can be disposed twice", () => {
    const { preference, posted } = createPanel();

    preference.dispose();
    preference.dispose();
    preference.open();
    preference.set(true);

    expect(posted).toHaveLength(0);
  });
});
