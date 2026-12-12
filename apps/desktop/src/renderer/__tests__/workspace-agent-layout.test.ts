/**
 * The per-agent layout split: one workspace per home and agent, and the fences
 * that keep a late write out of the workspace the reader moved to.
 *
 * What this pins
 *   A layout belongs to the pair the main process activated -- the canonical home
 *   token beside the agent id -- not to the agent alone, because two homes can
 *   host an agent with the same id. Switching to another pair shows that pair's
 *   own workspace (or an empty one), switching back restores what the reader
 *   arranged, and a write produced under a pair the window has left is dropped
 *   rather than landing in the new one. A document written before the split has
 *   no owner and is given to the first pair that activates, whichever of the home
 *   and agent notices arrives first.
 *
 * Why the controller rather than a mounted window
 *   The rule lives in `createWorkspaceAgentLayoutController`; the window only
 *   supplies the home and the callbacks. A controller built per case is hermetic
 *   -- no module singleton, no bridge -- which is what lets the ordering cases
 *   below be stated as the two orders in which the shell can report the home and
 *   the conversation pair.
 */

import { describe, expect, it } from "vitest";

import {
  LAYOUT_DOC_VERSION,
  type LayoutDoc,
  type LayoutNode,
  type LayoutTab,
} from "@haruyuki/protocol";

import { WORKSPACE_DEFAULT_LAYOUT } from "../../shared/workspace-default-layout.js";
import {
  activeWorkspaceAgentId,
  layoutView,
  publishRuntimeConversation,
  publishRuntimeDraftHome,
  selectWorkspaceAgentLayout,
  subscribeRuntimeConversation,
  runtimeConversationIdentity,
} from "../stores.js";
import {
  createWorkspaceAgentLayoutController,
  readWorkspaceAgentLayouts,
  writeWorkspaceAgentLayouts,
  type WorkspaceAgentLayoutController,
} from "../workspace-agent-layout.js";

/** @param doc one layout document @returns its conversation tab titles, in dock order */
function tabTitles(doc: LayoutDoc): string[] {
  const visit = (node: LayoutNode): string[] => {
    if (node.type === "split") return node.children.flatMap(visit);

    return node.tabs
      .filter((tab) => tab.pageId === "conversation")
      .map((tab) => String(tab.props?.["title"] ?? tab.tabId));
  };

  return visit(doc.root);
}

/**
 * A document whose main panel holds one pinned conversation tab per title.
 *
 * Pinned rather than window-following so the controller stores the pair with the
 * tab instead of deriving it from the live conversation, which keeps these cases
 * about the layout split alone.
 *
 * @param titles the titles to open, in dock order
 * @returns the document
 */
function conversationDoc(...titles: string[]): LayoutDoc {
  const tabs: LayoutTab[] = titles.map((title, index) => ({
    tabId: `conversation-${String(index + 1)}`,
    pageId: "conversation",
    props: {
      agentId: "shared",
      conversationId: `conversation-${String(index + 1)}`,
      followsWindow: false,
      title,
    },
  }));

  return {
    version: LAYOUT_DOC_VERSION,
    activePanelId: "main",
    root: { type: "panel", id: "main", tabs },
  };
}

/** A controller over one mutable home token, with its writes recorded. */
interface Bench {
  readonly controller: WorkspaceAgentLayoutController;
  /** The home the composition root would report; assign to simulate activation. */
  home: string | null;
  /** Every document the controller published, oldest first. */
  readonly published: LayoutDoc[];
  /** Documents an activation asked the shell to persist. */
  readonly saves: LayoutDoc[];
}

/**
 * Build one controller.
 *
 * @param initialDoc the document the shell starts with
 * @returns the controller and the state a case drives it with
 */
function bench(initialDoc: LayoutDoc = WORKSPACE_DEFAULT_LAYOUT): Bench {
  const state = {
    home: null as string | null,
    published: [] as LayoutDoc[],
    saves: [] as LayoutDoc[],
  };
  const controller = createWorkspaceAgentLayoutController({
    initialDoc,
    initialRevision: 1,
    defaultDoc: WORKSPACE_DEFAULT_LAYOUT,
    home: () => state.home,
    conversation: () => null,
    onChange: (doc) => state.published.push(doc),
    onSaveRequest: (doc) => state.saves.push(doc),
  });

  return {
    controller,
    published: state.published,
    saves: state.saves,
    get home(): string | null {
      return state.home;
    },
    set home(value: string | null) {
      state.home = value;
    },
  };
}

/**
 * The bundle a document carries, for assertions about what was stored.
 *
 * @param doc the document
 * @returns the bundle's layouts
 */
function layoutsOf(doc: LayoutDoc): Record<string, Record<string, unknown>> {
  const read = readWorkspaceAgentLayouts(doc.extras);

  if (read.status !== "ok") throw new Error(`the document carries no bundle (${read.status})`);

  return read.bundle.layouts;
}

describe("the per-agent layout controller", () => {
  it("gives two homes' same-named agent their own workspace and restores each on a switch back", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Home A notes"), state.controller.fence());

    expect(tabTitles(state.controller.view().doc)).toEqual(["Home A notes"]);

    // The second home names the same agent. Its workspace is empty because
    // nothing has been arranged there yet: inheriting home A's tabs would be the
    // cross-home leak the pair key exists to prevent.
    state.home = "home-b";
    state.controller.setHome("home-b");

    expect(tabTitles(state.controller.view().doc)).toEqual([]);
    expect(state.controller.activeHome()).toBe("home-b");
    expect(state.controller.activeAgentId()).toBe("shared");

    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Home B notes"), state.controller.fence());

    expect(tabTitles(state.controller.view().doc)).toEqual(["Home B notes"]);

    // Back to A: its own arrangement, not the one that replaced it on screen.
    state.home = "home-a";
    state.controller.setHome("home-a");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Home A notes"]);

    state.home = "home-b";
    state.controller.setHome("home-b");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Home B notes"]);

    // Both buckets are in the stored bag, side by side.
    const layouts = layoutsOf(state.controller.view().doc);

    expect(Object.keys(layouts["home-a"] ?? {})).toEqual(["shared"]);
    expect(Object.keys(layouts["home-b"] ?? {})).toEqual(["shared"]);
  });

  it("drops a commit produced under a home the window has left", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Home A notes"), state.controller.fence());

    // A frame rendered before the switch still holds this fence.
    const staleFence = state.controller.fence();

    state.home = "home-b";
    state.controller.setHome("home-b");

    expect(state.controller.commit(conversationDoc("Late home A write"), staleFence)).toBeNull();
    expect(tabTitles(state.controller.view().doc)).toEqual([]);
  });

  it("drops a commit produced under an agent the reader has left, even in the same home", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");
    const staleFence = state.controller.fence();

    state.controller.select("other");

    expect(state.controller.commit(conversationDoc("Late shared write"), staleFence)).toBeNull();
    expect(state.controller.activeAgentId()).toBe("other");
    expect(tabTitles(state.controller.view().doc)).toEqual([]);
  });

  it("stays on the reader's agent when a ready status repeats the agent the run started with", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");

    // Startup: the runtime reports its first pair.
    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Shared notes"), state.controller.fence());

    // The reader chooses another agent.
    state.controller.select("other");

    // A status push for the pair the run started with arrives late, and repeats
    // it: an automatic activation must not drag the workspace back.
    expect(state.controller.activate("shared")).toBeNull();
    expect(state.controller.activate("shared")).toBeNull();

    expect(state.controller.activeAgentId()).toBe("other");
    expect(tabTitles(state.controller.view().doc)).toEqual([]);
  });

  it("adopts a legacy layout when the conversation pair arrives before the home token", () => {
    const state = bench(conversationDoc("Legacy tabs"));

    // The pair names an agent while no home is active yet: there is nothing to
    // key by, so the document is untouched.
    expect(state.controller.activate("shared")).toBeNull();
    expect(tabTitles(state.controller.view().doc)).toEqual(["Legacy tabs"]);

    // The home token arrives. The pair's entry is created from the document that
    // was showing, which is the migration: nothing arranged is thrown away.
    state.home = "home-a";
    state.controller.setHome("home-a");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Legacy tabs"]);
    expect(Object.keys(layoutsOf(state.controller.view().doc)["home-a"] ?? {})).toEqual(["shared"]);
  });

  it("adopts a legacy layout when the home token arrives before the conversation pair", () => {
    const state = bench(conversationDoc("Legacy tabs"));

    // The home activation runs first and no agent is named yet. The legacy
    // document has no owner, so it must be kept for the pair that is about to be
    // named rather than replaced by the default workspace.
    state.home = "home-a";
    state.controller.setHome("home-a");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Legacy tabs"]);

    state.controller.activate("shared");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Legacy tabs"]);
    expect(Object.keys(layoutsOf(state.controller.view().doc)["home-a"] ?? {})).toEqual(["shared"]);
  });

  it("keeps this pair's stored layout when the same agent is activated again", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Kept tabs"), state.controller.fence());

    // A status push repeating the same pair is not a move: the workspace it
    // names is already showing, and rebuilding it would reset the reader's pages.
    expect(state.controller.activate("shared")).toBeNull();

    expect(tabTitles(state.controller.view().doc)).toEqual(["Kept tabs"]);
  });

  it("keeps every other agent's bucket when one agent's layout is saved", () => {
    const state = bench();

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");
    state.controller.commit(conversationDoc("Shared tabs"), state.controller.fence());

    state.controller.select("other");
    state.controller.commit(conversationDoc("Other tabs"), state.controller.fence());
    state.controller.select("shared");

    expect(tabTitles(state.controller.view().doc)).toEqual(["Shared tabs"]);
    expect(Object.keys(layoutsOf(state.controller.view().doc)["home-a"] ?? {}).sort()).toEqual([
      "other",
      "shared",
    ]);
  });

  it("keeps the rail arrangement and its widths with the pair they were arranged in", () => {
    const state = bench();
    // The rail cards and their pixel widths travel in the layout document's own
    // extras, so they are per pair for the same reason the tabs are: the entry
    // stores the whole document's extras, not only its root.
    const arrangement = {
      version: 1,
      left: [],
      right: [],
      extras: { leftWidth: 240, rightWidth: 200 },
    };

    state.home = "home-a";
    state.controller.setHome("home-a");
    state.controller.activate("shared");

    const arranged: LayoutDoc = {
      ...conversationDoc("Shared tabs"),
      extras: { "workspace.rails": arrangement },
    };

    state.controller.commit(arranged, state.controller.fence());
    state.controller.select("other");
    state.controller.select("shared");

    expect(state.controller.view().doc.extras?.["workspace.rails"]).toEqual(arrangement);
  });
});

describe("the stores' handling of repeated runtime pairs", () => {
  it("does not wake the workspace when the same ready pair is pushed twice", () => {
    // Clear any pair a previous case published, then push one pair twice. The
    // value has not changed, so the frame must not be rebuilt for it: a rebuild
    // would remount the dock and reset the reader's scroll and pages.
    publishRuntimeConversation(null);
    const before = layoutView.doc;
    const seen: unknown[] = [];
    const off = subscribeRuntimeConversation(() => seen.push(runtimeConversationIdentity));

    publishRuntimeConversation({ agentId: "repeat", conversationId: "conversation-1" });
    publishRuntimeConversation({ agentId: "repeat", conversationId: "conversation-1" });

    expect(seen).toHaveLength(1);
    expect(layoutView.doc).toBe(before);

    off();
  });

  it("stays on the reader's agent when a ready push for the first pair arrives late", () => {
    publishRuntimeDraftHome({ home: "home-repeat", generation: 1 });
    publishRuntimeConversation({ agentId: "start", conversationId: "conversation-1" });
    selectWorkspaceAgentLayout("chosen");

    // The run's first pair arrives again -- the status channel repeats it -- but
    // the reader already chose another agent, so the automatic activation is
    // refused and the workspace stays where the reader put it.
    publishRuntimeConversation({ agentId: "start", conversationId: "conversation-2" });

    expect(activeWorkspaceAgentId()).toBe("chosen");
  });
});

describe("sanitizing recursive empty extras chains", () => {
  it("strips a 500-deep nested extras.extras chain on read and write", () => {
    let nested: Record<string, unknown> = {};
    for (let i = 0; i < 500; i += 1) {
      nested = { extras: nested };
    }

    const rawExtras: Record<string, unknown> = {
      "workspace.agentLayouts": {
        version: 1,
        active: null,
        layouts: {},
        extras: nested,
      },
    };

    const read = readWorkspaceAgentLayouts(rawExtras);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;

    expect(read.bundle.extras).toEqual({});

    const written = writeWorkspaceAgentLayouts(undefined, {
      ...read.bundle,
      extras: { extras: nested },
    });
    expect(written.status).toBe("written");
    if (written.status !== "written") return;

    const stored = written.extras["workspace.agentLayouts"] as Record<string, unknown>;
    expect("extras" in stored).toBe(false);
  });
});
