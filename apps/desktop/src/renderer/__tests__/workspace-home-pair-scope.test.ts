/**
 * A conversation pair belongs to the engine home that published it.
 *
 * Why this is its own case
 *   Two homes allocate their own agent ids, so the same id names a different agent
 *   under each. A per-agent layout keyed only by id would hand one home's
 *   conversation to the other, and the live view would paint it before anything
 *   could notice. The key is (home, agent); this case pins that the pair travels
 *   with the home half too: a status that names a new home and a pair is one
 *   engine's statement, and neither the live document nor a stored entry may mix
 *   the two.
 *
 *   The stores are module state, so the case drives the real publishes in the
 *   order the runtime gate makes them -- home first, then the pair -- and reads
 *   the document the shell would paint.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LayoutDoc, LayoutTab } from "@haruyuki/protocol";

// `stores.ts` reads the preload surface through `boot.ts`, which touches the DOM.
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
  shellBridge: undefined,
}));

import { DEFAULT_LAYOUT } from "../default-layout.js";
import {
  commitWorkspaceAgentLayout,
  layoutView,
  publishLayout,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
  workspaceAgentLayoutFence,
} from "../stores.js";
import {
  readWorkspaceAgentLayouts,
  WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY,
  type WorkspaceAgentLayoutBundle,
} from "../workspace-agent-layout.js";

const HOME_A = "home-a";
const HOME_B = "home-b";
/** The same agent id exists under both homes, and is a different agent in each. */
const AGENT = "agent-shared";
const A_PAIR = { agentId: AGENT, conversationId: "conv-home-a-111111" };
const B_PAIR = { agentId: AGENT, conversationId: "conv-home-b-222222" };

/** The tab a window-following conversation tab is stored as. */
const FOLLOWING_TAB: LayoutTab = {
  tabId: "conversation-legacy",
  pageId: "conversation",
};

/** @returns a document with one conversation tab that names no pair */
function followingTabDocument(): LayoutDoc {
  return {
    ...DEFAULT_LAYOUT,
    root: {
      type: "panel",
      id: "main",
      tabs: [FOLLOWING_TAB],
      activeTabId: FOLLOWING_TAB.tabId,
    },
  };
}

/** @returns the conversation tab the live document is painting */
function liveConversationTab(): LayoutTab | undefined {
  const root = layoutView.doc.root;

  if (root.type !== "panel") return undefined;

  return root.tabs.find((tab) => tab.pageId === "conversation");
}

/** @returns the bundle the live document carries, when it carries one */
function liveBundle(): WorkspaceAgentLayoutBundle | null {
  const read = readWorkspaceAgentLayouts(layoutView.doc.extras);

  return read.status === "ok" ? read.bundle : null;
}

/** @param home the home token @param agentId the agent @returns its stored pair */
function storedPair(home: string, agentId: string): { readonly conversationId: string } | null {
  return liveBundle()?.layouts[home]?.[agentId]?.lastConversation ?? null;
}

/** Put the live document's bundle back with one extra entry seeded. */
function withSeededEntry(
  bundle: WorkspaceAgentLayoutBundle,
  home: string,
  entryRoot: LayoutDoc["root"],
): LayoutDoc {
  const seeded: WorkspaceAgentLayoutBundle = {
    ...bundle,
    layouts: {
      ...bundle.layouts,
      [home]: { ...(bundle.layouts[home] ?? {}), [AGENT]: { root: entryRoot, extras: {} } },
    },
  };

  return {
    ...layoutView.doc,
    extras: { ...(layoutView.doc.extras ?? {}), [WORKSPACE_AGENT_LAYOUT_EXTRAS_KEY]: seeded },
  };
}

beforeEach(() => {
  publishRuntimeConversation(null);
  publishRuntimeDraftHome({ home: HOME_A, generation: 1 });
  publishLayout(DEFAULT_LAYOUT, 0);
  publishRuntimeConversation(A_PAIR);
});

describe("a pair published by one engine home", () => {
  it("is not painted or stored under another home's layout, even for the same agent id", () => {
    // Home A's workspace, with a window-following tab the shell fills from A's pair.
    publishLayout(
      {
        ...followingTabDocument(),
        ...(layoutView.doc.extras === undefined ? {} : { extras: layoutView.doc.extras }),
      },
      1,
    );
    expect(liveConversationTab()?.props?.["conversationId"]).toBe(A_PAIR.conversationId);
    expect(storedPair(HOME_A, AGENT)).toEqual({ ...A_PAIR });

    // Home B already has a workspace from an earlier run: a window-following tab
    // with no pair of its own. It is what the home switch will paint.
    const bundle = liveBundle();

    if (bundle === null) throw new Error("the first activation stored no bundle");

    publishLayout(withSeededEntry(bundle, HOME_B, followingTabDocument().root), 2);
    expect(storedPair(HOME_B, AGENT)).toBeNull();

    // The switch arrives while A's pair is still the standing one. It must not be
    // adopted into B's layout: the pair names A's engine, and B's agent id is a
    // different agent. A's own record keeps its pair.
    publishRuntimeDraftHome({ home: HOME_B, generation: 2 });

    expect(liveConversationTab()?.props?.["conversationId"]).toBeUndefined();
    expect(storedPair(HOME_B, AGENT)).toBeNull();
    expect(storedPair(HOME_A, AGENT)).toEqual({ ...A_PAIR });

    // B's own pair arrives: now the tab is filled and the record follows it.
    publishRuntimeConversation(B_PAIR);

    expect(liveConversationTab()?.props?.["conversationId"]).toBe(B_PAIR.conversationId);
    expect(storedPair(HOME_A, AGENT)).toEqual({ ...A_PAIR });

    // A write from B's frame records B's pair under B's home and leaves A's alone.
    const fence = workspaceAgentLayoutFence();
    const committed = commitWorkspaceAgentLayout(followingTabDocument(), fence);

    expect(committed).not.toBeNull();
    expect(storedPair(HOME_B, AGENT)).toEqual({ ...B_PAIR });
    expect(storedPair(HOME_A, AGENT)).toEqual({ ...A_PAIR });
  });
});
