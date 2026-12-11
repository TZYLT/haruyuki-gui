/**
 * The teardown bookkeeping the command lifecycle runs.
 *
 * Two rules are pinned here, and both are about what a second teardown must not
 * do: the route registrars are released separately from the IPC channels,
 * because the lifecycle disposes the session between the two, and a cell that
 * has already run never runs again. A disposer that kept its function would
 * unregister a channel twice, which the first teardown already did.
 */

import { describe, expect, it } from "vitest";

import { createChannelDisposers } from "../disposers.js";

describe("the channel disposers", () => {
  it("releases only the two route registrars when the routes go", () => {
    const ran: string[] = [];
    const disposers = createChannelDisposers();

    disposers.conversationCommands.current = () => ran.push("conversation-commands");
    disposers.messageSearch.current = () => ran.push("message-search");
    disposers.claim.current = () => ran.push("claim");

    disposers.disposeRoutes();

    expect(ran).toEqual(["conversation-commands", "message-search"]);
  });

  it("releases only the IPC channels when the channels go", () => {
    const ran: string[] = [];
    const disposers = createChannelDisposers();

    disposers.claim.current = () => ran.push("claim");
    disposers.settings.current = () => ran.push("settings");
    disposers.usage.current = () => ran.push("usage");
    disposers.quota.current = () => ran.push("quota");
    disposers.workspaceTree.current = () => ran.push("workspace-tree");
    disposers.queueRemove.current = () => ran.push("queue-remove");
    disposers.contextLimit.current = () => ran.push("context-limit");
    disposers.conversationWrite.current = () => ran.push("conversation-write");
    disposers.conversationModel.current = () => ran.push("conversation-model");
    disposers.contextPending.current = () => ran.push("context-pending");
    disposers.conversationCommands.current = () => ran.push("conversation-commands");

    disposers.disposeChannels();

    expect(ran).toEqual([
      "claim",
      "settings",
      "usage",
      "quota",
      "workspace-tree",
      "queue-remove",
      "context-limit",
      "conversation-write",
      "conversation-model",
      "context-pending",
    ]);
  });

  it("empties a cell once it has run", () => {
    const disposers = createChannelDisposers();
    let calls = 0;

    disposers.settings.current = () => {
      calls += 1;
    };

    disposers.disposeRoutes();

    expect(calls).toBe(0);

    disposers.disposeChannels();
    disposers.disposeChannels();

    expect(calls).toBe(1);
    expect(disposers.settings.current).toBeNull();
  });

  it("runs without a single filed teardown", () => {
    const disposers = createChannelDisposers();

    expect(() => {
      disposers.disposeRoutes();
      disposers.disposeChannels();
    }).not.toThrow();
  });
});
