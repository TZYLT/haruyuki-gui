/**
 * The modal confirmations the controller's editor port hands the entry.
 *
 * The two questions this file pins are the only place a native dialog answers for a
 * consequence the reader cannot undo by looking at the screen: switching the engine
 * home, and opening another agent's conversation. Both treat a dismissal as a
 * refusal -- never as consent -- and both accept only their own affirmative label.
 *
 * The editor API is mocked because the module under test is exactly the adapter that
 * calls it; the questions' text and labels are asserted through the mock.
 */

import { describe, expect, it, vi } from "vitest";

const showWarningMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
  },
  commands: { executeCommand: () => Promise.resolve() },
}));

const { createPanelActionEditor } = await import("../panel-action-editor.js");

describe("the search-result confirmation", () => {
  it("passes the host's question and accepts only the Open label", async () => {
    const editor = createPanelActionEditor();
    const question = "Open message m-1 in conversation c-1, which belongs to agent agent-b?";

    showWarningMessage.mockResolvedValueOnce("Open");

    expect(await editor.confirmSearchHit?.(question)).toBe(true);
    expect(showWarningMessage).toHaveBeenCalledWith(question, { modal: true }, "Open");
  });

  it("treats a dismissal as a refusal", async () => {
    const editor = createPanelActionEditor();

    showWarningMessage.mockResolvedValueOnce(undefined);

    expect(await editor.confirmSearchHit?.("open it?")).toBe(false);
  });

  it("does not accept some other label as consent", async () => {
    const editor = createPanelActionEditor();

    showWarningMessage.mockResolvedValueOnce("Use This Home");

    expect(await editor.confirmSearchHit?.("open it?")).toBe(false);
  });
});

describe("the search-scope confirmation", () => {
  it("accepts only its own label and treats dismissal as a refusal", async () => {
    const editor = createPanelActionEditor();
    const question = "Search every agent this home lists: A, B? This search will cover 2 agents.";

    showWarningMessage.mockResolvedValueOnce("Search Every Agent");

    expect(await editor.confirmSearchScope?.(question)).toBe(true);
    expect(showWarningMessage).toHaveBeenCalledWith(
      question,
      { modal: true },
      "Search Every Agent",
    );

    showWarningMessage.mockResolvedValueOnce(undefined);

    expect(await editor.confirmSearchScope?.(question)).toBe(false);
  });
});

describe("the home-switch confirmation", () => {
  it("keeps its own label and the sentence describing the consequence", async () => {
    const editor = createPanelActionEditor();

    showWarningMessage.mockResolvedValueOnce("Use This Home");

    expect(await editor.confirmHome?.("J:/engine-home")).toBe(true);
    expect(showWarningMessage).toHaveBeenCalledWith(
      "Use J:/engine-home as the Haruyuki engine home?",
      {
        modal: true,
        detail:
          "The engine will restart in this directory. Sessions and settings from the current home will no longer be shown until you switch back.",
      },
      "Use This Home",
    );
  });
});
