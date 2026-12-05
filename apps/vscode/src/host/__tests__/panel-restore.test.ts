/**
 * Restoring a panel the editor kept across a window reload.
 *
 * The editor is doubled, not launched: a restore receives a panel this file
 * built, which is the whole point of the path -- adoption must never call
 * `createWebviewPanel`. The serializer is then driven through its real entry
 * point, so the claims here are about the sequence: decode through the shared
 * reader, adopt the skeleton before anything that needs an answer from the shell,
 * compare the home only after it has loaded, bind only to a confirmed target,
 * and cancel the wait when the tab goes away.
 *
 * The state contract these cases write is the one the page-side persistence
 * produces; it is JSON and nothing else, so every field goes in and comes out
 * through `unknown` the way the editor does it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import { commands, editor, HOME, makePanel, type FakePanel } from "./support/panel-panels.js";

vi.mock("vscode", async () => {
  const double = await import("./support/panel-panels.js");

  return double.createVscodeDouble();
});

import {
  decodePanelRestoreState,
  type PanelRestoreState,
} from "../../shared/panel-restore-state.js";
import { COMMAND_NEW_CONVERSATION, COMMAND_RECONNECT } from "../../shared/channels.js";
import type { PanelHost } from "../panel.js";
import { createHost } from "./support/panel-host.js";
import {
  createPanelRestore,
  sameHome,
  type EngineConnection,
  type RestoreTargetCheck,
} from "../panel-restore.js";

/** One panel the editor restored, as the serializer receives it. */
function restoredPanel(): FakePanel {
  return makePanel();
}

/** The state a document would have kept for one open conversation. */
function state(overrides: Partial<Record<string, unknown>> = {}): Record<string, unknown> {
  return {
    version: 1,
    pageId: "conversation",
    home: HOME,
    target: { agentId: "agent-a", conversationId: "conv-a" },
    instanceId: "view-1",
    ...overrides,
  };
}

/** The state a settings panel would have kept: no home and no binding. */
function settingsState(): Record<string, unknown> {
  return { version: 1, pageId: "settings", home: null, target: null, instanceId: "settings-1" };
}

/** The adoption target one decoded state hands the host. */
function adoptionTarget(decoded: PanelRestoreState) {
  return {
    pageId: decoded.pageId,
    params:
      decoded.target === null
        ? {}
        : { agentId: decoded.target.agentId, conversationId: decoded.target.conversationId },
    home: decoded.home,
    instanceId: decoded.instanceId,
  };
}

/** The decoded identity a host-confirmed adoption would carry. */
function boundState(overrides: Partial<Record<string, unknown>> = {}) {
  const decoded = decodePanelRestoreState(state(overrides));

  if (decoded === null) throw new Error("the state under test did not decode");

  return decoded;
}

/** Every refusal message one panel's document was handed. */
function refusals(panel: FakePanel): readonly Record<string, unknown>[] {
  return panel.posts.filter((message) => message["kind"] === "panel.restoreRefused");
}

/** Every identity message one panel's document was handed. */
function identities(panel: FakePanel): readonly Record<string, unknown>[] {
  return panel.posts.filter((message) => message["kind"] === "panel.restoreIdentity");
}

/** Adopt one restored panel through the host's creation-free path. */
function adopt(
  host: ReturnType<typeof createHost>["host"],
  overrides: Partial<Record<string, unknown>> = {},
): {
  readonly panel: FakePanel;
  readonly value: NonNullable<ReturnType<NonNullable<PanelHost["adopt"]>>>;
} {
  const decoded = decodePanelRestoreState(state(overrides));

  if (decoded === null) throw new Error("the state under test did not decode");

  const panel = restoredPanel();
  const adoption = host.adopt?.(panel as never, adoptionTarget(decoded) as never);

  if (adoption === undefined || adoption === null) throw new Error("the panel was not adopted");

  return { panel, value: adoption };
}

/** A restore wired with answers a case controls. */
function restoreFor(
  host: ReturnType<typeof createHost>["host"],
  answers: {
    readonly currentHome?: () => Promise<string>;
    readonly engine?: (signal: AbortSignal, retry?: boolean) => Promise<EngineConnection>;
    readonly verify?: (
      target: PanelRestoreState,
      signal: AbortSignal,
    ) => Promise<RestoreTargetCheck>;
    readonly onConnection?: (listener: () => void) => () => void;
  } = {},
  lines: string[] = [],
) {
  return createPanelRestore({
    host,
    currentHome: answers.currentHome ?? (async () => HOME),
    log: (code) => lines.push(code),
    ...(answers.engine === undefined ? {} : { waitForEngine: answers.engine }),
    ...(answers.onConnection === undefined ? {} : { onConnectionChanged: answers.onConnection }),
    ...(answers.verify === undefined ? {} : { verifyTarget: answers.verify }),
  });
}

describe("the restore state this build reads", () => {
  it("decodes the shared contract", () => {
    expect(decodePanelRestoreState(state())).toEqual({
      version: 1,
      pageId: "conversation",
      home: HOME,
      target: { agentId: "agent-a", conversationId: "conv-a" },
      instanceId: "view-1",
    });
  });

  it("refuses a state without a confirmed agent", () => {
    // Falling back to the window's agent is how a restore silently switches
    // conversations; the shared reader refuses the target instead.
    expect(decodePanelRestoreState(state({ target: undefined }))).toBeNull();
    expect(
      decodePanelRestoreState(state({ target: { agentId: "", conversationId: "conv-a" } })),
    ).toBeNull();
    expect(decodePanelRestoreState(state({ target: { agentId: "agent-a" } }))).toBeNull();
  });

  it("reads the settings page as a panel with no home and no binding", () => {
    expect(decodePanelRestoreState(settingsState())).toEqual({
      version: 1,
      pageId: "settings",
      home: null,
      target: null,
      instanceId: "settings-1",
    });
  });

  it("reads every page-only page as a panel with no home and no binding", () => {
    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      expect(
        decodePanelRestoreState({
          version: 1,
          pageId,
          home: null,
          target: null,
          instanceId: "view-1",
        }),
      ).toEqual({ version: 1, pageId, home: null, target: null, instanceId: "view-1" });
    }
  });

  it("refuses a version this build does not read", () => {
    expect(decodePanelRestoreState(state({ version: 2 }))).toBeNull();
    expect(decodePanelRestoreState(state({ version: undefined }))).toBeNull();
  });

  it("refuses a home-scoped page without an absolute home", () => {
    expect(decodePanelRestoreState(state({ home: "relative/home" }))).toBeNull();
    expect(decodePanelRestoreState(state({ home: null }))).toBeNull();
  });

  it("refuses a page that saved no identity", () => {
    expect(decodePanelRestoreState(state({ pageId: "patterns" }))).toBeNull();
    expect(decodePanelRestoreState(state({ instanceId: "" }))).toBeNull();
  });

  it("compares homes through the host's own canonical rule", () => {
    expect(sameHome(`${HOME}/`, HOME)).toBe(true);
    expect(sameHome(HOME, `${HOME}/other-home`)).toBe(false);
  });
});

describe("the serializer", () => {
  beforeEach(() => {
    editor.reset();
    commands.reset();
  });

  it("adopts the skeleton before the home has loaded and the engine is awaited", async () => {
    const { host } = createHost();
    let releaseHome: (home: string) => void = () => undefined;
    const home = new Promise<string>((resolve) => {
      releaseHome = resolve;
    });
    let releaseEngine: (answer: EngineConnection) => void = () => undefined;
    const engine = new Promise<EngineConnection>((resolve) => {
      releaseEngine = resolve;
    });
    let adopted = 0;
    const restore = createPanelRestore({
      host: {
        adopt: (panel, target) => {
          adopted += 1;

          return host.adopt?.(panel, target) ?? null;
        },
      },
      currentHome: () => home,
      waitForEngine: () => engine,
    });
    const panel = restoredPanel();

    const pending = restore.serializer.deserializeWebviewPanel(
      panel as never,
      state(),
    ) as Promise<void>;

    // The tab exists and its document is filled while the persisted home is
    // still being read and the engine is still starting. The restore's own
    // message listener is already there, so a recovery action sent before the
    // engine answers is not lost.
    expect(adopted).toBe(1);
    expect(panel.webview.html).toContain('data-page-id="conversation"');
    expect(panel.messageListeners).toBe(1);
    expect(panel.viewStateListeners).toBe(2);
    expect(panel.posts).toHaveLength(0);

    releaseHome(HOME);
    releaseEngine({ kind: "connected" });
    await pending;

    // Bound and announced only once both answers were in. This host has no link
    // factory, so the panel announces into a document with nothing on the other
    // end -- which is what a build without a core does.
    expect(panel.messageListeners).toBe(0);
    // No identity: this build has no verifier, so there is nothing it can
    // confirm to the document.
    expect(panel.posts.map((message) => message["kind"])).toEqual(["boot", "page.visibility"]);
  });

  it("does not create a panel of its own", async () => {
    const { host } = createHost();
    const restore = restoreFor(host);
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    expect(editor.created).toHaveLength(0);
    expect(panel.disposed).toBe(false);
  });

  it("adopts a settings panel with no home and no binding, as it is", async () => {
    const { host } = createHost();
    let adoptedHome: string | null | undefined;
    let adoptedParams: Readonly<Record<string, unknown>> | undefined;
    const restore = createPanelRestore({
      host: {
        adopt: (panel, target) => {
          adoptedHome = target.home;
          adoptedParams = target.params;

          return host.adopt?.(panel, target) ?? null;
        },
      },
      currentHome: async () => `${HOME}/other-home`,
    });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, settingsState());

    // The settings page is not home-scoped and keeps its own binding untouched:
    // no home comparison, no target, and the panel is adopted rather than
    // dismissed.
    expect(adoptedHome).toBeNull();
    expect(adoptedParams).toEqual({});
    expect(panel.webview.html).toContain('data-page-id="settings"');
    expect(panel.disposed).toBe(false);
  });

  it("restores a page that carries only its own identity, without asking the engine", async () => {
    let homeReads = 0;
    let engineWaits = 0;
    let targetChecks = 0;

    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const { host } = createHost(true);
      const restore = restoreFor(host, {
        currentHome: async () => {
          homeReads += 1;

          return HOME;
        },
        engine: async () => {
          engineWaits += 1;

          return { kind: "connected" };
        },
        verify: async () => {
          targetChecks += 1;

          return { kind: "ok" };
        },
      });
      const panel = restoredPanel();
      const saved = {
        version: 1,
        pageId,
        home: null,
        target: null,
        instanceId: `${pageId}-1`,
      };

      await restore.serializer.deserializeWebviewPanel(panel as never, saved);

      // The page draws from the build, not from an engine: the persisted home is
      // never read, no engine is awaited and no target is confirmed. The document
      // is filled with the page, and told the same identity, so the next reload
      // saves it again.
      expect(panel.webview.html).toContain(`data-page-id="${pageId}"`);
      expect(panel.disposed).toBe(false);
      expect(refusals(panel)).toHaveLength(0);
      expect(identities(panel)).toEqual([{ kind: "panel.restoreIdentity", state: saved }]);
    }

    expect(homeReads).toBe(0);
    expect(engineWaits).toBe(0);
    expect(targetChecks).toBe(0);
  });

  it("restores a scheduled-task panel in a window that serves another home", async () => {
    const { host } = createHost();
    const restore = restoreFor(host, {
      currentHome: async () => `${HOME}/other-home`,
      verify: async () => ({ kind: "ok" }),
    });
    const panel = restoredPanel();
    const saved = {
      version: 1,
      pageId: "schedule",
      home: null,
      target: null,
      instanceId: "schedule-1",
    };

    await restore.serializer.deserializeWebviewPanel(panel as never, saved);

    // The page belongs to no home, so another window still brings it back: there
    // is no scope it could leak across homes, and nothing to refuse.
    expect(panel.webview.html).toContain('data-page-id="schedule"');
    expect(refusals(panel)).toHaveLength(0);
    expect(identities(panel)).toHaveLength(1);
  });

  it("fills the skeleton of every drawable page when the state cannot be read", async () => {
    for (const pageId of ["search", "schedule", "memory", "topics", "dream"] as const) {
      const { host } = createHost();
      const restore = restoreFor(host);
      const panel = restoredPanel();

      await restore.serializer.deserializeWebviewPanel(panel as never, {
        version: 99,
        pageId,
        home: null,
        target: null,
        instanceId: `${pageId}-9`,
      });

      // A state written by another build names a page this one can still draw, so
      // the tab keeps a skeleton and is refused rather than left blank.
      expect(panel.webview.html, pageId).toContain(`data-page-id="${pageId}"`);
      expect(refusals(panel), pageId).toEqual([
        { kind: "panel.restoreRefused", reason: "unknown", actions: ["newConversation"] },
      ]);
    }
  });

  it("keeps a panel from another home, stating the refusal instead of an identity", async () => {
    const { host } = createHost();
    const restore = restoreFor(host, { currentHome: async () => `${HOME}/other-home` });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    // The new engine could hold an identically named conversation; the tab stays
    // and its document is told the restore was refused -- with the one recovery
    // that can work and no identity claiming the target came back.
    expect(panel.disposed).toBe(false);
    expect(panel.messageListeners).toBe(1);
    expect(refusals(panel)).toEqual([
      { kind: "panel.restoreRefused", reason: "home", actions: ["newConversation"] },
    ]);
    expect(identities(panel)).toHaveLength(0);
  });

  it("keeps a restored panel that names no agent, giving it a new-conversation path", async () => {
    const { host } = createHost();
    const restore = restoreFor(host);
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(
      panel as never,
      state({ target: { agentId: "", conversationId: "conv-a" } }),
    );

    // Nothing was trusted from the state: the document is drawn with no home or
    // binding, the tab is not closed, and the reader is told why and offered a
    // fresh conversation.
    expect(panel.disposed).toBe(false);
    expect(panel.webview.html).toContain('data-page-id="conversation"');
    expect(refusals(panel)).toEqual([
      { kind: "panel.restoreRefused", reason: "unknown", actions: ["newConversation"] },
    ]);
    expect(identities(panel)).toHaveLength(0);
  });

  it("cancels the engine wait when the tab is closed first", async () => {
    const { host } = createHost();
    let releaseEngine: (answer: EngineConnection) => void = () => undefined;
    const engine = new Promise<EngineConnection>((resolve) => {
      releaseEngine = resolve;
    });
    const signals: AbortSignal[] = [];
    const restore = createPanelRestore({
      host,
      currentHome: async () => HOME,
      waitForEngine: (signal) => {
        signals.push(signal);

        return engine;
      },
    });
    const panel = restoredPanel();

    const pending = restore.serializer.deserializeWebviewPanel(
      panel as never,
      state(),
    ) as Promise<void>;

    // The wait is registered after the persisted home has been read; close the
    // tab once it is actually in flight, so the cancellation is the thing under
    // test rather than a race with the home read.
    await vi.waitFor(() => {
      expect(signals).toHaveLength(1);
    });
    panel.dispose();
    releaseEngine({ kind: "connected" });
    await pending;

    // The read was cancelled with the panel: it binds into nothing, and the
    // disposed document never receives its versions.
    expect(signals[0]?.aborted).toBe(true);
    expect(panel.posts).toHaveLength(0);
    expect(panel.messageListeners).toBe(0);
  });

  it("keeps a panel whose target the engine reports missing, with the notice", async () => {
    const { host, lines } = createHost();
    const restore = restoreFor(host, { verify: async () => ({ kind: "missing" }) }, lines);
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    // Deleted is not the same answer as disconnected: the tab stays, nothing is
    // subscribed, the notice says why, and only a new conversation is offered.
    expect(panel.disposed).toBe(false);
    expect(refusals(panel)).toEqual([
      { kind: "panel.restoreRefused", reason: "missing", actions: ["newConversation"] },
    ]);
    expect(identities(panel)).toHaveLength(0);
    expect(lines).toContain("PANEL_RESTORE_REFUSED");
  });

  it("states a hidden target as hidden, not as a restored conversation", async () => {
    const { host } = createHost();
    const restore = restoreFor(host, { verify: async () => ({ kind: "hidden" }) });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    expect(panel.disposed).toBe(false);
    expect(refusals(panel)).toEqual([
      { kind: "panel.restoreRefused", reason: "hidden", actions: ["newConversation"] },
    ]);
    expect(identities(panel)).toHaveLength(0);
  });

  it("keeps a disconnected panel and re-checks the original target when the connection returns", async () => {
    const { host, lines } = createHost(true);
    let checks = 0;
    let notifyConnection: () => void = () => undefined;
    const restore = restoreFor(
      host,
      {
        verify: async () => {
          checks += 1;

          return checks === 1 ? { kind: "disconnected" } : { kind: "ok" };
        },
        onConnection: (listener) => {
          notifyConnection = listener;

          return () => {
            notifyConnection = () => undefined;
          };
        },
      },
      lines,
    );
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    // A disconnect is not evidence that the conversation is gone: the tab stays,
    // unbound, its skeleton listens, and the notice offers both recoveries.
    expect(panel.disposed).toBe(false);
    expect(panel.messageListeners).toBe(1);
    expect(lines).toContain("PANEL_RESTORE_RETRY");
    expect(refusals(panel)).toEqual([
      {
        kind: "panel.restoreRefused",
        reason: "disconnected",
        actions: ["reconnect", "newConversation"],
      },
    ]);

    // A `ready` is the document saying it listens, never a reason to check again.
    panel.fireMessage({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });
    await Promise.resolve();

    expect(checks).toBe(1);

    // The engine came back: the same original target is checked once more, and
    // only then are the directions built.
    notifyConnection();
    await vi.waitFor(() => {
      expect(lines).toContain("PANEL_RESTORED");
    });

    expect(checks).toBe(2);
    expect(identities(panel)).toHaveLength(1);
    expect((identities(panel)[0]?.["state"] as Record<string, unknown>)["target"]).toEqual({
      agentId: "agent-a",
      conversationId: "conv-a",
    });
    // The panel stays on its original page and instance: nothing was rebound to
    // whatever the window serves now.
    expect((identities(panel)[0]?.["state"] as Record<string, unknown>)["instanceId"]).toBe(
      "view-1",
    );
  });

  it("never re-checks on ready and never boots a waiting panel", async () => {
    const { host } = createHost();
    let engineCalls = 0;
    const restore = restoreFor(host, {
      engine: async () => {
        engineCalls += 1;

        return { kind: "unavailable" };
      },
    });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    expect(engineCalls).toBe(1);
    expect(refusals(panel)).toEqual([
      {
        kind: "panel.restoreRefused",
        reason: "engine",
        actions: ["reconnect", "newConversation"],
      },
    ]);

    for (let ready = 0; ready < 5; ready += 1) {
      panel.fireMessage({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });
    }

    await Promise.resolve();

    expect(engineCalls).toBe(1);
    expect(commands.calls).toHaveLength(0);
    expect(panel.posts.filter((message) => message["kind"] === "boot")).toHaveLength(0);
    // The refusal is repeated for a document that reloads, and that repetition
    // is all a `ready` causes: one message per announcement, no check.
    expect(refusals(panel)).toHaveLength(6);
  });

  it("answers the notice's reconnect with the shell's command, once", async () => {
    const { host } = createHost();
    const retries: (boolean | undefined)[] = [];
    const restore = restoreFor(host, {
      engine: async (_signal, retry) => {
        retries.push(retry);

        return { kind: "unavailable" };
      },
    });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    expect(retries).toEqual([false]);

    panel.fireMessage({ kind: "action", action: "reconnect" });
    await vi.waitFor(() => {
      expect(commands.calls).toHaveLength(1);
    });

    expect(commands.calls[0]).toEqual({ command: COMMAND_RECONNECT, args: [] });
    await vi.waitFor(() => {
      expect(retries).toEqual([false, true]);
    });

    // The notice is not a command surface: anything else the document sends is
    // ignored rather than handed to the editor.
    panel.fireMessage({ kind: "action", action: "openSettings" });
    await Promise.resolve();

    expect(commands.calls).toHaveLength(1);
  });

  it("answers the notice's new conversation with the shell's command, once", async () => {
    const { host } = createHost();
    const restore = restoreFor(host, { verify: async () => ({ kind: "missing" }) });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    panel.fireMessage({ kind: "action", action: "newConversation" });
    panel.fireMessage({ kind: "action", action: "newConversation" });
    await vi.waitFor(() => {
      expect(commands.calls).toHaveLength(1);
    });

    expect(commands.calls[0]).toEqual({ command: COMMAND_NEW_CONVERSATION, args: [] });
  });

  it("does not dispose a panel whose state cannot be read", async () => {
    const { host, lines } = createHost();
    const restore = restoreFor(host, {}, lines);
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, { version: 99 });

    // The state names nothing this build can draw, but the tab the editor
    // restored is not closed behind the reader.
    expect(panel.disposed).toBe(false);
    expect(panel.webview.html).toBe("");
    expect(lines).toContain("PANEL_RESTORE_REFUSED");
  });

  it("fills an unreadable page skeleton and refuses it with a new-conversation path", async () => {
    const { host, lines } = createHost();
    let adopted: Record<string, unknown> | undefined;
    const restore = createPanelRestore({
      host: {
        adopt: (panel, target) => {
          adopted = target as unknown as Record<string, unknown>;

          return host.adopt?.(panel, target) ?? null;
        },
      },
      currentHome: async () => HOME,
      log: (code) => lines.push(code),
    });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, {
      version: 99,
      pageId: "conversation",
      home: HOME,
      target: { agentId: "agent-a", conversationId: "conv-a" },
      instanceId: "view-9",
    });

    // Nothing from a state this build cannot read is trusted, so neither the
    // home nor the binding reaches the document.
    expect(adopted).toEqual({
      pageId: "conversation",
      params: {},
      home: null,
      instanceId: "view-9",
    });
    expect(panel.webview.html).toContain('data-page-id="conversation"');
    expect(refusals(panel)).toEqual([
      { kind: "panel.restoreRefused", reason: "unknown", actions: ["newConversation"] },
    ]);
    expect(identities(panel)).toHaveLength(0);
    expect(lines).toContain("PANEL_RESTORE_REFUSED");

    // A reconnect on a state with no readable target runs the shell's command
    // and checks nothing, because there is nothing to check.
    panel.fireMessage({ kind: "action", action: "reconnect" });
    await vi.waitFor(() => {
      expect(commands.calls).toHaveLength(1);
    });

    expect(commands.calls[0]).toEqual({ command: COMMAND_RECONNECT, args: [] });
  });

  it("tells the document its confirmed identity, and again on ready", async () => {
    const { host } = createHost(true);
    const restore = restoreFor(host, { verify: async () => ({ kind: "ok" }) });
    const panel = restoredPanel();

    await restore.serializer.deserializeWebviewPanel(panel as never, state());

    const identity = identities(panel);

    expect(identity).toHaveLength(1);
    expect(identity[0]?.["state"]).toMatchObject({
      pageId: "conversation",
      target: { agentId: "agent-a", conversationId: "conv-a" },
    });

    // A document that arrives late must still be told, or it starts from its own
    // guess.
    panel.fireMessage({ kind: "ready", appVersion: "0.1.0", bridgeVersion: "1" });

    expect(identities(panel)).toHaveLength(2);
  });
});

describe("adoption", () => {
  beforeEach(() => {
    editor.reset();
    commands.reset();
  });

  it("installs the document, the listeners and the disposal hook without a create call", () => {
    const { host } = createHost();
    const { panel, value } = adopt(host);

    expect(value).not.toBeNull();
    expect(editor.created).toHaveLength(0);
    expect(panel.webview.html).toContain('data-page-id="conversation"');
    expect(panel.viewStateListeners).toBe(2);
  });

  it("binds and announces once, even when bind is called twice", () => {
    const { host, links } = createHost(true);
    const { panel, value } = adopt(host);

    value.bind(boundState());
    value.bind(boundState());

    expect(links).toHaveLength(1);
    expect(panel.messageListeners).toBe(1);
    expect(panel.posts.map((message) => message["kind"])).toEqual([
      "panel.restoreIdentity",
      "boot",
      "page.visibility",
    ]);
  });

  it("releases a disposed panel exactly once", () => {
    const { host, lines, links } = createHost(true);
    const { panel, value } = adopt(host);

    value.bind(boundState());
    panel.dispose();

    // The link goes once, the subscriptions are gone, and a second disposal
    // (the editor or the host's own close) must not run the teardown again.
    expect(links[0]?.disposed).toBe(1);
    expect(panel.messageListeners).toBe(0);
    expect(panel.viewStateListeners).toBe(0);
    expect(lines.filter((code) => code === "PANEL_DISPOSED")).toHaveLength(1);
    expect(value.disposed).toBe(true);

    panel.fireViewState();
    expect(panel.posts.map((message) => message["kind"])).toEqual([
      "panel.restoreIdentity",
      "boot",
      "page.visibility",
    ]);
  });

  it("keeps two restores of one scope as independent instances", () => {
    const { host, lines } = createHost(true);
    const first = adopt(host, { instanceId: "view-1" });
    const second = adopt(host, { instanceId: "view-2" });

    first.value.bind(boundState());
    second.value.bind(boundState());

    expect(first.panel.messageListeners).toBe(1);
    expect(second.panel.messageListeners).toBe(1);

    // Closing one view leaves the other connected: the two are filed under
    // different instance ids even though they show one conversation.
    first.panel.dispose();

    expect(lines.filter((code) => code === "PANEL_DISPOSED")).toHaveLength(1);
    expect(second.panel.messageListeners).toBe(1);
    expect(second.value.disposed).toBe(false);

    second.value.bind(boundState());
    expect(second.panel.messageListeners).toBe(1);
  });

  it("refuses a home-scoped target with no confirmed pair", () => {
    const { host, lines } = createHost();
    const panel = restoredPanel();

    const adoption = host.adopt?.(panel as never, {
      pageId: "conversation",
      params: {},
      home: HOME,
      instanceId: "view-1",
    });

    // An unnamed pair would leave the document bound to whatever the window
    // serves now, which is another conversation of the current agent.
    expect(adoption).toBeNull();
    expect(lines).toContain("PANEL_RESTORE_REFUSED");
  });

  it("refuses without claiming an identity", () => {
    const { host } = createHost(true);
    const { panel, value } = adopt(host);

    value.refuse({ reason: "missing", actions: ["newConversation"] });

    // The refusal travels as its own message: no identity is posted, so a
    // document that could not be restored is never told that it was.
    expect(identities(panel)).toHaveLength(0);
    expect(panel.posts).toEqual([
      { kind: "panel.restoreRefused", reason: "missing", actions: ["newConversation"] },
    ]);
    expect(panel.messageListeners).toBe(0);
    expect(panel.disposed).toBe(false);
  });
});
