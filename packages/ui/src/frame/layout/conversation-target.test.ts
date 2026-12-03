import { describe, expect, it, vi } from "vitest";

import type { LayoutDoc } from "@haruyuki/protocol";

import {
  applyConversationClose,
  applySelectionWriteBack,
  CONVERSATION_PAGE_ID,
  conversationScopeOf,
  conversationViewOf,
  openConversation,
  openConversationSplit,
  planConversationClose,
  planSelectionWriteBack,
  resolveConversationTarget,
  sameScope,
  type ConversationDockAdapter,
  type ConversationDockView,
  type ConversationOpenRequest,
  type ConversationScope,
} from "./conversation-target.js";

/** One agent's conversation, shared by most fixtures. */
const ANA: ConversationScope = { agentId: "agent-ana", conversationId: "conv-1" };

/** Another agent's conversation, which reuses the first one's id on purpose. */
const BO: ConversationScope = { agentId: "agent-bo", conversationId: "conv-1" };

/** The page id the fixtures use for a tab that is not a conversation. */
const OTHER_PAGE = "settings";

/** One tab a fixture opens, before the dock hands out a panel id. */
interface TabSpec {
  /** The page the tab shows; a conversation unless a test needs another one. */
  readonly pageId?: string;
  /** The target the tab shows. Absent on a tab that shows no conversation. */
  readonly agentId?: string;
  readonly conversationId?: string;
  /** The title a list would show. Never part of the identity. */
  readonly title?: string;
  /** Any further page params, such as `followsWindow`. */
  readonly extra?: Readonly<Record<string, unknown>>;
}

/** One group a fixture opens. */
interface GroupSpec {
  readonly groupId: string;
  readonly main: boolean;
  readonly tabs?: readonly TabSpec[];
}

/** A group in the fake dock. */
interface FakeGroup {
  readonly groupId: string;
  readonly main: boolean;
  readonly tabs: string[];
}

/** A tab in the fake dock. */
interface FakeTab {
  readonly panelId: string;
  readonly groupId: string;
  readonly pageId: string;
  readonly params: Record<string, unknown>;
}

/** The fake dock, and what it was asked to do. */
interface FakeDock {
  readonly adapter: ConversationDockAdapter;
  /** Every add, in order. */
  readonly added: ConversationOpenRequest[];
  /** Every activation, in order. */
  readonly activated: string[];
  /** Every close, in order. */
  readonly closed: string[];
  readonly groups: FakeGroup[];
  readonly tabs: FakeTab[];
  /**
   * The host's memory of the last focused main group.
   *
   * It outlives the group on purpose: closing a group's last tab removes the
   * group but not this id, which is the stale focus the resolution must survive.
   */
  lastMainGroupId: string | null;
}

/** @param tab a fixture tab @returns the params the dock would carry for it */
function paramsOf(tab: TabSpec): Record<string, unknown> {
  const params: Record<string, unknown> = { pageId: tab.pageId ?? CONVERSATION_PAGE_ID };

  if (tab.agentId !== undefined) params["agentId"] = tab.agentId;
  if (tab.conversationId !== undefined) params["conversationId"] = tab.conversationId;
  if (tab.title !== undefined) params["title"] = tab.title;

  return { ...params, ...(tab.extra ?? {}) };
}

/**
 * A dock that behaves like the frame's, in memory.
 *
 * It keeps what the real dock keeps and drops what the real dock drops: a group
 * whose last tab closes disappears, an explicit split creates a group beside the
 * reference, and a group opened with no reference becomes the first panel. The
 * default main group is derived from the groups the way the frame derives it, so
 * the tests cannot hand the module a default that contradicts the layout.
 *
 * @param options the groups to open and any remembered main group
 * @returns the dock and the calls it received
 */
function createDock(options: {
  readonly groups: readonly GroupSpec[];
  readonly lastMainGroupId?: string | null;
}): FakeDock {
  const groups: FakeGroup[] = options.groups.map((group) => ({
    groupId: group.groupId,
    main: group.main,
    tabs: [],
  }));
  const tabs: FakeTab[] = [];
  const added: ConversationOpenRequest[] = [];
  const activated: string[] = [];
  const closed: string[] = [];
  let panelSeq = 0;
  let groupSeq = 0;

  /** @param groupId a group id @returns that group */
  const groupOf = (groupId: string): FakeGroup => {
    const group = groups.find((candidate) => candidate.groupId === groupId);

    if (group === undefined) throw new Error(`fixture: no group ${groupId}`);

    return group;
  };

  /** @returns the first panel's new main group */
  const openFirstGroup = (): FakeGroup => {
    const group: FakeGroup = { groupId: `group-${++groupSeq}`, main: true, tabs: [] };

    groups.push(group);

    return group;
  };

  /** @param reference the group the split is anchored to @returns the new group beside it */
  const splitGroup = (reference: FakeGroup): FakeGroup => {
    const group: FakeGroup = {
      groupId: `group-${++groupSeq}`,
      main: reference.main,
      tabs: [],
    };

    groups.splice(groups.indexOf(reference) + 1, 0, group);

    return group;
  };

  for (const spec of options.groups) {
    for (const tab of spec.tabs ?? []) {
      const panelId = `panel-${++panelSeq}`;

      tabs.push({
        panelId,
        groupId: spec.groupId,
        pageId: tab.pageId ?? CONVERSATION_PAGE_ID,
        params: paramsOf(tab),
      });
      groupOf(spec.groupId).tabs.push(panelId);
    }
  }

  const dock: FakeDock = {
    added,
    activated,
    closed,
    groups,
    tabs,
    lastMainGroupId: options.lastMainGroupId ?? null,
    adapter: {
      read: (): ConversationDockView => ({
        groups: groups.map((group) => ({ groupId: group.groupId, main: group.main })),
        tabs: tabs.map((tab) => ({
          panelId: tab.panelId,
          groupId: tab.groupId,
          pageId: tab.pageId,
          params: { ...tab.params },
        })),
        lastMainGroupId: dock.lastMainGroupId,
        defaultMainGroupId: groups.find((group) => group.main)?.groupId ?? null,
      }),
      setActive: (panelId: string): void => {
        activated.push(panelId);
      },
      addPanel: (request: ConversationOpenRequest): string => {
        const anchor = request.groupId === null ? openFirstGroup() : groupOf(request.groupId);
        const group = request.direction === "right" ? splitGroup(anchor) : anchor;
        const panelId = `panel-${++panelSeq}`;

        tabs.push({
          panelId,
          groupId: group.groupId,
          pageId: CONVERSATION_PAGE_ID,
          params: {
            pageId: CONVERSATION_PAGE_ID,
            agentId: request.scope.agentId,
            conversationId: request.scope.conversationId,
          },
        });
        group.tabs.push(panelId);
        added.push(request);

        return panelId;
      },
      closePanel: (panelId: string): void => {
        closed.push(panelId);
        const index = tabs.findIndex((tab) => tab.panelId === panelId);
        const tab = tabs[index];

        if (tab === undefined) return;

        tabs.splice(index, 1);
        const group = groupOf(tab.groupId);

        group.tabs.splice(group.tabs.indexOf(panelId), 1);

        // A group with no tab left is gone, as it is in dockview.
        if (group.tabs.length === 0) groups.splice(groups.indexOf(group), 1);
      },
    },
  };

  return dock;
}

/**
 * The panel id of a tab, matched on its own params rather than through the
 * module under test.
 *
 * @param dock the fake dock
 * @param params the params the tab must carry
 * @returns the panel id
 */
function panelWith(dock: FakeDock, params: Readonly<Record<string, unknown>>): string {
  const tab = dock.tabs.find((candidate) =>
    Object.entries(params).every(([key, value]) => candidate.params[key] === value),
  );

  if (tab === undefined) throw new Error(`fixture: no tab with ${JSON.stringify(params)}`);

  return tab.panelId;
}

describe("conversation identity", () => {
  it("needs both halves of the pair", () => {
    expect(conversationScopeOf({ agentId: "a", conversationId: "c" })).toEqual({
      agentId: "a",
      conversationId: "c",
    });
    expect(conversationScopeOf({ agentId: "a" })).toBeNull();
    expect(conversationScopeOf({ conversationId: "c" })).toBeNull();
    expect(conversationScopeOf({ agentId: "", conversationId: "c" })).toBeNull();
    expect(conversationScopeOf(undefined)).toBeNull();
  });

  it("never equates two targets on one half", () => {
    expect(sameScope(ANA, { agentId: ANA.agentId, conversationId: "conv-2" })).toBe(false);
    expect(sameScope(ANA, BO)).toBe(false);
    expect(sameScope(ANA, { ...ANA })).toBe(true);
    expect(sameScope(null, null)).toBe(false);
  });

  it("does not use a title to decide what a tab shows", () => {
    const dock = createDock({
      groups: [
        {
          groupId: "main",
          main: true,
          tabs: [{ agentId: ANA.agentId, conversationId: ANA.conversationId, title: "default" }],
        },
      ],
    });

    expect(conversationViewOf(dock.adapter.read(), BO)).toBeNull();
    expect(conversationViewOf(dock.adapter.read(), ANA)?.panelId).toBe(
      panelWith(dock, { agentId: ANA.agentId, conversationId: ANA.conversationId }),
    );
  });
});

describe("resolving a plain open", () => {
  it("focuses the view that already shows the target and adds nothing", () => {
    const dock = createDock({
      groups: [
        { groupId: "rail", main: false, tabs: [{ pageId: OTHER_PAGE }] },
        {
          groupId: "main-1",
          main: true,
          tabs: [{ agentId: ANA.agentId, conversationId: ANA.conversationId }],
        },
        {
          groupId: "main-2",
          main: true,
          tabs: [{ agentId: BO.agentId, conversationId: BO.conversationId }],
        },
      ],
      // The user is working in the other main group; the open view still wins.
      lastMainGroupId: "main-2",
    });
    const open = panelWith(dock, { agentId: ANA.agentId, conversationId: ANA.conversationId });

    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "focus",
      panelId: open,
      groupId: "main-1",
    });

    expect(openConversation(dock.adapter, ANA)).toBe(open);
    expect(dock.activated).toEqual([open]);
    expect(dock.added).toEqual([]);
  });

  it("keeps two agents' conversations of the same name apart", () => {
    const dock = createDock({
      groups: [
        {
          groupId: "main-1",
          main: true,
          tabs: [{ agentId: "agent-ana", conversationId: "default", title: "default" }],
        },
        {
          groupId: "main-2",
          main: true,
          tabs: [{ agentId: "agent-bo", conversationId: "default", title: "default" }],
        },
      ],
      lastMainGroupId: "main-2",
    });
    const anasDefault: ConversationScope = { agentId: "agent-ana", conversationId: "default" };
    const bosDefault: ConversationScope = { agentId: "agent-bo", conversationId: "default" };
    const third: ConversationScope = { agentId: "agent-cy", conversationId: "default" };

    expect(resolveConversationTarget(dock.adapter.read(), anasDefault)).toMatchObject({
      kind: "focus",
      groupId: "main-1",
    });
    expect(resolveConversationTarget(dock.adapter.read(), bosDefault)).toMatchObject({
      kind: "focus",
      groupId: "main-2",
    });

    // A third agent's "default" is a target neither view shows, however equal
    // the two titles and conversation ids look.
    expect(resolveConversationTarget(dock.adapter.read(), third)).toEqual({
      kind: "open-last",
      groupId: "main-2",
    });

    const opened = openConversation(dock.adapter, third);

    expect(opened).not.toBe(panelWith(dock, { agentId: "agent-ana" }));
    expect(opened).not.toBe(panelWith(dock, { agentId: "agent-bo" }));
    expect(dock.activated).toEqual([]);
  });

  it("does not claim a window-following tab for the pair it carries", () => {
    const dock = createDock({
      groups: [
        {
          groupId: "main-1",
          main: true,
          tabs: [
            {
              agentId: ANA.agentId,
              conversationId: ANA.conversationId,
              extra: { followsWindow: true },
            },
          ],
        },
      ],
      lastMainGroupId: "main-1",
    });

    expect(conversationViewOf(dock.adapter.read(), ANA)).toBeNull();
    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-last",
      groupId: "main-1",
    });
  });

  it("opens in the main group the user last used", () => {
    const dock = createDock({
      groups: [
        { groupId: "rail", main: false, tabs: [{ pageId: OTHER_PAGE }] },
        { groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] },
        {
          groupId: "main-2",
          main: true,
          tabs: [{ agentId: BO.agentId, conversationId: BO.conversationId }],
        },
      ],
      lastMainGroupId: "main-2",
    });

    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-last",
      groupId: "main-2",
    });

    const opened = openConversation(dock.adapter, ANA);

    expect(dock.added).toEqual([{ scope: ANA, groupId: "main-2", direction: "within" }]);
    expect(dock.activated).toEqual([]);
    expect(dock.groups.find((group) => group.groupId === "main-2")?.tabs).toContain(opened);
  });

  it("falls back to the default main group when the remembered group was closed", () => {
    const dock = createDock({
      groups: [
        { groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] },
        {
          groupId: "main-2",
          main: true,
          tabs: [{ agentId: BO.agentId, conversationId: BO.conversationId }],
        },
      ],
      lastMainGroupId: "main-2",
    });

    dock.adapter.closePanel(
      panelWith(dock, { agentId: BO.agentId, conversationId: BO.conversationId }),
    );

    // Closing the group's last tab dropped the group; the memory outlived it.
    expect(dock.lastMainGroupId).toBe("main-2");
    expect(dock.groups.map((group) => group.groupId)).not.toContain("main-2");
    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-default",
      groupId: "main-1",
    });
  });

  it("falls back to the default main group when nothing was remembered", () => {
    const dock = createDock({
      groups: [
        { groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] },
        { groupId: "main-2", main: true, tabs: [{ pageId: OTHER_PAGE }] },
      ],
    });

    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-default",
      groupId: "main-1",
    });
  });

  it("does not open a conversation in a rail the memory names", () => {
    const dock = createDock({
      groups: [
        { groupId: "rail", main: false, tabs: [{ pageId: OTHER_PAGE }] },
        { groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] },
      ],
      lastMainGroupId: "rail",
    });

    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-default",
      groupId: "main-1",
    });
  });

  it("asks for the first panel when the dock has no main group", () => {
    const dock = createDock({
      groups: [{ groupId: "rail", main: false, tabs: [{ pageId: OTHER_PAGE }] }],
    });

    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-default",
      groupId: null,
    });

    const opened = openConversation(dock.adapter, ANA);

    expect(dock.added).toEqual([{ scope: ANA, groupId: null, direction: "within" }]);
    expect(dock.groups.some((group) => group.main && group.tabs.includes(opened))).toBe(true);
  });
});

describe("the explicit split", () => {
  it("opens a second view even when the target is already on screen", () => {
    const dock = createDock({
      groups: [
        {
          groupId: "main-1",
          main: true,
          tabs: [{ agentId: ANA.agentId, conversationId: ANA.conversationId }],
        },
      ],
      lastMainGroupId: "main-1",
    });
    const first = panelWith(dock, { agentId: ANA.agentId, conversationId: ANA.conversationId });

    const second = openConversationSplit(dock.adapter, ANA, "main-1");

    expect(second).not.toBe(first);
    expect(dock.added).toEqual([{ scope: ANA, groupId: "main-1", direction: "right" }]);
    // The dock puts a new tab in front; this module does not do it a second time.
    expect(dock.activated).toEqual([]);
    expect(dock.tabs.filter((tab) => tab.pageId === CONVERSATION_PAGE_ID)).toHaveLength(2);

    // A plain open after the split still focuses the first view rather than
    // adding a third one.
    expect(openConversation(dock.adapter, ANA)).toBe(first);
    expect(dock.added).toHaveLength(1);
  });
});

describe("closing a view", () => {
  it("closes the view and leaves the conversation reopenable from the list", () => {
    const dock = createDock({
      groups: [
        {
          groupId: "main-1",
          main: true,
          tabs: [{ agentId: ANA.agentId, conversationId: ANA.conversationId }],
        },
      ],
      lastMainGroupId: "main-1",
    });
    const panel = panelWith(dock, { agentId: ANA.agentId, conversationId: ANA.conversationId });
    const removeConversation = vi.fn();
    const adapter = { ...dock.adapter, deleteConversation: removeConversation };
    const plan = planConversationClose(dock.adapter.read(), panel);

    if (plan === null) throw new Error("expected a close plan for a conversation tab");

    expect(plan).toEqual({ kind: "close-view", panelId: panel, scope: ANA });

    applyConversationClose(adapter, plan);

    expect(dock.closed).toEqual([panel]);
    expect(removeConversation).not.toHaveBeenCalled();
    expect(dock.tabs).toEqual([]);

    // Nothing is left to focus, so the list opens the conversation again.
    expect(resolveConversationTarget(dock.adapter.read(), ANA)).toEqual({
      kind: "open-default",
      groupId: null,
    });

    const reopened = openConversation(dock.adapter, ANA);

    expect(reopened).not.toBe(panel);
    expect(dock.added).toEqual([{ scope: ANA, groupId: null, direction: "within" }]);
  });

  it("does not plan a close for a tab that is not a conversation", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });

    expect(
      planConversationClose(dock.adapter.read(), panelWith(dock, { pageId: OTHER_PAGE })),
    ).toBeNull();
    expect(planConversationClose(dock.adapter.read(), "no-such-panel")).toBeNull();
  });
});

/** A document with two panels, each selecting a tab, the right one in front. */
function twoPartDocument(): LayoutDoc {
  return {
    version: 1,
    root: {
      type: "split",
      orientation: "horizontal",
      sizes: [0.5, 0.5],
      children: [
        {
          type: "panel",
          id: "g1",
          tabs: [{ tabId: "t-left", pageId: CONVERSATION_PAGE_ID }],
          activeTabId: "t-left",
        },
        {
          type: "panel",
          id: "g2",
          tabs: [{ tabId: "t-right", pageId: CONVERSATION_PAGE_ID }],
          activeTabId: "t-right",
        },
      ],
    },
    activePanelId: "g2",
  };
}

describe("the layout write-back", () => {
  it("adopts a save echo without touching the focused tab", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });
    const writeBack = planSelectionWriteBack({
      doc: twoPartDocument(),
      focus: { panelId: "t-left" },
      reason: "echo",
      soleWriter: true,
    });

    expect(writeBack.activate).toEqual([]);
    expect(writeBack.hold).toEqual(["t-left"]);

    applySelectionWriteBack(dock.adapter, writeBack);

    expect(dock.activated).toEqual([]);
  });

  it("keeps a confirmed layout off the user's focus", () => {
    const writeBack = planSelectionWriteBack({
      doc: twoPartDocument(),
      focus: { panelId: "t-left" },
      reason: "confirmed",
      soleWriter: true,
    });

    expect(writeBack.activate).toEqual([]);
    expect(writeBack.hold).toEqual(["t-left"]);
  });

  it("moves nothing for a background write even with no focus reported", () => {
    const writeBack = planSelectionWriteBack({
      doc: twoPartDocument(),
      focus: { panelId: null },
      reason: "echo",
      soleWriter: true,
    });

    expect(writeBack.activate).toEqual([]);
    expect(writeBack.hold).toEqual([]);
  });

  it("sets the document's selection for a confirmed layout applied by its only writer", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });
    const writeBack = planSelectionWriteBack({
      doc: twoPartDocument(),
      focus: { panelId: null },
      reason: "confirmed",
      soleWriter: true,
    });

    expect(writeBack.activate).toEqual(["t-left", "t-right"]);
    expect(writeBack.solo).toBe(true);

    applySelectionWriteBack(dock.adapter, writeBack);

    expect(dock.activated).toEqual(["t-left", "t-right"]);
  });

  it("activates nothing for a confirmed layout that another writer owns", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });
    const writeBack = planSelectionWriteBack({
      doc: twoPartDocument(),
      focus: { panelId: null },
      reason: "confirmed",
      soleWriter: false,
    });

    expect(writeBack.activate).toEqual([]);
    expect(writeBack.solo).toBe(false);

    applySelectionWriteBack(dock.adapter, writeBack);

    expect(dock.activated).toEqual([]);
  });

  it("refuses to apply a plan the caller did not mark as the sole writer", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });

    applySelectionWriteBack(dock.adapter, {
      activate: ["t-left", "t-right"],
      hold: [],
      solo: false,
    });

    expect(dock.activated).toEqual([]);
  });
});

describe("the adapter boundary", () => {
  it("needs nothing beyond reading, activating, adding and closing", () => {
    const dock = createDock({
      groups: [{ groupId: "main-1", main: true, tabs: [{ pageId: OTHER_PAGE }] }],
    });

    expect(Object.keys(dock.adapter).sort()).toEqual([
      "addPanel",
      "closePanel",
      "read",
      "setActive",
    ]);
  });
});
