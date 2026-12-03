/**
 * The workspace feature as the extension assembles it.
 *
 * What this file is for
 *   Every module this feature joins -- the agent scope, the conversation
 *   navigation, the live session source, the status facts, the sidebar provider
 *   and the panel restore serializer -- has a suite of its own. Those suites pin
 *   each owner's rules. They cannot see whether the assembly hands one owner the
 *   reading another owner published, whether a switch in one owner reaches the
 *   surfaces the other owners draw, or whether a restore lands in the scope the
 *   sidebar reports. That seam is what this file covers: `createWorkspaceFeature`
 *   is called for real, and only the process boundaries are doubled.
 *
 * The boundaries
 *   The editor double and the engine pipe live in `./support/workspace-feature-fixture.ts`;
 *   this file installs the editor double as the `vscode` module and then writes
 *   down scenarios against the assembled feature. Each case performs a write --
 *   select another agent, accept a pushed frame, restore a saved panel -- and
 *   asserts what became visible at the other end of the assembly, never how one
 *   owner implements its half.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PANEL_VIEW_TYPE } from "../host/panel.js";
import { VIEW_WORKSPACE } from "../shared/channels.js";
import {
  AGENT_B_CONVERSATION,
  HOME,
  OTHER_HOME,
  FOCUSED_CONVERSATION,
  OTHER_CONVERSATION,
  cleanupEditorRoot,
  createRig,
  disposeActiveRig,
  editor,
  identities,
  makePanel,
  makeUri,
  openSidebar,
  prepareEditorRoot,
  readyWorkspace,
  resetEditor,
  savedState,
  sidebarState,
  waitFor,
  type UriLike,
} from "./support/workspace-feature-fixture.js";
import {
  AGENT_A_ID,
  AGENT_B_ID,
  agentListReply,
  conversationListReply,
} from "../host/__tests__/support/workspace-fixtures.js";
import { WORKSPACE_SIDEBAR_READY } from "../shared/workspace-sidebar.js";

/**
 * The editor module the modules under test import.
 *
 * The factory only builds the object; every method reads the recording double
 * from the support module when it is called, so registering it here cannot race
 * the fixture's own initialization.
 */
vi.mock("vscode", () => {
  class Disposable {
    constructor(readonly dispose: () => void) {}

    static from(...items: { dispose(): void }[]): Disposable {
      return new Disposable(() => {
        for (const item of items) item.dispose();
      });
    }
  }

  return {
    Disposable,
    Uri: {
      joinPath(base: UriLike, ...segments: string[]): UriLike {
        return makeUri(`${base.fsPath}/${segments.join("/")}`);
      },
    },
    env: {
      get language(): string {
        return editor.language;
      },
    },
    commands: {
      executeCommand: (): Promise<undefined> => Promise.resolve(undefined),
      registerCommand: (): Disposable => new Disposable(() => undefined),
    },
    window: {
      showInformationMessage: (message: string): Promise<undefined> => {
        editor.messages.push(message);

        return Promise.resolve(undefined);
      },
      showQuickPick: (items: readonly unknown[]): Promise<unknown> => {
        editor.quickPicks.push(items);

        return Promise.resolve(editor.quickPick?.(items));
      },
      registerWebviewPanelSerializer: (viewType: string, serializer: unknown): Disposable => {
        editor.serializer = {
          viewType,
          serializer: serializer as {
            deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void>;
          },
        };

        return new Disposable(() => editor.disposals.push("serializer"));
      },
      registerWebviewViewProvider: (
        viewId: string,
        provider: { resolveWebviewView(view: never): void },
      ): Disposable => {
        editor.viewProvider = {
          viewId,
          resolveWebviewView: (view) => provider.resolveWebviewView(view as never),
        };

        return new Disposable(() => editor.disposals.push("view"));
      },
      tabGroups: {
        activeTabGroup: { viewColumn: 1 },
        onDidChangeTabs: (listener: () => void): Disposable => {
          editor.tabListeners.add(listener);

          return new Disposable(() => editor.tabListeners.delete(listener));
        },
        onDidChangeTabGroups: (listener: () => void): Disposable => {
          editor.tabListeners.add(listener);

          return new Disposable(() => editor.tabListeners.delete(listener));
        },
      },
    },
  };
});

beforeAll(prepareEditorRoot);
afterAll(cleanupEditorRoot);
beforeEach(resetEditor);
afterEach(disposeActiveRig);

describe("the assembled workspace", () => {
  it("registers the restore serializer and the sidebar view without starting the child", () => {
    const rig = createRig();
    const { feature } = rig;

    expect(editor.serializer?.viewType).toBe(PANEL_VIEW_TYPE);
    expect(editor.viewProvider?.viewId).toBe(VIEW_WORKSPACE);
    expect(rig.connectCalls).toHaveLength(0);
    expect(rig.engineCalls).toHaveLength(0);
    expect(rig.requests).toHaveLength(0);
    expect(feature.live.rows()).toEqual([]);
    expect(feature.scopes.current()).toMatchObject({
      phase: "loading",
      agentId: null,
      conversationId: null,
    });

    feature.dispose();

    expect(editor.disposals).toEqual(expect.arrayContaining(["serializer", "view"]));
  });

  it("starts the child when the workspace view is first opened", async () => {
    const rig = createRig();
    rig.changeConnection({ phase: "inactive" });

    const view = openSidebar();
    view.fire({ kind: WORKSPACE_SIDEBAR_READY });

    expect(rig.connectCalls).toEqual([undefined]);
    expect(sidebarState(view)?.phase).toBe("loading");

    rig.changeConnection({ phase: "connected" });
    await waitFor(() => sidebarState(view)?.agent?.name === "Agent A", "the selected agent");
    await waitFor(() => rig.feature.scopes.navigation.state().status === "ready", "the first page");
  });

  it("explains a disconnected permission tier with the connection copy", async () => {
    const rig = createRig();
    const view = await readyWorkspace(rig);

    rig.changeConnection({ phase: "failed", detail: "the pipe closed" });

    await waitFor(() => sidebarState(view)?.phase === "error", "the failed layout");

    const state = sidebarState(view);

    // The assembly, not a hand-written fixture, is what carries the reason: the
    // band's permission cell must use the connection cause for its explanation.
    expect(state?.band.permissionMode).toBeNull();
    expect(state?.band.permissionWritable).toBe(false);
    expect(state?.band.permissionReason).toBe(
      "The engine is not connected, so permissions cannot be shown or changed here.",
    );
  });

  it("loads the first page and opens the row the picker chose", async () => {
    const rig = createRig();
    const { feature } = rig;

    await feature.scopes.selection.refresh();
    await waitFor(
      () => feature.scopes.navigation.state().status === "ready",
      "the first page of conversations",
    );

    const first = feature.scopes.navigation.state().rows[0];

    if (first === undefined) throw new Error("the fixture world listed no conversation");

    editor.quickPick = (items) => (items as { row: unknown }[])[0];

    const result = await feature.normalOpen();

    expect(result.kind).toBe("opened");
    if (result.kind !== "opened") throw new Error("the open path answered unavailable");

    expect(result.target.home).toBe(HOME);
    expect(result.target.agentId).toBe(AGENT_A_ID);
    expect(result.target.conversationId).toBe(first.conversationId);
    expect(rig.connectCalls).toHaveLength(1);
    expect(editor.quickPicks).toHaveLength(1);
  });
});

describe("a write that moves the selected agent", () => {
  it("drops an agent listing that answers after the reader switched", async () => {
    const rig = createRig();
    const { feature } = rig;
    const { scopes } = feature;

    // A settled read first, so the switch below starts from a real scope and stamp.
    await scopes.selection.refresh();
    await waitFor(() => scopes.selection.snapshot().state.status === "ready", "Agent A");
    await waitFor(() => scopes.navigation.state().status === "ready", "Agent A's page");

    const stamp = scopes.selection.stamp();

    if (stamp === null) throw new Error("the settled scope was not stamped");

    // A refresh for Agent A is held back; the reader switches to Agent B before it lands.
    const staleRead = rig.deferNext("agent.list");
    const refreshing = scopes.selection.refresh();

    await waitFor(
      () => scopes.selection.snapshot().state.status === "resolving",
      "the held refresh",
    );

    const switchRead = rig.deferNext("agent.list");
    const switching = scopes.selection.choose(AGENT_B_ID);

    await waitFor(
      () =>
        scopes.selection.snapshot().state.status === "resolving" &&
        rig.engineCalls.filter((call) => call.capability === "agent.list").length >= 2,
      "the switch read",
    );

    // The click moved the scope before either answer landed.
    expect(scopes.current().agentId).toBe(AGENT_B_ID);

    // The listing the previous scope asked for arrives first and names only Agent A.
    staleRead.resolve(agentListReply([{ id: AGENT_A_ID, name: "Agent A" }]));
    await refreshing;

    await vi.waitFor(() => {
      if (scopes.selection.snapshot().state.status !== "resolving") {
        throw new Error("the stale answer was applied");
      }
    });

    expect(scopes.selection.isCurrent(stamp)).toBe(false);
    expect(scopes.current().agentId).toBe(AGENT_B_ID);

    // The read-back for the picked agent lists both rows.
    switchRead.resolve(
      agentListReply([
        { id: AGENT_A_ID, name: "Agent A" },
        { id: AGENT_B_ID, name: "Agent B" },
      ]),
    );
    await switching;
    await waitFor(() => scopes.selection.snapshot().state.status === "ready", "Agent B");
    await waitFor(() => scopes.navigation.state().status === "ready", "Agent B's page");

    const reading = scopes.current();
    const navigation = scopes.navigation.state();

    expect(reading.agentId).toBe(AGENT_B_ID);
    expect(reading.agent?.id).toBe(AGENT_B_ID);
    expect(navigation.scope).toEqual({ home: HOME, agentId: AGENT_B_ID });
    expect(navigation.rows.every((row) => row.agentId === AGENT_B_ID)).toBe(true);
    expect(navigation.rows.map((row) => row.conversationId)).toContain(AGENT_B_CONVERSATION);
  });

  it("keeps the previous agent's conversation page out of the new scope", async () => {
    const rig = createRig();
    const { feature } = rig;
    const { scopes } = feature;

    const firstListing = rig.deferNext("agent.list");
    const firstRead = scopes.selection.refresh();

    await waitFor(() => scopes.selection.snapshot().state.status === "resolving", "the first read");

    const pageOfA = rig.deferNext("conversation.list");
    firstListing.resolve(agentListReply([{ id: AGENT_A_ID, name: "Agent A" }]));
    await firstRead;
    await waitFor(
      () => scopes.navigation.state().scope?.agentId === AGENT_A_ID,
      "Agent A's page read",
    );

    const pageOfB = rig.deferNext("conversation.list");
    const switching = scopes.selection.choose(AGENT_B_ID);

    await waitFor(
      () => scopes.navigation.state().scope?.agentId === AGENT_B_ID,
      "Agent B's page read",
    );

    // Agent A's page arrives late; it must not be merged into Agent B's list.
    pageOfA.resolve(
      conversationListReply([
        { id: OTHER_CONVERSATION, agent_id: AGENT_A_ID, title: "Agent A only" },
      ]),
    );
    await vi.waitFor(() => {
      if (scopes.navigation.state().rows.some((row) => row.agentId === AGENT_A_ID)) {
        throw new Error("the previous agent's row was applied");
      }
    });

    pageOfB.resolve(
      conversationListReply([
        { id: AGENT_B_CONVERSATION, agent_id: AGENT_B_ID, title: "Agent B only" },
      ]),
    );
    await switching;
    await waitFor(() => scopes.navigation.state().status === "ready", "Agent B's page");

    expect(scopes.navigation.state().scope).toEqual({ home: HOME, agentId: AGENT_B_ID });
    expect(scopes.navigation.state().rows.map((row) => row.conversationId)).toEqual([
      AGENT_B_CONVERSATION,
    ]);
    expect(scopes.current().agentId).toBe(AGENT_B_ID);
    expect(scopes.current().conversationId).toBeNull();
  });
});

describe("session frames become the visible workspace state", () => {
  it("carries one selector's frames into the sidebar figures and the tree's live rows", async () => {
    const rig = createRig();
    const { feature } = rig;
    const view = await readyWorkspace(rig);

    rig.focusPanel({ home: HOME, agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION });
    view.fire({ kind: WORKSPACE_SIDEBAR_READY });

    await waitFor(
      () =>
        rig.requests.some(
          (request) => request.type === "session.subscribe" && request.selector === "view.context",
        ),
      "the conversation-scoped subscriptions",
    );

    const before = sidebarState(view);

    expect(before?.phase).toBe("ready");
    expect(before?.band.permissionMode).toBeNull();
    expect(before?.band.context).toBeNull();
    expect(before?.band.pendingApprovals).toBeNull();
    expect(before?.band.concurrency).toBeNull();
    expect(feature.live.rows()).toEqual([]);

    let liveNotifications = 0;

    feature.live.subscribe(() => {
      liveNotifications += 1;
    });

    rig.deliverView("entity.device", {
      agentId: AGENT_A_ID,
      view: { permissionMode: "acceptEdits" },
    });
    await waitFor(
      () => sidebarState(view)?.band.permissionMode === "acceptEdits",
      "the reported permission mode",
    );

    // One group reported: the figures nobody reported stay unknown, not zero.
    expect(sidebarState(view)?.band.pendingApprovals).toBeNull();
    expect(sidebarState(view)?.band.context).toBeNull();
    expect(sidebarState(view)?.band.concurrency).toBeNull();
    expect(feature.live.rows()).toEqual([]);

    rig.deliverView("view.pendingApprovals", [
      {
        requestId: "approval-1",
        agentId: AGENT_A_ID,
        conversationId: FOCUSED_CONVERSATION,
        state: "pending",
      },
      {
        requestId: "approval-2",
        agentId: AGENT_A_ID,
        conversationId: FOCUSED_CONVERSATION,
        state: "approved",
      },
    ]);
    rig.deliverView("view.context", { source: "conversation", usedTokens: 42 });

    await waitFor(
      () =>
        sidebarState(view)?.band.pendingApprovals === 1 &&
        sidebarState(view)?.band.context !== null,
      "the approval count and context reading",
    );
    expect(sidebarState(view)?.band.context).toEqual({
      source: "conversation",
      usedTokens: 42,
    });

    rig.deliverView("view.nav", {
      rows: [
        { conversationId: FOCUSED_CONVERSATION, streaming: true, badge: 3 },
        { conversationId: OTHER_CONVERSATION, streaming: false },
      ],
    });

    await waitFor(() => feature.live.rows().length === 2, "the live rows");
    expect(feature.live.rows()).toEqual([
      { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION, streaming: true },
      { agentId: AGENT_A_ID, conversationId: OTHER_CONVERSATION, streaming: false },
    ]);
    expect(liveNotifications).toBeGreaterThan(0);

    // The streaming move is the trigger for the two on-demand counts.
    await waitFor(() => rig.selectCount("entity.turns") >= 2, "the running turn re-read");
    rig.deliverResult("entity.turns", [{ open: true }, { open: false }, { open: true }]);
    rig.deliverResult("entity.subagents", [{ status: "running" }, { status: "done" }]);

    await waitFor(
      () => sidebarState(view)?.band.concurrency === 3,
      "the running-work figure the sidebar draws",
    );
  });

  it("keeps the figures unknown after the engine goes away and drops the old generation", async () => {
    const rig = createRig();
    const { feature } = rig;
    const view = await readyWorkspace(rig);

    rig.focusPanel({ home: HOME, agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION });
    view.fire({ kind: WORKSPACE_SIDEBAR_READY });

    await waitFor(() => rig.instanceFor("view.nav") !== undefined, "a navigation subscription");
    const oldNav = rig.instanceFor("view.nav");

    rig.deliverView("view.nav", {
      rows: [{ conversationId: FOCUSED_CONVERSATION, streaming: false }],
    });
    await waitFor(() => feature.live.rows().length === 1, "a live row");

    rig.changeConnection({ phase: "disconnected" });

    await waitFor(() => sidebarState(view)?.phase === "error", "the disconnected sidebar");
    expect(sidebarState(view)?.band.permissionMode).toBeNull();
    expect(sidebarState(view)?.band.context).toBeNull();
    expect(sidebarState(view)?.band.pendingApprovals).toBeNull();
    expect(sidebarState(view)?.band.concurrency).toBeNull();
    expect(feature.live.rows()).toEqual([]);

    // A new child is a new generation: only the frames named for it may land.
    rig.changeConnection({ phase: "connected", generation: 2 });
    await feature.scopes.selection.refresh();
    await waitFor(
      () => feature.scopes.selection.snapshot().state.status === "ready",
      "the new agent scope",
    );
    view.fire({ kind: WORKSPACE_SIDEBAR_READY });

    await waitFor(
      () => rig.instanceFor("view.nav") !== undefined && rig.instanceFor("view.nav") !== oldNav,
      "the new generation's subscription",
    );

    if (oldNav === undefined)
      throw new Error("the first generation had no navigation subscription");

    rig.deliverView(
      "view.nav",
      { rows: [{ conversationId: FOCUSED_CONVERSATION, streaming: true }] },
      { instanceId: oldNav, epoch: 1, revision: 5 },
    );
    await vi.waitFor(() => {
      if (feature.live.rows().length !== 0) throw new Error("an old generation's frame landed");
    });

    rig.deliverView("view.nav", {
      rows: [{ conversationId: FOCUSED_CONVERSATION, streaming: true }],
    });
    await waitFor(() => feature.live.rows().length === 1, "the new generation's live row");
    expect(feature.live.rows()).toEqual([
      { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION, streaming: true },
    ]);
  });
});

describe("a restored panel through the assembled serializer", () => {
  it("refuses a state it cannot read and leaves the tab alone", async () => {
    const rig = createRig({ realPanelHost: true });
    const panel = makePanel();

    await rig.restore(panel, {
      version: 2,
      pageId: "conversation",
      home: HOME,
      target: { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION },
      instanceId: "view-restored",
    });

    // The saved page is still drawable, so the tab is taken over without a
    // binding and the document is told the restore could not be honoured.
    expect(panel.posts.filter((post) => post["kind"] === "panel.restoreRefused")).toHaveLength(1);
    expect(identities(panel)).toHaveLength(0);
    expect(panel.disposeCalls).toBe(0);
    expect(rig.connectCalls).toHaveLength(0);
    expect(rig.logs.map((line) => line.code)).toContain("PANEL_RESTORE_REFUSED");
  });

  it("takes a confirmed conversation over and tells the document once, then again per ready", async () => {
    const rig = createRig({ realPanelHost: true });
    const { feature } = rig;
    const view = openSidebar();

    view.fire({ kind: WORKSPACE_SIDEBAR_READY });
    await feature.scopes.selection.refresh();
    await waitFor(
      () => feature.scopes.navigation.state().status === "ready",
      "the selected agent's page",
    );
    await waitFor(
      () => rig.requests.some((request) => request.type === "session.subscribe"),
      "the agent-scoped subscriptions",
    );

    const beforeInstances = new Set(
      rig.requests
        .filter((request) => request.type === "session.subscribe")
        .map((request) => request.instanceId),
    );

    expect(beforeInstances.size).toBeGreaterThan(0);

    const panel = makePanel();
    const saved = savedState({ ignored: "not part of the contract" });

    await rig.restore(panel, saved);

    const told = identities(panel);

    expect(told).toHaveLength(1);
    // The identity carries the fields the shared contract names and nothing the
    // saved state happened to add beside them.
    expect(told[0]?.state).toEqual({
      version: 1,
      pageId: "conversation",
      home: HOME,
      target: { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION },
      instanceId: "view-restored",
    });
    expect(Object.keys(told[0]?.state ?? {}).sort()).toEqual([
      "home",
      "instanceId",
      "pageId",
      "target",
      "version",
    ]);
    expect(rig.connectCalls).toHaveLength(1);
    expect(rig.conversationReads).toEqual([FOCUSED_CONVERSATION]);
    expect(panel.disposeCalls).toBe(0);
    expect(panel.webview.html).not.toBe("");

    // The assembly's own scope now reports the restored pair.
    expect(feature.scopes.focused()).toEqual({
      home: HOME,
      agentId: AGENT_A_ID,
      conversationId: FOCUSED_CONVERSATION,
    });
    expect(feature.scopes.current().conversationId).toBe(FOCUSED_CONVERSATION);

    // A document that reloads is told again, exactly once per ready.
    panel.fireMessage({ kind: "ready" });
    panel.fireMessage({ kind: "ready" });
    expect(identities(panel)).toHaveLength(3);
    expect(panel.posts.filter((post) => post["kind"] === "boot")).toHaveLength(1);

    // The next state build re-points the session subscriptions at that conversation,
    // releasing the set made for the agent alone.
    view.fire({ kind: WORKSPACE_SIDEBAR_READY });

    const released = new Set(
      rig.requests
        .filter((request) => request.type === "session.unsubscribe")
        .map((request) => request.instanceId),
    );

    for (const instanceId of beforeInstances) expect(released.has(instanceId)).toBe(true);
    expect(
      rig.requests.filter((request) => request.type === "session.subscribe").length,
    ).toBeGreaterThan(beforeInstances.size);

    rig.deliverView("view.nav", {
      rows: [{ conversationId: FOCUSED_CONVERSATION, streaming: true }],
    });
    await waitFor(() => feature.live.rows().length === 1, "the restored conversation's live row");
    expect(feature.live.rows()).toEqual([
      { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION, streaming: true },
    ]);
  });

  it("refuses a state saved under another home through the recovery message", async () => {
    const rig = createRig({ realPanelHost: true, loadedHome: OTHER_HOME });
    const panel = makePanel();

    await rig.restore(panel, savedState());

    // The document is told the restore failed through the refusal family, not
    // through an identity: the notice must never claim the target was confirmed.
    expect(panel.posts.filter((post) => post["kind"] === "panel.restoreRefused")).toHaveLength(1);
    expect(identities(panel)).toHaveLength(0);
    expect(panel.posts.filter((post) => post["kind"] === "boot")).toHaveLength(0);
    expect(panel.disposeCalls).toBe(0);
    expect(
      rig.logs.filter(
        (line) => line.code === "PANEL_RESTORE_REFUSED" && line.fields?.["reason"] === "home",
      ),
    ).toHaveLength(1);
    expect(rig.connectCalls).toHaveLength(0);
    expect(rig.conversationReads).toHaveLength(0);
  });
});
