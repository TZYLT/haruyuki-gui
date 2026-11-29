/**
 * Focused tests for the tier editor's value machine.
 *
 * What these protect is the second step: the allow-everything tier is never
 * applied on the pick alone, the confirmation is asked again on every pick, and a
 * busy or confirming editor cannot produce a request. Nothing here renders, so a
 * failure names the rule rather than a query.
 */

import { describe, expect, it } from "vitest";

import {
  MODE_EDITOR_STATE_LAYER,
  applyableMode,
  cancelMode,
  chooseMode,
  confirmableMode,
  initialModeEditorState,
  modeEditorOffered,
  needsConfirmation,
} from "./mode-editor-state.js";
import { PERMISSION_MODE_CHOICES } from "./contract.js";

describe("the tier list", () => {
  it("names itself in diagnostics", () => {
    expect(MODE_EDITOR_STATE_LAYER).toBe("page/settings-main/mode-editor-state");
  });

  it("offers exactly the four tiers the engine accepts", () => {
    expect([...PERMISSION_MODE_CHOICES]).toEqual([
      "strict",
      "standard",
      "acceptEdits",
      "unrestricted",
    ]);
  });
});

describe("which picks owe a confirmation", () => {
  it("asks only for the tier that answers every request without asking", () => {
    expect(needsConfirmation("unrestricted")).toBe(true);
    expect(needsConfirmation("strict")).toBe(false);
    expect(needsConfirmation("standard")).toBe(false);
    expect(needsConfirmation("acceptEdits")).toBe(false);
  });

  it("arms the confirmation on the pick itself", () => {
    expect(chooseMode("unrestricted")).toEqual({ choice: "unrestricted", confirming: true });
    expect(chooseMode("standard")).toEqual({ choice: "standard", confirming: false });
  });

  it("arms it again after a cancelled attempt", () => {
    const cancelled = cancelMode();

    expect(cancelled).toEqual(initialModeEditorState());
    expect(chooseMode("unrestricted").confirming).toBe(true);
  });
});

describe("what the control may send", () => {
  it("sends a chosen tier only through the explicit apply", () => {
    expect(applyableMode(chooseMode("acceptEdits"), "standard", false)).toBe("acceptEdits");
  });

  it("does not send while the confirmation stands", () => {
    expect(applyableMode(chooseMode("unrestricted"), "standard", false)).toBeNull();
    expect(confirmableMode(chooseMode("unrestricted"), false)).toBe("unrestricted");
  });

  it("does not send the tier already in force", () => {
    expect(applyableMode(chooseMode("standard"), "standard", false)).toBeNull();
  });

  it("does not send while another write travels", () => {
    expect(applyableMode(chooseMode("acceptEdits"), "standard", true)).toBeNull();
    expect(confirmableMode(chooseMode("unrestricted"), true)).toBeNull();
  });

  it("has nothing to send before a pick", () => {
    expect(applyableMode(initialModeEditorState(), "standard", false)).toBeNull();
    expect(confirmableMode(initialModeEditorState(), false)).toBeNull();
  });
});

describe("when the control is offered at all", () => {
  it("offers it only for the engine's own unlocked answer", () => {
    expect(modeEditorOffered("unlocked")).toBe(true);
    expect(modeEditorOffered("locked")).toBe(false);
    expect(modeEditorOffered("unreported")).toBe(false);
    expect(modeEditorOffered("unreadable")).toBe(false);
  });
});
