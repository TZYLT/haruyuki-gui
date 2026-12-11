/**
 * The boundary doubles and the assembly rig the workspace feature suite drives.
 *
 * What this module is
 *   Not a test file: the suite imports it the way production imports a
 *   collaborator. It holds the two process boundaries the assembly cannot own in
 *   this process -- the editor and the engine pipe -- and the one helper that
 *   builds `createWorkspaceFeature` over them. The suite itself then reads as
 *   scenarios: which write it performs, and what became visible afterwards.
 *
 * The editor double
 *   A module-scoped object rather than a factory result, because a case has to
 *   read what the assembly did after it returned: the serializer it registered,
 *   the view provider, the picker it was offered and the registrations it
 *   disposed. The object is filled in by the `vscode` factory in the suite, so
 *   this module never imports the editor module for a value.
 *
 * The engine boundary
 *   The shared fixture world behind a small runtime double. The double records
 *   the requests and the injected responses, can hold one answer back so the
 *   order two answers land in is a fact a case chooses, and can move the
 *   connection. It doubles the transport, never a module under test: the real
 *   scope owners, navigation, status source, facts, sidebar provider and panel
 *   host all run.
 *
 * The rig
 *   `createRig` assembles the feature once and files it so the suite's `afterEach`
 *   tears it down. A case that needs a restore to be real asks for the real panel
 *   host; everything else uses the narrowest host the feature consumes.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type { CoreFrame } from "../../core/ipc.js";
import type {
  WorkspaceConnection,
  WorkspaceController,
  WorkspaceRuntime,
} from "../../host/controller-contract.js";
import type { ShellLog } from "../../host/log.js";
import { createPanelHost, type PanelConversationScope, type PanelHost } from "../../host/panel.js";
import type { PanelPrefsStore } from "../../host/prefs.js";
import { canonicalHomeKey } from "../../host/settings-first-tier.js";
import { createWorkspaceFeature } from "../../host/workspace-feature.js";
import {
  WORKSPACE_SIDEBAR_READY,
  WORKSPACE_SIDEBAR_STATE,
  type WorkspaceSidebarState,
} from "../../shared/workspace-sidebar.js";
import {
  AGENT_A_ID,
  AGENT_B_CONVERSATION_ID,
  createEngine,
  createWorld,
  generatedConversationId,
  type FixtureWorld,
} from "../../host/__tests__/support/workspace-fixtures.js";

/** The editor home every case serves, in the canonical form the runtime reports. */
export const HOME = canonicalHomeKey("/tmp/haruyuki-engine");

/** A home the window does not serve, for the restore refusal. */
export const OTHER_HOME = canonicalHomeKey("/tmp/haruyuki-other");

/** The first generated conversation of Agent A. */
export const FOCUSED_CONVERSATION = generatedConversationId(0);

/** A second conversation of the same agent, for the live rows. */
export const OTHER_CONVERSATION = generatedConversationId(1);

/** A template with the parts the document writer requires. */
export const TEMPLATE =
  '<html><head></head><body><div id="root"></div>' +
  '<script type="module" src="./assets/index-x.js"></script></body></html>';

/** As much of a `Uri` as the panel host and the sidebar writer read. */
export interface UriLike {
  readonly fsPath: string;
  toString(): string;
}

/** One request the source sent, parsed out of its frame text. */
export interface SentRequest {
  readonly home: string;
  readonly type: string;
  readonly instanceId: string;
  readonly selector: string;
  readonly reqId: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** A panel the editor restored, with the counters a case asserts on. */
export interface FakePanel {
  webview: {
    readonly cspSource: string;
    html: string;
    postMessage(message: unknown): void;
    asWebviewUri(uri: UriLike): UriLike;
    onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
  };
  readonly active: boolean;
  readonly visible: boolean;
  readonly posts: readonly Record<string, unknown>[];
  readonly disposeCalls: number;
  reveal(): void;
  dispose(): void;
  onDidDispose(listener: () => void): { dispose(): void };
  onDidChangeViewState(listener: () => void): { dispose(): void };
  /** Post a message as the document would, through the installed subscription. */
  fireMessage(raw: unknown): void;
}

/** The one view callback the sidebar registration installs. */
export interface ViewProvider {
  readonly viewId: string;
  resolveWebviewView(view: {
    webview: {
      options: unknown;
      readonly cspSource: string;
      html: string;
      asWebviewUri(uri: UriLike): UriLike;
      postMessage(message: unknown): unknown;
      onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void };
    };
    onDidDispose(listener: () => void): { dispose(): void };
  }): void;
}

/** A resolved sidebar view, as a case drives it. */
export interface SidebarView {
  readonly posts: readonly Record<string, unknown>[];
  fire(raw: unknown): void;
  readonly disposeCalls: number;
}

/** The editor side this file installs in place of `vscode`. */
export const editor = {
  language: "en",
  serializer: null as {
    readonly viewType: string;
    readonly serializer: {
      deserializeWebviewPanel(panel: unknown, state: unknown): Promise<void>;
    };
  } | null,
  viewProvider: null as ViewProvider | null,
  /** The answer the next `showQuickPick` gives, or `undefined` for a cancel. */
  quickPick: undefined as ((items: readonly unknown[]) => unknown) | undefined,
  quickPicks: [] as (readonly unknown[])[],
  messages: [] as string[],
  /** Registration disposal markers the assembly's teardown is asserted on. */
  disposals: [] as string[],
  /** The tabs listeners the scope installed. */
  tabListeners: new Set<() => void>(),

  reset(): void {
    editor.serializer = null;
    editor.viewProvider = null;
    editor.quickPick = undefined;
    editor.quickPicks.length = 0;
    editor.messages.length = 0;
    editor.disposals.length = 0;
    editor.tabListeners.clear();
  },

  /** Fire the tab-group events the scope publishes on. */
  fireTabs(): void {
    for (const listener of [...editor.tabListeners]) listener();
  },
};

/** @param value a path the double uses as the URI's whole identity */
export function makeUri(value: string): UriLike {
  return { fsPath: value, toString: () => `file://${value}` };
}

/** One panel the editor would hand back to the serializer. */
export function makePanel(): FakePanel {
  const disposeListeners = new Set<() => void>();
  const messageListeners = new Set<(raw: unknown) => void>();
  const viewStateListeners = new Set<() => void>();
  const posts: Record<string, unknown>[] = [];

  let html = "";
  let revealed = 0;
  let disposeCalls = 0;
  let disposed = false;

  const panel: FakePanel = {
    webview: {
      cspSource: "https://restored.vscode-cdn.net",
      get html(): string {
        return html;
      },
      set html(next: string) {
        html = next;
      },
      postMessage(message: unknown): void {
        posts.push(message as Record<string, unknown>);
      },
      asWebviewUri(uri: UriLike): UriLike {
        return makeUri(`https://restored.vscode-cdn.net${uri.fsPath}`);
      },
      onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
        messageListeners.add(listener);

        return {
          dispose(): void {
            messageListeners.delete(listener);
          },
        };
      },
    },
    get active(): boolean {
      return true;
    },
    get visible(): boolean {
      return true;
    },
    get posts(): readonly Record<string, unknown>[] {
      return posts;
    },
    get disposeCalls(): number {
      return disposeCalls;
    },
    reveal(): void {
      revealed += 1;
    },
    dispose(): void {
      disposeCalls += 1;

      if (disposed) return;

      disposed = true;

      for (const listener of [...disposeListeners]) listener();
    },
    onDidDispose(listener: () => void): { dispose(): void } {
      disposeListeners.add(listener);

      return {
        dispose(): void {
          disposeListeners.delete(listener);
        },
      };
    },
    onDidChangeViewState(listener: () => void): { dispose(): void } {
      viewStateListeners.add(listener);

      return {
        dispose(): void {
          viewStateListeners.delete(listener);
        },
      };
    },
    fireMessage(raw: unknown): void {
      for (const listener of [...messageListeners]) listener(raw);
    },
  };

  return panel;
}

/** A value a case settles by hand. */
export interface Pending<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

/** @returns a promise and its settle function */
function deferred<T>(): Pending<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });

  return { promise, resolve };
}

/**
 * Wait until a condition holds, yielding to the microtask queue.
 *
 * @param check the condition
 * @param label what the failure is about
 */
export async function waitFor(check: () => boolean, label: string): Promise<void> {
  await vi.waitFor(
    () => {
      if (!check()) throw new Error(`waiting for ${label}`);
    },
    { timeout: 2_000, interval: 5 },
  );
}

/** One recorded log line. */
export interface LogLine {
  readonly code: string;
  readonly fields?: Record<string, unknown>;
  readonly detail?: string;
}

/** The home directory the sidebar document is read from. */
let extensionRoot = "";

/** Create the extension root the sidebar document is read from. */
export function prepareEditorRoot(): void {
  extensionRoot = mkdtempSync(join(tmpdir(), "haruyuki-workspace-feature-"));
  const sidebar = join(extensionRoot, "dist", "webview", "workspace-sidebar");

  mkdirSync(sidebar, { recursive: true });
  writeFileSync(join(sidebar, "index.html"), TEMPLATE);
}

/** Remove the extension root this suite created. */
export function cleanupEditorRoot(): void {
  rmSync(extensionRoot, { recursive: true, force: true });
}

/** The assembly one case is driving, torn down after it. */
export interface Rig {
  readonly feature: ReturnType<typeof createWorkspaceFeature>;
  readonly world: FixtureWorld;
  readonly engineCalls: readonly CommandCall[];
  readonly requests: readonly SentRequest[];
  readonly connectCalls: readonly (boolean | undefined)[];
  readonly logs: readonly LogLine[];
  readonly settingsCalls: readonly {
    readonly home: string;
    readonly agentId: string;
    readonly conversationId: string;
  }[];
  /** The conversation ids the restore path asked the engine to confirm. */
  readonly conversationReads: readonly (string | null)[];
  readonly panelHost: PanelHost;
  /** Record every `agent.list` / `conversation.list` call before it answers. */
  deferNext(capability: string): Pending<CommandReply>;
  /** Hold the persisted home answer, so a restore that waits is observable. */
  deferLoadedHome(): Pending<string>;
  /** Change the connection and announce it, as the runtime would. */
  changeConnection(patch: Partial<WorkspaceConnection>): void;
  /** Make the panel host report one confirmed conversation. */
  focusPanel(scope: PanelConversationScope | null): void;
  /** Deliver one pushed view for a selector's newest subscription. */
  deliverView(
    selector: string,
    value: unknown,
    options?: { readonly instanceId?: string; readonly epoch?: number; readonly revision?: number },
  ): void;
  /** Answer the newest on-demand request for a selector. */
  deliverResult(
    selector: string,
    value: unknown,
    options?: { readonly epoch?: number; readonly revision?: number; readonly reqId?: string },
  ): void;
  /** The instance id of a selector's newest subscription. */
  instanceFor(selector: string): string | undefined;
  /** How many on-demand reads a selector has received. */
  selectCount(selector: string): number;
  /** Drive the serializer the assembly registered. */
  restore(panel: FakePanel, state: unknown): Promise<void>;
  dispose(): Promise<void>;
}

/** What a rig is built over. */
export interface RigOptions {
  readonly home?: string;
  /** The home `loadedHomePath` answers, when it differs from the connection's. */
  readonly loadedHome?: string;
  /** Use the real panel host, so a restore's adoption is real. */
  readonly realPanelHost?: boolean;
}

let activeRig: Rig | undefined;

/** Forget the editor's records between cases. */
export function resetEditor(): void {
  editor.reset();
  activeRig = undefined;
}

/** Tear the last case's assembly down. */
export async function disposeActiveRig(): Promise<void> {
  const rig = activeRig;

  activeRig = undefined;

  await rig?.dispose();
}

/**
 * Build the assembly over the doubled editor and the fixture engine.
 *
 * @param options the home, the persisted-home answer and the panel host choice
 * @returns the rig; the feature exists from the start
 */
export function createRig(options: RigOptions = {}): Rig {
  const home = options.home ?? HOME;
  const world = createWorld(2);
  const engine = createEngine(world);
  const engineCalls: CommandCall[] = [];
  const requests: SentRequest[] = [];
  const connectCalls: (boolean | undefined)[] = [];
  const logs: LogLine[] = [];
  const settingsCalls: { home: string; agentId: string; conversationId: string }[] = [];
  const conversationReads: (string | null)[] = [];
  const deferredByCapability = new Map<string, Pending<CommandReply>[]>();
  const frameListeners = new Set<(frame: CoreFrame, connection: WorkspaceConnection) => void>();
  const connectionListeners = new Set<() => void>();
  const agentListeners = new Set<(agentId: string) => void>();
  const prefsValues = new Map<string, unknown>();
  const links: { readonly received: unknown[]; disposed: number }[] = [];

  let connection: WorkspaceConnection = { home, generation: 1, phase: "connected" };
  let loadedHome: Pending<string> | null = null;
  let activeScope: PanelConversationScope | null = null;
  let opened = 0;

  const log: ShellLog = {
    write(line: string): void {
      logs.push({ code: line });
    },
    event(code: string, fields?: Record<string, unknown>): void {
      logs.push(fields === undefined ? { code } : { code, fields });
    },
    failure(code: string, error: unknown): void {
      logs.push({ code, detail: error instanceof Error ? error.message : String(error) });
    },
    show(): void {
      // The output channel has no surface here.
    },
    droppedLines: 0,
  };

  const runtime: WorkspaceRuntime = {
    connection: () => connection,
    async connect(retry) {
      connectCalls.push(retry);

      return connection;
    },
    async invoke(targetHome, call) {
      engineCalls.push(call);

      if (call.capability === "conversation.get") {
        const body = call.body as { readonly conversation_id?: unknown };

        conversationReads.push(
          typeof body.conversation_id === "string" ? body.conversation_id : null,
        );
      }

      const pending = deferredByCapability.get(call.capability)?.shift();

      if (pending !== undefined) return pending.promise;

      if (connection.phase !== "connected" || targetHome !== connection.home) {
        return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" };
      }

      return engine.invoke(call);
    },
    sessionRequest(targetHome, payload) {
      const parsed = JSON.parse(payload) as {
        t?: unknown;
        body?: { instanceId?: unknown; selector?: unknown; params?: unknown };
        reqId?: unknown;
      };
      const body = parsed.body ?? {};

      requests.push({
        home: targetHome,
        type: typeof parsed.t === "string" ? parsed.t : "",
        instanceId: typeof body.instanceId === "string" ? body.instanceId : "",
        selector: typeof body.selector === "string" ? body.selector : "",
        reqId: typeof parsed.reqId === "string" ? parsed.reqId : "",
        params:
          typeof body.params === "object" && body.params !== null
            ? (body.params as Readonly<Record<string, unknown>>)
            : {},
      });

      return connection.phase === "connected" && targetHome === connection.home;
    },
    onConnectionChanged(listener) {
      connectionListeners.add(listener);

      return () => {
        connectionListeners.delete(listener);
      };
    },
    onAgentCreated(listener) {
      agentListeners.add(listener);

      return () => {
        agentListeners.delete(listener);
      };
    },
    onFrame(listener) {
      frameListeners.add(listener);

      return () => {
        frameListeners.delete(listener);
      };
    },
  };

  const prefs: PanelPrefsStore = {
    path: join(tmpdir(), "haruyuki-workspace-feature-prefs.json"),
    ready: Promise.resolve(),
    get<T = unknown>(key: string): T | undefined {
      return prefsValues.get(key) as T | undefined;
    },
    set(key: string, value: unknown): void {
      prefsValues.set(key, value);
    },
    delete(key: string): void {
      prefsValues.delete(key);
    },
    async close(): Promise<void> {
      // Nothing is written by these cases.
    },
  };

  const panelHost: PanelHost =
    options.realPanelHost === true
      ? createPanelHost({
          extensionUri: makeUri(extensionRoot) as never,
          language: "en",
          log: (code, fields) => {
            logs.push(fields === undefined ? { code } : { code, fields });
          },
          readTemplate: () => TEMPLATE,
          createLink: () => {
            const link = {
              received: [] as unknown[],
              disposed: 0,
              receive(raw: unknown): void {
                link.received.push(raw);
              },
              dispose(): void {
                link.disposed += 1;
              },
            };

            links.push(link);

            return link;
          },
        })
      : {
          open(): void {
            opened += 1;
          },
          activeConversationScope: () => activeScope,
          close: async (): Promise<void> => undefined,
        };

  const controller: WorkspaceController = {
    prefs,
    open(): void {
      opened += 1;
    },
    activeConversation: () => undefined,
    listConversations: async () => ({ ok: true, rows: [], next: null }),
    onConversationChanged: () => () => undefined,
    homePath: () => home,
    inspectHomes: async () => {
      throw new Error("the workspace surfaces do not inspect homes");
    },
    selectHome: async () => ({ kind: "kept", reason: "not-configured", home }),
    // The workspace surfaces never ask for a takeover; a case that did would
    // read this refusal rather than reaching for another process.
    takeOverHome: async () => ({ kind: "kept", reason: "not-configured", home }),
    close: async (): Promise<void> => undefined,
    workspace: runtime,
    loadedHomePath: () => loadedHome?.promise ?? Promise.resolve(options.loadedHome ?? home),
    panelHost: () => panelHost,
    openConversationSettings: (targetHome, agentId, conversationId) => {
      settingsCalls.push({ home: targetHome, agentId, conversationId });
    },
  };

  const feature = createWorkspaceFeature(makeUri(extensionRoot) as never, controller, log);

  /** @param selector the selector to find the newest request for @param type the request family */
  function latest(selector: string, type: string): SentRequest | undefined {
    return [...requests]
      .reverse()
      .find((request) => request.type === type && request.selector === selector);
  }

  /** @param capability the capability whose queue to read @returns its deferred answers */
  function deferredsFor(capability: string): Pending<CommandReply>[] {
    const existing = deferredByCapability.get(capability);

    if (existing !== undefined) return existing;

    const queue: Pending<CommandReply>[] = [];

    deferredByCapability.set(capability, queue);

    return queue;
  }

  const rig: Rig = {
    feature,
    world,
    engineCalls,
    requests,
    connectCalls,
    logs,
    settingsCalls,
    conversationReads,
    panelHost,
    deferNext(capability: string): Pending<CommandReply> {
      const pending = deferred<CommandReply>();

      deferredsFor(capability).push(pending);

      return pending;
    },
    deferLoadedHome(): Pending<string> {
      loadedHome = deferred<string>();

      return loadedHome;
    },
    changeConnection(patch: Partial<WorkspaceConnection>): void {
      connection = { ...connection, ...patch };

      for (const listener of [...connectionListeners]) listener();
    },
    focusPanel(scope: PanelConversationScope | null): void {
      activeScope = scope;
    },
    deliverView(selector, value, viewOptions = {}): void {
      const subscription = latest(selector, "session.subscribe");
      const frame: CoreFrame = {
        kind: "frame",
        channel: "control",
        payload: JSON.stringify({
          t: "session.view",
          body: {
            instanceId: viewOptions.instanceId ?? subscription?.instanceId ?? "",
            selector,
            params: {},
            epoch: viewOptions.epoch ?? 1,
            revision: viewOptions.revision ?? 1,
            value,
          },
        }),
      };

      for (const listener of [...frameListeners]) listener(frame, connection);
    },
    deliverResult(selector, value, resultOptions = {}): void {
      const request = latest(selector, "session.select");
      const frame: CoreFrame = {
        kind: "frame",
        channel: "control",
        payload: JSON.stringify({
          t: "session.result",
          body: {
            ok: true,
            selector,
            params: {},
            epoch: resultOptions.epoch ?? 1,
            revision: resultOptions.revision ?? 1,
            value,
          },
          reqId: resultOptions.reqId ?? request?.reqId ?? "",
        }),
      };

      for (const listener of [...frameListeners]) listener(frame, connection);
    },
    instanceFor(selector: string): string | undefined {
      return latest(selector, "session.subscribe")?.instanceId;
    },
    selectCount(selector: string): number {
      return requests.filter((r) => r.type === "session.select" && r.selector === selector).length;
    },
    async restore(panel: FakePanel, state: unknown): Promise<void> {
      const serializer = editor.serializer;

      if (serializer === null) throw new Error("the assembly registered no serializer");

      await serializer.serializer.deserializeWebviewPanel(panel as never, state);
    },
    async dispose(): Promise<void> {
      feature.dispose();
      await panelHost.close();
    },
  };

  activeRig = rig;

  return rig;
}

/** Resolve the sidebar view the assembly registered. */
export function openSidebar(): SidebarView {
  const registration = editor.viewProvider;

  if (registration === null) throw new Error("the assembly registered no sidebar view");

  const listeners = new Set<(raw: unknown) => void>();
  const posts: Record<string, unknown>[] = [];
  let disposeCalls = 0;

  const view = {
    webview: {
      options: undefined as unknown,
      cspSource: "https://sidebar.vscode-cdn.net",
      html: "",
      asWebviewUri: (uri: UriLike): UriLike =>
        makeUri(`https://sidebar.vscode-cdn.net${uri.fsPath}`),
      postMessage(message: unknown): void {
        posts.push(message as Record<string, unknown>);
      },
      onDidReceiveMessage(listener: (raw: unknown) => void): { dispose(): void } {
        listeners.add(listener);

        return {
          dispose(): void {
            listeners.delete(listener);
          },
        };
      },
    },
    onDidDispose(listener: () => void): { dispose(): void } {
      return {
        dispose(): void {
          listener();
        },
      };
    },
  };

  registration.resolveWebviewView(view);

  return {
    posts,
    fire(raw: unknown): void {
      for (const listener of [...listeners]) listener(raw);
    },
    get disposeCalls(): number {
      return disposeCalls;
    },
  };
}

/**
 * The newest state the sidebar posted.
 *
 * @param view the resolved view
 * @returns its last state message, or `undefined` before the first one
 */
export function sidebarState(view: SidebarView): WorkspaceSidebarState | undefined {
  const states = view.posts.filter((post) => post["kind"] === WORKSPACE_SIDEBAR_STATE);

  return states.at(-1) as WorkspaceSidebarState | undefined;
}

/** The state a document would have kept for one open conversation. */
export function savedState(
  overrides: Partial<Record<string, unknown>> = {},
): Record<string, unknown> {
  return {
    version: 1,
    pageId: "conversation",
    home: HOME,
    target: { agentId: AGENT_A_ID, conversationId: FOCUSED_CONVERSATION },
    instanceId: "view-restored",
    ...overrides,
  };
}

/** The identity messages one restored panel received. */
export function identities(
  panel: FakePanel,
): { readonly kind: string; readonly state: Record<string, unknown> }[] {
  return panel.posts.filter((post) => post["kind"] === "panel.restoreIdentity") as {
    kind: string;
    state: Record<string, unknown>;
  }[];
}

/**
 * Bring one rig to a ready selection with the sidebar drawing.
 *
 * @param rig the assembly
 * @returns the resolved sidebar view
 */
export async function readyWorkspace(rig: Rig): Promise<SidebarView> {
  const view = openSidebar();

  view.fire({ kind: WORKSPACE_SIDEBAR_READY });
  await waitFor(() => sidebarState(view)?.phase === "loading", "the loading sidebar");

  await rig.feature.scopes.selection.refresh();
  await waitFor(
    () => rig.feature.scopes.navigation.state().status === "ready",
    "the selected agent's page",
  );

  return view;
}

/** The one conversation fixture that belongs to Agent B. */
export const AGENT_B_CONVERSATION = AGENT_B_CONVERSATION_ID;
