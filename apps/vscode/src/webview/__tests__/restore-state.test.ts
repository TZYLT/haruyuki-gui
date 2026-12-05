/** @vitest-environment jsdom */
/**
 * The page side of a restore identity.
 *
 * Two subjects meet here. The first is the decision: a saved or delivered
 * identity is applied only when the document and the host agree about the page,
 * the home and the binding, and every refusal leaves a plan the entry can draw
 * instead of an exception. The second is the page handle it travels on:
 * `setState`/`getState` belong to the same single acquisition as `postMessage`,
 * because a second `acquireVsCodeApi()` throws in a real panel.
 *
 * `jsdom` is the environment because the bridge is imported through the module
 * graph the panel uses, and that graph imports React.
 */

import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  PANEL_RESTORE_VERSION,
  decodePanelRestoreState,
  type PanelRestoreState,
} from "../../shared/panel-restore-state.js";
import {
  WEBVIEW_BRIDGE_VERSION,
  createWebviewBridge,
  readPersistedState,
  resetWebviewApi,
  webviewApi,
  writePersistedState,
  type VsCodeApi,
} from "../bridge.js";
import { createConversationFeedStore } from "../conversation-store.js";
import {
  RESTORE_RECOVERY_ACTIONS,
  RESTORE_REFUSED_CODE,
  createRestoreIdentityStore,
  createRestoreRecovery,
  panelRestoreStateOf,
  planHostRestore,
  planSavedRestore,
  readPanelRestoreIdentityMessage,
  readPanelRestoreRefusalMessage,
  restoreContextOf,
  type RestoreContext,
  type RestoreRecoveryAction,
} from "../restore-state.js";

afterEach(() => {
  Reflect.deleteProperty(globalThis, "acquireVsCodeApi");
  resetWebviewApi();
});

/** The engine home these cases run in. */
const HOME = "/home/somebody/.haruyuki";

/** The binding the host confirmed for the panel. */
const TARGET = { agentId: "agent-a", conversationId: "conv-a" } as const;

/** The document facts a saved identity is checked against. */
const CONTEXT: RestoreContext = {
  pageId: "conversation",
  home: HOME,
  target: TARGET,
  instanceId: "panel-minted",
};

/**
 * One saved identity, with whatever the case wants changed.
 *
 * @param overrides the members to replace
 * @returns a saved value the shared decoder accepts
 */
function saved(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: PANEL_RESTORE_VERSION,
    pageId: "conversation",
    home: HOME,
    target: { agentId: "agent-a", conversationId: "conv-a" },
    instanceId: "panel-1",
    ...overrides,
  };
}

/**
 * One decoded identity, for the host-side planner.
 *
 * @param overrides the members to replace
 * @returns the decoded state
 */
function decoded(overrides: Record<string, unknown> = {}): PanelRestoreState {
  const state = decodePanelRestoreState(saved(overrides));

  if (state === null) throw new Error("the fixture must decode");

  return state;
}

/** @param value a written value @returns its JSON form, as the host would store it */
function throughJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

describe("the shared restore identity", () => {
  it("writes only the whitelisted fields", () => {
    const value = panelRestoreStateOf({
      pageId: "conversation",
      home: HOME,
      instanceId: "panel-1",
      target: TARGET,
    });

    expect(value).not.toBeNull();
    expect(Object.keys(value ?? {}).sort()).toEqual([
      "home",
      "instanceId",
      "pageId",
      "target",
      "version",
    ]);

    if (value === null) throw new Error("the identity should have been writable");

    expect(Object.keys(value.target ?? {}).sort()).toEqual(["agentId", "conversationId"]);
    expect(decodePanelRestoreState(throughJson(value))).toEqual(value);
  });

  it("writes the settings page with no home and no binding", () => {
    const value = panelRestoreStateOf({
      pageId: "settings",
      home: null,
      instanceId: "settings-1",
      target: null,
    });

    expect(value).toEqual({
      version: PANEL_RESTORE_VERSION,
      pageId: "settings",
      home: null,
      target: null,
      instanceId: "settings-1",
    });
  });

  it("refuses to write a conversation without a confirmed binding", () => {
    expect(
      panelRestoreStateOf({
        pageId: "conversation",
        home: HOME,
        instanceId: "panel-1",
        target: null,
      }),
    ).toBeNull();
    expect(
      panelRestoreStateOf({
        pageId: "conversation",
        home: undefined,
        instanceId: "panel-1",
        target: TARGET,
      }),
    ).toBeNull();
  });
});

describe("planning a saved identity", () => {
  it("keeps the saved instance and binding when the document agrees", () => {
    expect(planSavedRestore(saved(), CONTEXT)).toEqual({
      pageId: "conversation",
      home: HOME,
      instanceId: "panel-1",
      target: TARGET,
      restored: true,
    });
  });

  it("starts fresh when nothing was saved", () => {
    expect(planSavedRestore(undefined, CONTEXT)).toMatchObject({
      restored: false,
      reason: "missing",
      pageId: "conversation",
      instanceId: "panel-minted",
      target: TARGET,
    });
  });

  it("refuses an identity another build wrote", () => {
    expect(planSavedRestore(saved({ version: PANEL_RESTORE_VERSION + 1 }), CONTEXT)).toMatchObject({
      restored: false,
      reason: "version",
    });
    expect(planSavedRestore("not an identity", CONTEXT)).toMatchObject({
      restored: false,
      reason: "shape",
    });
  });

  it("starts fresh when the document shows another page", () => {
    expect(planSavedRestore(saved(), { ...CONTEXT, pageId: "context" })).toMatchObject({
      restored: false,
      reason: "page",
      pageId: "context",
    });
  });

  it("starts fresh when the document is in another home", () => {
    // The same conversation id in a different home is a different conversation:
    // a new engine can have its own `default`, so the saved binding is not
    // restored merely because the id still reads the same.
    expect(planSavedRestore(saved(), { ...CONTEXT, home: "/home/somebody/other" })).toMatchObject({
      restored: false,
      reason: "home",
      target: TARGET,
    });
  });

  it("waits for the host when the document does not name its home", () => {
    // The document alone cannot check a saved home, so the binding is not
    // applied yet; the host's identity message is the check.
    expect(planSavedRestore(saved(), { ...CONTEXT, home: undefined })).toMatchObject({
      restored: false,
      reason: "pending",
      target: TARGET,
    });
  });

  it("starts fresh when the document names another binding", () => {
    expect(
      planSavedRestore(saved(), {
        ...CONTEXT,
        target: { agentId: "agent-b", conversationId: "conv-a" },
      }),
    ).toMatchObject({
      restored: false,
      reason: "target",
      target: { agentId: "agent-b", conversationId: "conv-a" },
    });
  });

  it("restores the settings page as a page identity only", () => {
    const settings = saved({ pageId: "settings", home: null, target: null, instanceId: "s-1" });

    expect(planSavedRestore(settings, { ...CONTEXT, pageId: "settings", home: undefined })).toEqual(
      {
        pageId: "settings",
        home: null,
        instanceId: "s-1",
        target: null,
        restored: true,
      },
    );

    // A settings state is not a conversation identity, so it cannot come back
    // into a conversation tab.
    expect(planSavedRestore(settings, CONTEXT)).toMatchObject({
      restored: false,
      reason: "page",
    });
  });

  it("restores the pages whose identity is the page alone from the saved value", () => {
    // The domain pages are drawn from the build, so their saved identity is
    // applied on mount without waiting for the host: there is no home to compare
    // and no binding to confirm.
    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const pageOnly = saved({ pageId, home: null, target: null, instanceId: "p-1" });

      expect(
        planSavedRestore(pageOnly, {
          pageId,
          home: undefined,
          target: null,
          instanceId: "panel-minted",
        }),
      ).toEqual({
        pageId,
        home: null,
        instanceId: "p-1",
        target: null,
        restored: true,
      });

      // A page-only state is not a conversation identity either: it cannot come
      // back into a conversation tab, and a conversation state cannot come back
      // into it.
      expect(planSavedRestore(pageOnly, CONTEXT)).toMatchObject({
        restored: false,
        reason: "page",
      });
      expect(planSavedRestore(saved(), { ...CONTEXT, pageId })).toMatchObject({
        restored: false,
        reason: "page",
      });
    }
  });
});

describe("planning an identity the host delivered", () => {
  it("applies the host's state when the document agrees", () => {
    expect(planHostRestore(decoded(), CONTEXT)).toEqual({
      pageId: "conversation",
      home: HOME,
      instanceId: "panel-1",
      target: TARGET,
      restored: true,
    });
  });

  it("applies the host's state when the document names no home", () => {
    // The host already compared the saved home against the engine it serves; the
    // document does not have to repeat it.
    expect(planHostRestore(decoded(), { ...CONTEXT, home: undefined })).toMatchObject({
      restored: true,
      home: HOME,
    });
  });

  it("refuses the host's state when the document names another home", () => {
    expect(planHostRestore(decoded(), { ...CONTEXT, home: "/home/somebody/other" })).toMatchObject({
      restored: false,
      reason: "home",
    });
  });

  it("applies the host's page-only identity, which names no home at all", () => {
    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const state = decoded({ pageId, home: null, target: null, instanceId: "p-1" });

      expect(
        planHostRestore(state, { pageId, home: undefined, target: null, instanceId: "minted" }),
      ).toEqual({ pageId, home: null, instanceId: "p-1", target: null, restored: true });
    }
  });
});

describe("the restore session", () => {
  /** A persisted writer that records what it was handed. */
  function recorder(): {
    persist: (state: PanelRestoreState) => boolean;
    written: PanelRestoreState[];
  } {
    const written: PanelRestoreState[] = [];

    return {
      written,
      persist: (state) => {
        written.push(state);

        return true;
      },
    };
  }

  it("does not rewrite a value it only read on mount", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: saved(),
      persist: sink.persist,
    });

    expect(store.getSnapshot().plan.restored).toBe(true);
    expect(store.getSnapshot().authoritative).toBe(false);
    expect(sink.written).toEqual([]);
  });

  it("applies, persists and then ignores a repeated host identity", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: undefined,
      persist: sink.persist,
    });

    expect(store.getSnapshot()).toEqual({
      plan: {
        pageId: "conversation",
        home: HOME,
        instanceId: "panel-minted",
        target: TARGET,
        restored: false,
        reason: "missing",
      },
      refused: false,
      reason: null,
      actions: [],
      authoritative: false,
    });

    const message = { kind: "panel.restoreIdentity", state: saved() };

    expect(store.receive(message)).toBe(true);

    const applied = store.getSnapshot();

    expect(applied.plan).toMatchObject({
      restored: true,
      pageId: "conversation",
      home: HOME,
      instanceId: "panel-1",
      target: TARGET,
    });
    expect(applied.refused).toBe(false);
    expect(applied.authoritative).toBe(true);
    expect(sink.written).toHaveLength(1);

    // The host resends after every `ready`. The same identity is the same fact:
    // the snapshot object does not change, and the value is not written twice.
    expect(store.receive(message)).toBe(true);
    expect(store.getSnapshot()).toBe(applied);
    expect(sink.written).toHaveLength(1);
  });

  it("restores a settings identity without a conversation binding", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: { ...CONTEXT, pageId: "settings", home: undefined },
      saved: undefined,
      persist: sink.persist,
    });

    expect(
      store.receive({
        kind: "panel.restoreIdentity",
        state: {
          version: PANEL_RESTORE_VERSION,
          pageId: "settings",
          home: null,
          target: null,
          instanceId: "s-1",
        },
      }),
    ).toBe(true);

    expect(store.getSnapshot().plan).toMatchObject({
      restored: true,
      pageId: "settings",
      home: null,
      target: null,
      instanceId: "s-1",
    });
    expect(sink.written).toEqual([
      {
        version: PANEL_RESTORE_VERSION,
        pageId: "settings",
        home: null,
        target: null,
        instanceId: "s-1",
      },
    ]);
  });

  it("leaves the page on its skeleton when the identity cannot be read", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: undefined,
      persist: sink.persist,
    });

    expect(store.receive({ kind: "panel.restoreIdentity", state: saved({ version: 99 }) })).toBe(
      true,
    );

    expect(store.getSnapshot().plan).toMatchObject({ restored: false, pageId: "conversation" });
    expect(store.getSnapshot()).toMatchObject({
      refused: true,
      reason: "unknown",
      actions: ["newConversation"],
    });
    expect(sink.written).toEqual([]);
  });

  it("leaves the page on its skeleton when the homes disagree", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: { ...CONTEXT, home: "/home/somebody/other" },
      saved: undefined,
      persist: sink.persist,
    });

    expect(store.receive({ kind: "panel.restoreIdentity", state: saved() })).toBe(true);

    expect(store.getSnapshot()).toMatchObject({
      plan: { restored: false, reason: "home" },
      refused: true,
      reason: "home",
      actions: ["newConversation"],
    });
    expect(sink.written).toEqual([]);
  });

  it("shows the host's refusal with exactly the actions it named", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: undefined,
      persist: sink.persist,
    });
    const refusal = {
      kind: "panel.restoreRefused",
      reason: "engine",
      actions: ["reconnect", "newConversation"],
    };

    expect(store.receive(refusal)).toBe(true);

    const refused = store.getSnapshot();

    expect(refused.plan).toMatchObject({ restored: false, pageId: "conversation" });
    expect(refused).toMatchObject({
      refused: true,
      reason: "engine",
      actions: ["reconnect", "newConversation"],
      authoritative: false,
    });
    expect(sink.written).toEqual([]);

    // The host resends on every `ready`: the same refusal is the same fact.
    expect(store.receive(refusal)).toBe(true);
    expect(store.getSnapshot()).toBe(refused);

    // A verified identity that arrives later clears the notice.
    expect(store.receive({ kind: "panel.restoreIdentity", state: saved() })).toBe(true);
    expect(store.getSnapshot().refused).toBe(false);
    expect(store.getSnapshot().reason).toBeNull();
    expect(store.getSnapshot().actions).toEqual([]);
  });

  it("sanitises a refusal reason and action list", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: undefined,
      persist: sink.persist,
    });

    expect(
      store.receive({
        kind: "panel.restoreRefused",
        reason: "bogus",
        actions: ["deleteEverything", "reconnect", "reconnect"],
      }),
    ).toBe(true);

    expect(store.getSnapshot()).toMatchObject({ reason: "unknown", actions: ["reconnect"] });

    // No usable action falls back to the one recovery every page can offer.
    expect(store.receive({ kind: "panel.restoreRefused", reason: "home", actions: [] })).toBe(true);
    expect(store.getSnapshot()).toMatchObject({
      reason: "home",
      actions: ["newConversation"],
    });
  });

  it("ignores messages from another family", () => {
    const sink = recorder();
    const store = createRestoreIdentityStore({
      context: CONTEXT,
      saved: undefined,
      persist: sink.persist,
    });
    const before = store.getSnapshot();

    expect(
      store.receive({ kind: "conversation.identity", agentId: "a", conversationId: "c" }),
    ).toBe(false);
    expect(store.getSnapshot()).toBe(before);
  });
});

describe("the restore context", () => {
  it("reads the document's page id, home, binding and instance", () => {
    expect(
      restoreContextOf(
        "conversation",
        { agentId: "agent-a", conversationId: "conv-a", home: HOME, instanceId: "panel-7" },
        "minted",
      ),
    ).toEqual({
      pageId: "conversation",
      home: HOME,
      target: TARGET,
      instanceId: "panel-7",
    });
  });

  it("leaves half a pair and an unnamed home out", () => {
    expect(restoreContextOf("conversation", { agentId: "agent-a" }, "minted")).toEqual({
      pageId: "conversation",
      home: undefined,
      target: null,
      instanceId: "minted",
    });
  });
});

describe("the identity reader", () => {
  it("reads the host's message family and nothing else", () => {
    expect(
      readPanelRestoreIdentityMessage({ kind: "panel.restoreIdentity", state: saved() }),
    ).toEqual(decoded());
    expect(readPanelRestoreIdentityMessage({ kind: "conversation.identity" })).toBeNull();
    expect(
      readPanelRestoreIdentityMessage({ kind: "panel.restoreIdentity", state: {} }),
    ).toBeNull();
    expect(readPanelRestoreIdentityMessage(undefined)).toBeNull();
  });

  it("reads the host's refusal family and nothing else", () => {
    expect(
      readPanelRestoreRefusalMessage({
        kind: "panel.restoreRefused",
        reason: "disconnected",
        actions: ["reconnect", "newConversation"],
      }),
    ).toEqual({
      kind: "panel.restoreRefused",
      reason: "disconnected",
      actions: ["reconnect", "newConversation"],
    });
    expect(readPanelRestoreRefusalMessage({ kind: "panel.restoreIdentity" })).toBeNull();
    expect(readPanelRestoreRefusalMessage(undefined)).toBeNull();
  });
});

describe("applying the identity before history", () => {
  it("holds the identity when the first request leaves", () => {
    const plan = planSavedRestore(saved(), CONTEXT);

    expect(plan.target).toEqual(TARGET);

    const posted: unknown[] = [];
    let identityAtRequest: unknown = "not read";
    let store: ReturnType<typeof createConversationFeedStore> | null = null;

    const created = createConversationFeedStore((message) => {
      // Read inside the send: a request that left before the identity was applied
      // would observe the store still nameless.
      identityAtRequest = store?.identity() ?? null;
      posted.push(message);
    });

    store = created;

    expect(posted).toEqual([]);

    created.adoptIdentity({ kind: "conversation.identity", ...TARGET });

    expect(identityAtRequest).toEqual(TARGET);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({ kind: "conversation.history.request" });
  });
});

describe("the saved value on the page handle", () => {
  /** A page handle that records every write and acquires once. */
  function installHost(savedValue: unknown): {
    readonly handle: VsCodeApi;
    readonly written: unknown[];
    acquisitions(): number;
  } {
    const written: unknown[] = [];
    let acquisitions = 0;

    const handle: VsCodeApi = {
      postMessage: vi.fn(),
      getState: () => savedValue,
      setState: (state) => {
        written.push(state);
      },
    };

    Reflect.set(globalThis, "acquireVsCodeApi", () => {
      acquisitions += 1;

      return handle;
    });
    resetWebviewApi();

    return { handle, written, acquisitions: () => acquisitions };
  }

  it("reads and writes through the same single acquisition the bridge uses", () => {
    const host = installHost(saved());

    expect(readPersistedState()).toEqual(saved());
    expect(writePersistedState({ value: 1 })).toBe(true);
    expect(host.written).toEqual([{ value: 1 }]);

    // A bridge created later posts through the same handle, and the host global
    // was still called exactly once: a second acquisition would throw in a panel.
    const bridge = createWebviewBridge();

    bridge.sendAction("openSettings");

    expect(webviewApi()).toBe(host.handle);
    expect(host.acquisitions()).toBe(1);
    expect(host.handle.postMessage).toHaveBeenCalledTimes(1);
  });

  it("refuses a value the host could not serialize", () => {
    const host = installHost(saved());

    expect(writePersistedState({ when: new Date() })).toBe(false);
    expect(writePersistedState({ nested: { list: [1, Number.NaN] } })).toBe(false);
    expect(writePersistedState(undefined)).toBe(false);
    expect(host.written).toEqual([]);

    // The value is refused before the handle is even touched: a caller that only
    // ever writes bad values must not acquire the page's one handle for nothing.
    expect(host.acquisitions()).toBe(0);

    expect(writePersistedState({ value: 1 })).toBe(true);
    expect(host.written).toEqual([{ value: 1 }]);
    expect(host.acquisitions()).toBe(1);
  });

  it("reports no state when the page offers no state API", () => {
    const host = installHost(saved());

    Reflect.set(globalThis, "acquireVsCodeApi", () => {
      const narrow: VsCodeApi = { postMessage: vi.fn() };

      return narrow;
    });
    resetWebviewApi();

    expect(readPersistedState()).toBeUndefined();
    expect(writePersistedState({ value: 1 })).toBe(false);
    expect(host.written).toEqual([]);
  });

  it("starts a new acquisition only after the test hook resets the session", () => {
    const host = installHost(saved());

    expect(readPersistedState()).toEqual(saved());
    expect(host.acquisitions()).toBe(1);

    resetWebviewApi();

    expect(readPersistedState()).toEqual(saved());
    expect(host.acquisitions()).toBe(2);
  });
});

/** The boot message a host posts before anything else. */
const BOOT = {
  kind: "boot",
  appVersion: "1.0.0",
  bridgeVersion: WEBVIEW_BRIDGE_VERSION,
  frameProtocolVersion: 1,
} as const;

describe("the bridge with a state-capable host", () => {
  it("still announces itself normally", () => {
    const written: unknown[] = [];
    const handle: VsCodeApi = {
      postMessage: vi.fn(),
      getState: () => saved(),
      setState: (state) => written.push(state),
    };
    const bridge = createWebviewBridge({ api: handle });

    bridge.receive(BOOT);

    expect(handle.postMessage).toHaveBeenCalledWith({
      kind: "ready",
      appVersion: "1.0.0",
      bridgeVersion: WEBVIEW_BRIDGE_VERSION,
    });
    expect(written).toEqual([]);
  });
});

describe("the recovery entry", () => {
  it("names the refusal with a stable code", () => {
    expect(RESTORE_REFUSED_CODE).toBe("PANEL_RESTORE_REFUSED");
  });
});

describe("the recovery actions", () => {
  it("sends one action per press, and never the same one twice", () => {
    const posted: unknown[] = [];
    const recovery = createRestoreRecovery({
      available: () => true,
      post: (message) => posted.push(message),
    });

    expect(recovery.send("reconnect")).toBe(true);
    expect(posted).toEqual([{ kind: "action", action: "reconnect" }]);

    // A second press of the same button is the same request, not a new one.
    expect(recovery.send("reconnect")).toBe(false);
    expect(posted).toHaveLength(1);

    // The other button names a different request and is allowed.
    expect(recovery.send("newConversation")).toBe(true);
    expect(posted).toEqual([
      { kind: "action", action: "reconnect" },
      { kind: "action", action: "newConversation" },
    ]);

    // The first action stays spent even after the other one was sent.
    expect(recovery.send("reconnect")).toBe(false);
  });

  it("sends only an action the notice currently offers", () => {
    let offered: RestoreRecoveryAction[] = ["newConversation"];
    const posted: unknown[] = [];
    const recovery = createRestoreRecovery({
      available: () => true,
      allows: (action) => offered.includes(action),
      post: (message) => posted.push(message),
    });

    expect(recovery.send("reconnect")).toBe(false);
    expect(posted).toEqual([]);

    offered = ["reconnect", "newConversation"];

    expect(recovery.send("reconnect")).toBe(true);
    expect(posted).toEqual([{ kind: "action", action: "reconnect" }]);
  });

  it("sends nothing while the notice is gone", () => {
    let available = true;
    const posted: unknown[] = [];
    const recovery = createRestoreRecovery({
      available: () => available,
      post: (message) => posted.push(message),
    });

    available = false;

    expect(recovery.available).toBe(false);
    expect(recovery.send("newConversation")).toBe(false);
    expect(posted).toEqual([]);

    // The next notice starts clean: the guard belonged to the one that left.
    available = true;

    expect(recovery.send("reconnect")).toBe(true);
    expect(posted).toEqual([{ kind: "action", action: "reconnect" }]);
  });

  it("names only the two actions the host already handles", () => {
    expect([...RESTORE_RECOVERY_ACTIONS]).toEqual(["reconnect", "newConversation"]);
  });
});

describe("the recovery notice in the panel", () => {
  it("offers only the actions the refusal names, and sends each once", async () => {
    // The real entry is mounted: a saved value from another build refuses the
    // restore, so the notice is the page's recovery entry. The host's explicit
    // refusal then names the two actions a connection failure offers.
    class StubResizeObserver implements ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    Reflect.set(globalThis, "ResizeObserver", StubResizeObserver);

    const posted: unknown[] = [];
    const handle: VsCodeApi = {
      postMessage: (message) => posted.push(message),
      getState: () => ({ version: PANEL_RESTORE_VERSION + 1 }),
      setState: () => undefined,
    };

    Reflect.set(globalThis, "acquireVsCodeApi", () => handle);
    resetWebviewApi();

    const root = document.createElement("div");

    root.id = "root";
    document.body.append(root);

    try {
      await import("../main.js");

      // The saved value could only offer the fresh conversation.
      await screen.findByTestId("restore-new-conversation");
      expect(screen.queryByTestId("restore-reconnect")).toBeNull();

      // The host's refusal says a connection failure may also reconnect.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              kind: "panel.restoreRefused",
              reason: "engine",
              actions: ["reconnect", "newConversation"],
            },
          }),
        );
      });

      const reconnect = await screen.findByTestId("restore-reconnect");

      fireEvent.click(reconnect);
      fireEvent.click(reconnect);
      fireEvent.click(screen.getByTestId("restore-new-conversation"));
      fireEvent.click(reconnect);

      // The host resends on every `ready`; a resend must not reset the guard.
      await act(async () => {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: {
              kind: "panel.restoreRefused",
              reason: "engine",
              actions: ["reconnect", "newConversation"],
            },
          }),
        );
      });

      fireEvent.click(screen.getByTestId("restore-reconnect"));

      const actions = posted.filter(
        (message): message is { readonly kind: string; readonly action: string } =>
          typeof message === "object" &&
          message !== null &&
          (message as { readonly kind?: unknown }).kind === "action",
      );

      expect(actions).toEqual([
        { kind: "action", action: "reconnect" },
        { kind: "action", action: "newConversation" },
      ]);
    } finally {
      document.body.innerHTML = "";
      Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
  });
});
