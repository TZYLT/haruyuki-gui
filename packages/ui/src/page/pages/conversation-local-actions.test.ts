/**
 * What a local command does once the grammar has accepted it.
 *
 * The two context commands are the ones worth a table here: unlike a page that
 * opens, neither has a visible effect a test could read off the screen, so the
 * outcome value and the calls the host receives are the whole evidence. The rows
 * below therefore assert three things at once -- what the reader is told, whether
 * the host's write was reached, and whether the line was cleared -- because a
 * command that wrote nothing but cleared the box is exactly the silent success
 * this surface exists to prevent.
 */

import { describe, expect, it, vi } from "vitest";

import { MIN_CONTEXT_WINDOW_TOKENS } from "../conversation-commands.js";
import { runLocalAction, type LocalActionSeams } from "./conversation-local-actions.js";

/** The seams a page can offer, with spies for the verbs this file watches. */
function seamsOf(overrides: Partial<LocalActionSeams> = {}): LocalActionSeams {
  return {
    conversationId: "conv-1",
    clearDraft: vi.fn(),
    openCommandMenu: vi.fn(),
    ...overrides,
  };
}

describe("runLocalAction: the context window write", () => {
  it("applies the window the reader typed and clears the line", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: ["200k"], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 200_000,
      reset: false,
      override: false,
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply).toHaveBeenCalledWith({ tokens: 200_000, reset: false, override: false });
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);
  });

  it("carries the override the reader asked for", () => {
    const apply = vi.fn();
    const seams = seamsOf({
      commandWords: ["20k", "--override"],
      contextLimit: { defaultWindow: 200_000, apply },
    });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 20_000,
      reset: false,
      override: true,
    });
    expect(apply).toHaveBeenCalledWith({ tokens: 20_000, reset: false, override: true });
  });

  it("passes a reset through as the model's own default, not as a number it invented", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: [], contextLimit: { defaultWindow: 128_000, apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-applied",
      tokens: 128_000,
      reset: true,
      override: false,
    });
    expect(apply).toHaveBeenCalledWith({ tokens: 128_000, reset: true, override: false });
  });

  it("refuses a window below the floor without reaching the host, and keeps the line", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: ["20k"], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-refused",
      refusal: { kind: "below-minimum", tokens: 20_000 },
    });
    expect(apply).not.toHaveBeenCalled();
    // The sentence names a number the reader can change, so clearing the box
    // would make them retype the command to fix it.
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("applies the floor itself", () => {
    const apply = vi.fn();
    const seams = seamsOf({
      commandWords: [String(MIN_CONTEXT_WINDOW_TOKENS)],
      contextLimit: { apply },
    });

    expect(runLocalAction("context-limit", seams).kind).toBe("context-limit-applied");
  });

  it("refuses a reset when the host knows no default window", () => {
    const apply = vi.fn();
    const seams = seamsOf({ commandWords: [], contextLimit: { apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "context-limit-refused",
      refusal: { kind: "no-default-window" },
    });
    expect(apply).not.toHaveBeenCalled();
  });

  it("says it cannot apply anything when the host has no write", () => {
    const seams = seamsOf({ commandWords: ["200k"] });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "unsupported",
      reason: "context-limit-unwired",
    });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("does not read a host that passes no words as a reset", () => {
    // The difference between "the reader typed nothing" and "this host does not
    // carry the line" is the difference between a write and none at all.
    const apply = vi.fn();
    const seams = seamsOf({ contextLimit: { defaultWindow: 128_000, apply } });

    expect(runLocalAction("context-limit", seams)).toEqual({
      kind: "unsupported",
      reason: "context-limit-unwired",
    });
    expect(apply).not.toHaveBeenCalled();
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });
});

describe("runLocalAction: the pending prefix report", () => {
  it("says this build has no report rather than an empty one", () => {
    // No engine capability describes registered-but-unapplied prefix changes, so
    // the honest answer is a reason, not "nothing is pending".
    const seams = seamsOf();

    expect(runLocalAction("context-pending", seams)).toEqual({
      kind: "unsupported",
      reason: "context-pending-unavailable",
    });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });

  it("asks the host for the report once one exists", () => {
    const report = vi.fn();
    const seams = seamsOf({ contextPending: { report } });

    expect(runLocalAction("context-pending", seams)).toEqual({
      kind: "context-pending-requested",
    });
    expect(report).toHaveBeenCalledTimes(1);
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);
  });

  it("reads no arguments of its own, so the words change nothing", () => {
    const report = vi.fn();
    const seams = seamsOf({ commandWords: ["full"], contextPending: { report } });

    expect(runLocalAction("context-pending", seams).kind).toBe("context-pending-requested");
  });
});

describe("runLocalAction: the rows that were already here", () => {
  it("opens the page a reading command names", () => {
    const openPage = vi.fn();
    const seams = seamsOf({ openPage });

    expect(runLocalAction("usage-section", seams)).toEqual({ kind: "done" });
    expect(openPage).toHaveBeenCalledWith("context", {
      conversationId: "conv-1",
      section: "usage",
    });
    expect(seams.clearDraft).toHaveBeenCalledTimes(1);
  });

  it("opens the command list and clears the line", () => {
    const seams = seamsOf();

    expect(runLocalAction("command-list", seams)).toEqual({ kind: "done" });
    expect(seams.openCommandMenu).toHaveBeenCalledTimes(1);
  });

  it("leaves a compaction alone when the host has no entry for it", () => {
    const seams = seamsOf();

    expect(runLocalAction("compaction", seams)).toEqual({ kind: "none" });
    expect(seams.clearDraft).not.toHaveBeenCalled();
  });
});
