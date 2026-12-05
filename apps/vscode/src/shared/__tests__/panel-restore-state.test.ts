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

  it("restores the pages whose identity is the page alone", () => {
    // The domain pages are drawn from the build itself: they have no engine home
    // and no conversation to bind, so their identity is the page and its
    // instance, exactly like the settings page's.
    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const pageOnly = { ...panel, pageId, home: null, target: null };

      expect(decodePanelRestoreState(pageOnly)).toEqual(pageOnly);
    }

    // A page-only page cannot claim a home or a binding it never had: a restore
    // would then compare a scope and bind a pair this page cannot verify.
    const search = { ...panel, pageId: "search" as const, home: null, target: null };

    expect(decodePanelRestoreState({ ...search, home: panel.home })).toBeNull();
    expect(decodePanelRestoreState({ ...search, target: panel.target })).toBeNull();
  });

  it("leaves the gallery page outside the restore contract", () => {
    // The gallery saves no identity in this build. Reading a state that names it
    // would draw a page this build never restored, so the value is refused and
    // the editor's tab is left where it was.
    expect(
      decodePanelRestoreState({ ...panel, pageId: "patterns", home: null, target: null }),
    ).toBeNull();
  });
});
