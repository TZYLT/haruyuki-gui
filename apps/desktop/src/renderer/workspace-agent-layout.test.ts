import { describe, expect, it, vi } from "vitest";
import type { LayoutDoc } from "@haruyuki/protocol";

import { createWorkspaceAgentLayoutController } from "./workspace-agent-layout.js";

function docWithActiveAgent(home: string, agentId: string): LayoutDoc {
  return {
    version: 1,
    root: {
      type: "panel",
      id: "main",
      tabs: [{ tabId: "conv-1", pageId: "conversation" }],
      activeTabId: "conv-1",
    },
    activePanelId: "main",
    extras: {
      "workspace.agentLayouts": {
        version: 1,
        active: { home, agentId },
        layouts: {},
      },
    },
  };
}

describe("createWorkspaceAgentLayoutController", () => {
  it("preserves the restored active agent against automatic runtime activation", () => {
    const onChange = vi.fn();
    const defaultDoc: LayoutDoc = {
      version: 1,
      root: { type: "panel", id: "main", tabs: [] },
    };
    const controller = createWorkspaceAgentLayoutController({
      initialDoc: defaultDoc,
      initialRevision: 0,
      defaultDoc,
      home: () => "C:/home-1",
      conversation: () => ({ agentId: "agent-default", conversationId: "default" }),
      onChange,
    });

    controller.receive(docWithActiveAgent("C:/home-1", "agent-saved"), 3);
    expect(controller.activeAgentId()).toBe("agent-saved");

    // Automatic activation from runtime default conversation must not clobber the restored agent.
    controller.activate("agent-default");
    expect(controller.activeAgentId()).toBe("agent-saved");
  });
});
