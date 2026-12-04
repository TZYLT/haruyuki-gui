// @vitest-environment jsdom
/**
 * The settings entry a VS Code conversation document publishes to its page.
 *
 * The settings page is a document of its own, so a conversation document never
 * has its provider. These cases mount the real panel transport host -- the
 * normal entry, with no settings provider anywhere -- and check that the command
 * slot it publishes states the host-resolved pair and the settings routes this
 * build draws, so the page can open the settings document at one of them.
 */

import { render } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useConversationTransport, type ConversationCommandTransport } from "@haruyuki/ui";

import { PanelTransportHost } from "../panel-transport-host.js";
import { createSessionViews } from "../session-views.js";

/** The pair the extension host resolved for this document. */
const PAIR = { agentId: "agent-1", conversationId: "conv-1" };

/** Every message this document posted to the host. */
const posted: unknown[] = [];

/** A page handle in place of `acquireVsCodeApi()`. */
const api = {
  postMessage(message: unknown): void {
    posted.push(message);
  },
  getState: () => ({}),
  setState: () => undefined,
};

/** What one mounted host published. */
let published: ConversationCommandTransport | undefined;

/** Publish the slot the page reads, so a case can inspect it. */
function Capture(): ReactElement | null {
  const transport = useConversationTransport();

  published = transport.commands;

  return null;
}

/**
 * Mount the host for one document.
 *
 * @param agentId the agent the host resolved, or `null` before it does
 */
function mountHost(agentId: string | null): void {
  posted.length = 0;
  published = undefined;

  render(
    <PanelTransportHost
      conversationId={PAIR.conversationId}
      agentId={agentId}
      sessionViews={createSessionViews()}
    >
      <Capture />
    </PanelTransportHost>,
  );
}

beforeEach(() => {
  Object.defineProperty(globalThis, "acquireVsCodeApi", {
    value: () => api,
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
});

describe("the VS Code settings route on a conversation document", () => {
  it("states the host's pair and the routes the settings page draws", () => {
    mountHost(PAIR.agentId);

    expect(published?.settings).toMatchObject({
      scope: PAIR,
      sections: { secrets: true, experiments: true, compaction: true },
    });
  });

  it("publishes no slot before the host resolved a pair", () => {
    mountHost(null);

    // The page has no conversation to run a command against yet, so this build
    // publishes no command slot at all rather than one with an invented scope.
    expect(published).toBeUndefined();
  });

  it("waits for the host's live settings context before offering a working-directory write", () => {
    mountHost(PAIR.agentId);

    expect(published?.settings?.writeCwd).toBeUndefined();
  });
});
