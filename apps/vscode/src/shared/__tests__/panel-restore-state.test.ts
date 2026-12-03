import { describe, expect, it } from "vitest";

import { decodePanelRestoreState, PANEL_RESTORE_VERSION } from "../panel-restore-state.js";

describe("panel restore identity", () => {
  const panel = {
    version: PANEL_RESTORE_VERSION,
    pageId: "conversation",
    home: "C:\\engine",
    instanceId: "editor-instance",
    target: { agentId: "agent-a", conversationId: "default" },
  };

  it("round-trips only the host-confirmed identity", () => {
    expect(
      decodePanelRestoreState({
        ...panel,
        selectedText: "unrelated",
        target: { ...panel.target, messages: [{ text: "transcript" }] },
      }),
    ).toEqual(panel);
    expect(decodePanelRestoreState({ ...panel, home: "\\\\server\\share\\engine" })).not.toBeNull();
  });

  it("refuses a relative home, incomplete target, and incompatible version", () => {
    expect(decodePanelRestoreState({ ...panel, home: "engine" })).toBeNull();
    expect(decodePanelRestoreState({ ...panel, target: { conversationId: "default" } })).toBeNull();
    expect(decodePanelRestoreState({ ...panel, version: 0 })).toBeNull();
  });

  it("restores the settings page without assigning it a conversation", () => {
    const settings = { ...panel, pageId: "settings", home: null, target: null };
    expect(decodePanelRestoreState(settings)).toEqual(settings);
    expect(decodePanelRestoreState({ ...settings, target: panel.target })).toBeNull();
  });
});
