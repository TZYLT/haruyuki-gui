// @vitest-environment jsdom
/**
 * The topic page's jump, as the desktop shell runs it.
 *
 * Two properties are the point of this file. First, the fallback id is the
 * engine's block boundary, copied verbatim: the fixtures' boundary ids look
 * unlike anchors on purpose, so an implementation that derived a cut from a page
 * index fails here. Second, the native path is the shell's existing one: the
 * conversation pane is opened through the layout store and the message is handed
 * to that pane's anchor store, which is what the conversation page's reveal reads.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Block, LayoutDoc, LayoutNode, LayoutTab, TextBlock } from "@haruyuki/protocol";

// The shell's boot module reads the renderer document at import time; the open
// path below reaches it through the settings hand-off, and a window is not what
// this file tests.
vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: null,
}));

import { dropMessageAnchor, messageAnchorSnapshot } from "../open-at-message.js";
import { layoutView, publishLayout, workspaceAgentLayoutFence } from "../stores.js";
import {
  createDesktopJumpPorts,
  jumpCandidates,
  jumpToTopic,
  type DesktopJumpPorts,
  type JumpBridge,
} from "../topic-page-jump.js";
import type { TopicPageJumpRequest } from "../topic-page-state.js";

/**
 * Every conversation tab in one layout document.
 *
 * @param doc the document to walk
 * @returns its tabs, in reading order
 */
function conversationTabs(doc: LayoutDoc): readonly LayoutTab[] {
  return tabsIn(doc.root);
}

/** @param node one document node @returns its tabs, recursively */
function tabsIn(node: LayoutNode): readonly LayoutTab[] {
  return node.type === "panel" ? node.tabs : node.children.flatMap(tabsIn);
}

/** The panel's agent; the topic page draws one agent's readings. */
const AGENT = "agent-a";

/** The request a block row makes: a user-marked anchor first, the engine cut after. */
const REQUEST: TopicPageJumpRequest = {
  conversationId: "conv-1",
  anchorMessageId: "message-anchor",
  boundaryMessageId: "engine-cut-7",
};

/** One text block, with the fields the content model declares. */
function textBlock(messageId: string): TextBlock {
  return {
    id: `${messageId}:text`,
    messageId,
    runId: null,
    role: "user",
    type: "text",
    text: `body of ${messageId}`,
    flavor: "markdown",
    status: "complete",
  };
}

/** The shell's original layout, restored after a case that opens a tab. */
const ORIGINAL_LAYOUT = layoutView.doc;

afterEach(() => {
  const anchor = messageAnchorSnapshot();

  if (anchor !== null) dropMessageAnchor(anchor.requestId);

  publishLayout(ORIGINAL_LAYOUT, layoutView.revision);
});

describe("the jump ladder", () => {
  it("tries the anchor first and the engine's boundary second", () => {
    expect(jumpCandidates(REQUEST)).toEqual([
      { messageId: "message-anchor", landing: "anchor" },
      { messageId: "engine-cut-7", landing: "boundary" },
    ]);
  });

  it("offers the boundary alone when the reading no longer held the anchor", () => {
    expect(jumpCandidates({ ...REQUEST, anchorMessageId: null })).toEqual([
      { messageId: "engine-cut-7", landing: "boundary" },
    ]);
  });

  it("offers nothing when the reading gave no id at all", () => {
    expect(jumpCandidates({ ...REQUEST, anchorMessageId: null, boundaryMessageId: null })).toEqual(
      [],
    );
  });
});

describe("running one jump", () => {
  it("opens at the anchor when the conversation holds it", async () => {
    const openAt = vi.fn<DesktopJumpPorts["openAt"]>(async () => ({ status: "opened" }));

    const outcome = await jumpToTopic(REQUEST, AGENT, { openAt });

    expect(outcome).toEqual({ kind: "landed", messageId: "message-anchor", landing: "anchor" });
    expect(openAt).toHaveBeenCalledExactlyOnceWith({
      agentId: AGENT,
      conversationId: "conv-1",
      messageId: "message-anchor",
    });
  });

  it("falls back to the engine's boundary when the anchor is gone", async () => {
    const openAt = vi
      .fn<DesktopJumpPorts["openAt"]>()
      .mockResolvedValueOnce({ status: "missing" })
      .mockResolvedValueOnce({ status: "opened" });

    const outcome = await jumpToTopic(REQUEST, AGENT, { openAt });

    expect(outcome).toEqual({ kind: "landed", messageId: "engine-cut-7", landing: "boundary" });
    expect(openAt.mock.calls.map((call) => call[0]?.messageId)).toEqual([
      "message-anchor",
      "engine-cut-7",
    ]);
  });

  it("opens nothing and names the reason when the conversation holds neither id", async () => {
    const openAt = vi.fn<DesktopJumpPorts["openAt"]>(async () => ({ status: "missing" }));

    const outcome = await jumpToTopic(REQUEST, AGENT, { openAt });

    expect(outcome).toEqual({
      kind: "unavailable",
      reason: "The message this topic points at is no longer in the conversation.",
    });
    expect(openAt).toHaveBeenCalledTimes(2);
  });

  it("keeps a failed read's own sentence instead of claiming the target is gone", async () => {
    const openAt = vi.fn<DesktopJumpPorts["openAt"]>(async () => ({
      status: "unreadable",
      detail: "the conversation history channel closed",
    }));

    const outcome = await jumpToTopic(REQUEST, AGENT, { openAt });

    expect(outcome).toEqual({ kind: "failed", reason: "the conversation history channel closed" });
    expect(openAt).toHaveBeenCalledTimes(1);
  });

  it("stops when the pane that asked is no longer the pane on screen", async () => {
    const openAt = vi.fn<DesktopJumpPorts["openAt"]>(async () => ({ status: "stale" }));

    const outcome = await jumpToTopic(REQUEST, AGENT, { openAt });

    expect(outcome).toEqual({
      kind: "failed",
      reason: "The conversation changed while its topic was being located.",
    });
    expect(openAt).toHaveBeenCalledTimes(1);
  });
});

describe("the desktop's own open path", () => {
  /**
   * A bridge whose history answers scripted pages.
   *
   * The reader only ever passes a pair and a `before` cursor, so a case scripts
   * what each call answers rather than what target it asked about.
   *
   * @param pages one page per call, in order
   * @returns the bridge
   */
  function bridgeOf(pages: readonly (readonly string[])[]): JumpBridge {
    let call = 0;

    return {
      invoke: async () => {
        const messageIds = pages[Math.min(call, pages.length - 1)] ?? [];
        call += 1;

        return {
          blocks: messageIds.map(textBlock) as readonly Block[],
          hasMore: false,
          cursor: null,
          error: null,
        };
      },
    };
  }

  it("opens the pane through the layout store and points it at the anchor", async () => {
    const ports = createDesktopJumpPorts({
      bridge: bridgeOf([["message-anchor"]]),
      isCurrent: () => true,
    });

    const outcome = await jumpToTopic(REQUEST, AGENT, ports);

    expect(outcome).toEqual({ kind: "landed", messageId: "message-anchor", landing: "anchor" });

    const tab = conversationTabs(layoutView.doc).find(
      (candidate) => candidate.pageId === "conversation",
    );

    expect(tab?.props?.["agentId"]).toBe(AGENT);
    expect(tab?.props?.["conversationId"]).toBe("conv-1");

    // The anchor is addressed to the pane the opener just resolved, which is what
    // makes the conversation page claim it rather than another pane of the same
    // conversation.
    expect(messageAnchorSnapshot()).toMatchObject({
      agentId: AGENT,
      conversationId: "conv-1",
      messageId: "message-anchor",
      instanceId: tab?.tabId,
      generation: workspaceAgentLayoutFence().generation,
    });
  });

  it("points the pane at the engine's boundary when the anchor is not in the conversation", async () => {
    const ports = createDesktopJumpPorts({
      bridge: bridgeOf([["message-other"], ["engine-cut-7"]]),
      isCurrent: () => true,
    });

    const outcome = await jumpToTopic(REQUEST, AGENT, ports);

    expect(outcome).toEqual({ kind: "landed", messageId: "engine-cut-7", landing: "boundary" });
    expect(messageAnchorSnapshot()?.messageId).toBe("engine-cut-7");
  });

  it("opens nothing when the window has no engine to read from", async () => {
    const ports = createDesktopJumpPorts({ bridge: null, isCurrent: () => true });

    const outcome = await jumpToTopic(REQUEST, AGENT, ports);

    expect(outcome.kind).toBe("failed");
    expect(messageAnchorSnapshot()).toBeNull();
  });
});
