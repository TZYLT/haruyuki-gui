/**
 * The renderer entry.
 *
 * Mounts the sample page, applying the theme, density and locale the main process
 * resolved.
 *
 * Why this was a sample page and not a real shell surface: the first job was the
 * shell itself, and the requirement said so explicitly. What had to be proven was
 * that a page built from the shared component package renders inside the sandboxed
 * renderer under the real CSP. The sample page was the fixture for that proof; the
 * frame has since replaced it, and the sample page remains reachable on its own.
 *
 * The theme, density and locale arrive in the URL the main process loaded, rather than
 * being read here. The renderer has no `process` (sandboxed, `contextIsolation: true`)
 * and no access to the settings file or the preferences file, so a renderer that decided
 * its own theme would be a second source of truth for a value the main process also
 * needs for the window's background.
 *
 * The URL is where the first frame comes from; it is not the last word. A stored
 * display preference now rides in the same URL (the main process reads the preferences
 * file before the window loads), and `DisplayPrefsHost` below keeps a change made in a
 * page applied and written back through the preferences channel.
 */

import {
  StrictMode,
  useEffect,
  useState,
  useMemo,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import type {
  ContentUpdateBody,
  LayoutDoc,
  LayoutSnapshotBody,
  LayoutState,
} from "@haruyuki/protocol";

import {
  AppFrame,
  LocaleProvider,
  TopBar,
  applyFontScale,
  applyTheme,
  connectTerminalFeed,
  createDockPageRegistry,
  createTerminalRouter,
  createTranslator,
  DEFAULT_FONT_SCALE,
  layoutBanner,
  LiveFeedProvider,
  preserveResetTabs,
  registerSamplePages,
  type BannerProps,
  type CommandSender,
  type FontScale,
  type LiveFeedValue,
  type TerminalRouter,
  type TerminalSignal,
  type ThemeAttrs,
} from "@haruyuki/ui";

import { DEFAULT_LAYOUT } from "./default-layout.js";

import { CommandSample } from "./CommandSample.js";
import { createCommandClient } from "./command.js";
import {
  ConversationFeedHost,
  readConversationIdentity,
  type ConversationIdentity,
} from "./conversation-feed-host.js";
import { ApprovalsHost, APPROVALS_INSTANCE_ID } from "./approvals-host.js";
import { createApprovalsStore } from "./approvals.js";
import { QueueCountHost, QUEUE_COUNT_INSTANCE_ID } from "./queue-count-host.js";
import { createQueueCountStore } from "./queue-count.js";
import { SessionFactsHost } from "./session-facts-host.js";
import { createSubagentsStore, SUBAGENTS_INSTANCE_ID } from "./subagents.js";
import { createTopicBoundariesStore } from "./topics.js";
import { ConversationTransportHost } from "./conversation-transport-host.js";
import { CrashPage, parseCrashParams } from "./crash-page.js";
import { DiagnosticsPanel } from "./diagnostics-panel.js";
import { DisplayPrefsHost } from "./display-prefs-host.js";
import { BRIDGE_CHANNEL_NAMES, DIAGNOSTICS_CHANNELS, asPrefFontScale } from "../shared/bridge.js";
import { createRendererBridge, type BridgeBoot } from "./bridge.js";
import { reportDiagnostic } from "./diagnostics.js";
import { createLiveFeedStore } from "./live-feed-store.js";
import { createTerminalCommandSender } from "./terminal-command.js";
import { terminalNotices } from "./terminal-notices.js";
import { terminalPage, wireTerminalPage } from "./terminal-page.js";
import { createBridgeFrameSource } from "./terminal-frame-source.js";
import { ErrorBoundary, RendererErrorPage } from "./error-page.js";
import { HomeConflictPage } from "./home-conflict-page.js";
import { createEngineReadyStore, createRuntimeGate } from "./runtime-gate.js";
import { RuntimeErrorPage } from "./runtime-error.js";
import { asRuntimeFailure, isRuntimeLogResult } from "./runtime-values.js";
import {
  RUNTIME_FAILED_CHANNEL,
  RUNTIME_LOG_CHANNEL,
  RUNTIME_PICK_CHANNEL,
  RUNTIME_RESET_CHANNEL,
  RUNTIME_STATUS_CHANNEL,
  type RuntimePickResult,
  type RuntimeResetResult,
} from "../shared/runtime-channels.js";
import type { RuntimeFailure, RuntimeLogResult, RuntimeStatus } from "../shared/runtime.js";

/**
 * What the preload exposes.
 *
 * Declared rather than imported: the preload is plain JavaScript with no module graph
 * the renderer can see, and `apps/desktop` deliberately does not depend on Electron's
 * types from the renderer side. Only the members the renderer uses are named.
 */
interface ShellBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
  on(channel: string, listener: (payload: unknown) => void): () => void;
  readonly channelAllowlist: readonly string[];
}

declare global {
  interface Window {
    /** The preload's exposed surface. Absent if the preload failed to load. */
    haruyuki?: ShellBridge;
  }
}

/**
 * Read the boot parameters from the loaded URL.
 *
 * A query string rather than an injected `<script>`: the CSP forbids inline script, and
 * a preload-injected global would make the renderer depend on the bridge for something
 * as basic as which theme to paint -- so a preload regression would blank the page
 * instead of only disabling IPC.
 *
 * Every value is validated here. The URL is not secret, and a malformed one must
 * produce the default page rather than an exception before the first render.
 *
 * `panel` and `crash` are the routes. They are query parameters rather than something
 * main sets, because a direct load of `?panel=diagnostics` or `?crash=engine` is how
 * each surface is exercised without a real crash -- and because main's URL builder is
 * shared machinery this work does not need to grow a second parameter into.
 *
 * `crash` is narrowed to the kind alone; the details are parsed by the page, so the
 * validation lives in one place (`parseCrashParams`). An unknown `crash` value is not
 * a route: the shell shows its normal page rather than a page it cannot describe.
 */
function bootPayload(): {
  theme: ThemeAttrs;
  fontScale: FontScale;
  locale: string;
  panel: "diagnostics" | null;
  crash: "engine" | "renderer" | null;
  bridge: BridgeBoot;
  identity: ConversationIdentity | null;
} {
  const params = new URLSearchParams(window.location.search);
  const mode = params.get("theme") === "dark" ? "dark" : "light";
  const contrast = params.get("contrast") === "high" ? "high" : "normal";
  const requested = params.get("locale");
  const crash = parseCrashParams(window.location.search);
  const appVersion = params.get("appVersion");
  const bridgeVersion = params.get("bridgeVersion");
  const frameProtocolVersion = Number(params.get("frameProtocolVersion") ?? "1");

  return {
    theme: { mode, contrast },
    // Absent means no stored density, and the token layer's default is the right
    // answer then: the fallback is not spelled a second time here.
    fontScale: asPrefFontScale(params.get("fontScale")) ?? DEFAULT_FONT_SCALE,
    locale: requested !== null && requested !== "" ? requested : "en",
    panel: params.get("panel") === "diagnostics" ? "diagnostics" : null,
    crash: crash === null ? null : crash.kind,
    bridge: {
      appVersion: appVersion !== null && appVersion !== "" ? appVersion : "0.0.0",
      bridgeVersion: bridgeVersion !== null && bridgeVersion !== "" ? bridgeVersion : "1",
      frameProtocolVersion: Number.isFinite(frameProtocolVersion) ? frameProtocolVersion : 1,
    },
    // The engine's agent and conversation ids. The runtime resolves them once, when
    // the engine becomes ready, and the status channel carries them to a window that
    // was already open; this copy is what the first paint can use when the window was
    // created after the pair was resolved. A window that carries no pair learns one
    // from the status, and a window that gets none reports the feed as unavailable
    // rather than asking about a conversation nobody named.
    identity: readConversationIdentity(window.location.search),
  };
}

const container = document.getElementById("root");

if (container === null) {
  throw new Error("the renderer document needs a #root element");
}

const boot = bootPayload();

// Before the first paint, so the page never flashes the wrong theme.
applyTheme(boot.theme);

// The density follows the theme: both arrive in the URL, and both are applied
// before the first paint so the frame never renders at one setting and then moves.
applyFontScale(boot.fontScale);

/**
 * The latest layout the frame should show.
 *
 * A tiny external store rather than React state because the value arrives from
 * the bridge before the frame mounts (and again after every save); a frame that
 * subscribed through props would need the whole Shell to re-render for a
 * revision bump.
 */
let layoutView: { readonly doc: LayoutDoc; readonly revision: number } = {
  doc: DEFAULT_LAYOUT,
  revision: 0,
};
const layoutListeners = new Set<() => void>();

/** Replace the view and wake the frame; identical docs only move the revision. */
function publishLayout(doc: LayoutDoc, revision: number): void {
  layoutView = { doc, revision };
  for (const listener of layoutListeners) listener();
}

/** @param listener called after each layout push @returns unsubscribe */
function subscribeLayout(listener: () => void): () => void {
  layoutListeners.add(listener);

  return () => {
    layoutListeners.delete(listener);
  };
}

/**
 * The conversation pair the runtime resolved, once the status channel reports it.
 *
 * A tiny external store, like `layoutView`, because the status arrives after mount and
 * the subtree that reads history is an already-built element: a prop threaded from above
 * would make every route re-render to carry two strings. `undefined` means no ready
 * status has arrived, so the boot URL's pair (if any) still stands; `null` is the
 * runtime's settled answer that there is no conversation to read.
 */
let runtimeConversationIdentity: ConversationIdentity | null | undefined = undefined;

/**
 * The live conversation: the frames the engine is still sending.
 *
 * Built once per document, beside the identity it reads, so the bridge can write
 * into it before any component has mounted and the page can subscribe to it
 * afterwards.
 */
const liveFeed = createLiveFeedStore(
  () => runtimeConversationIdentity?.conversationId ?? null,
  reportDiagnostic,
);
const runtimeConversationListeners = new Set<() => void>();

/** Replace the pair and wake the feed host. */
function publishRuntimeConversation(identity: ConversationIdentity | null): void {
  runtimeConversationIdentity = identity;
  for (const listener of runtimeConversationListeners) listener();
}

/** @param listener called after each pair update @returns unsubscribe */
function subscribeRuntimeConversation(listener: () => void): () => void {
  runtimeConversationListeners.add(listener);

  return () => {
    runtimeConversationListeners.delete(listener);
  };
}

/** The dock registry is fixed for the app's lifetime; samples stand in for real pages. */
const frameRegistry = createDockPageRegistry();
registerSamplePages(frameRegistry);

// The bridge is optional: if the preload failed, the page still renders and the
// failure is visible in the console instead of becoming a blank window. A
// missing preload is a D1-level failure, not something D3 should paper over.
const shellBridge = window.haruyuki;

/**
 * The requests the engine is holding a turn for.
 *
 * Built once per document, beside the live feed and for the same reason: the
 * bridge writes `session.view` frames into it before any component has mounted,
 * and a store the frame built for itself would never see a subscription's first
 * answer. The set is scoped by agent, so this holds the frames and the boundary
 * decides which agent they are for.
 */
const approvals = createApprovalsStore({
  bridge: shellBridge ?? null,
  instanceId: APPROVALS_INSTANCE_ID,
  log: (code) => console.debug("approvals", code),
});

/** The queued turns the window is showing, built once; see `queue-count.ts`. */
const queueCount = createQueueCountStore({
  bridge: shellBridge ?? null,
  instanceId: QUEUE_COUNT_INSTANCE_ID,
  log: (code) => console.debug("queuedCount", code),
});

/**
 * The subagent runs of the conversation on screen, built once; see
 * `subagents.ts`.
 *
 * Built here rather than inside the frame because its answers are `session.result`
 * frames the bridge hands to `onSessionView` below, which runs before any
 * component exists: a store the boundary built for itself would never see the
 * answer to its own question.
 */
const subagents = createSubagentsStore({
  bridge: shellBridge ?? null,
  instanceId: SUBAGENTS_INSTANCE_ID,
  log: (code) => console.debug("subagents", code),
});

/** The topic boundaries of the conversation on screen, built once; see `topics.ts`. */
const topics = createTopicBoundariesStore({
  bridge: shellBridge ?? null,
  log: (code) => console.debug("topics", code),
});

// Notices surface in the panel, one terminal at a time. The two callbacks used to
// be the same `console.info` twice, and only one of them was ever reached: the
// router's `onNotice` fires from `router.notice()`, which nothing calls -- the
// notice arrives on `bridge:stream.terminal.notice` and `createRendererBridge`
// reads it there. So the router keeps a callback that is delivered to the panel,
// and the bridge's callback is the one that renders.
const notices = terminalNotices;

/**
 * Whether an engine is reachable, as the terminal page reads it.
 *
 * A module-scope store rather than React state because the value arrives from a
 * frame and from the runtime, before or after any particular panel mounts; a panel
 * that subscribed through props would make the whole frame re-render for one
 * boolean. It starts false: the safe default is "no engine", because the opposite
 * guess enables a Reopen button whose command would fail.
 */
const engineReady = createEngineReadyStore();

/**
 * The runtime gate: the failure page's state, and the rule that decides whether the
 * status watch asks again.
 *
 * Module scope for the same reason as the flag it moves, and because the watch and
 * the failure page must agree on one state: the page's action is what restarts the
 * runtime, and the watch is what notices that it came up.
 */
const runtimeGate = createRuntimeGate({
  engineReady,
  conversation: publishRuntimeConversation,
});

/**
 * Hand the gate a failure that did not come from the status watch.
 *
 * The main process pushes a failure for every start it attempts, and the watch is
 * re-armed by that push; a pick that failed before it started anything leaves the
 * watch running, because the failure that put the page up is the one that is still
 * being watched. So this only decides what the page shows.
 *
 * @param failure the failure to show, or `null` when the action that replaced it
 *   restarted the runtime
 */
function showFailure(failure: RuntimeFailure | null): void {
  if (failure === null) {
    runtimeGate.clearFailure();
    return;
  }

  runtimeGate.setFailure(failure);
}

/**
 * The sender used when the preload never loaded.
 *
 * A missing bridge is not "the feature is not implemented"; it is the channel
 * being absent, which is exactly the failure the panel has a sentence for. The
 * other two arms would be lies: `not-implemented` would tell the user to stop
 * trying, and a resolved `sent` would let the panel claim a session it does not
 * have.
 *
 * @param command the command that was attempted
 * @returns the channel-unavailable arm, with the missing name in the detail
 */
async function sendUnavailable(command: {
  readonly name: string;
}): Promise<{ ok: false; reason: "channel-unavailable"; detail: string }> {
  return {
    ok: false,
    reason: "channel-unavailable",
    detail: `the shell bridge is unavailable; ${command.name} was not sent`,
  };
}

/**
 * The command path every page shares.
 *
 * Built once from the preload surface; the panel is handed a sender rather than a
 * client so it keeps having no dependency on the command transport. The fallback
 * only exists for a renderer whose preload failed, which is the same condition
 * that leaves every other bridge subscription empty.
 */
const commandClient = shellBridge === undefined ? null : createCommandClient(shellBridge);
const send: CommandSender =
  commandClient === null ? sendUnavailable : createTerminalCommandSender(commandClient);

/**
 * Hand the panel the frames it cannot poll for.
 *
 * Until this existed the panel's subscription had one implementation: the one its
 * test wrote. A terminal therefore reached `running` only in that test, and the
 * comment above the panel's effect -- "engine frames are the only evidence a
 * session exists, so the panel subscribes" -- described a behaviour the shipped
 * code did not have. The chain is now: a deliver channel fires, the adapter reads
 * `{ t, body }`, the feed translates it with `signalFromFrame`, and the panel's own
 * `dispatch` reduces it.
 *
 * The readiness half is not a terminal frame: `bridge.accept` is the shell's own
 * s2c handshake verdict, so `createRendererBridge` observes it and moves the
 * engine-ready store. Frames and readiness reach the panel through one reducer,
 * but they enter through the two doors their sources actually have.
 *
 * @param receive the panel's dispatch, called once per translated signal
 * @returns a function that unsubscribes
 */
function subscribeToFrames(receive: (signal: TerminalSignal) => void): () => void {
  // Absent when the preload failed. The panel then has no frames and stays idle,
  // which is the truth -- the same reason the whole bridge block above is guarded.
  if (shellBridge === undefined) return () => {};

  const connected = connectTerminalFeed(createBridgeFrameSource(shellBridge), { receive });

  return () => {
    connected.dispose();
  };
}

/**
 * The router this session's output arrives on, or `null` when the preload failed.
 *
 * Module scope rather than inside the block below because the panel needs it as a
 * prop, and the panel is a component: passing it down from a block-scoped local
 * would make the sink's registration depend on render order. `null` rather than
 * `undefined` so the panel's `router` prop stays a value a host may omit.
 */
const terminalRouter: TerminalRouter | null =
  shellBridge === undefined
    ? null
    : createTerminalRouter({
        ack: (ack) => {
          void shellBridge
            .invoke(BRIDGE_CHANNEL_NAMES.terminalAck, ack)
            .catch((error: unknown) => console.error("terminal ack failed", error));
        },
        // Kept because the router calls it whenever a slice is dropped for a terminal
        // that has no sink. Forwarding it to the same notice surface means a future
        // producer of this callback needs no second wiring; today nothing calls
        // `router.notice()`, so this arm is a seam rather than a live path.
        onNotice: (notice) => notices.publish(notice),
      });

if (shellBridge !== undefined && terminalRouter !== null) {
  createRendererBridge({
    bridge: shellBridge,
    boot: boot.bridge,
    terminal: terminalRouter,
    onNotice: (notice) => notices.publish(notice),
    onReadyError: (error) => console.error("bridge ready failed", error),
    onAccepted: () => engineReady.setBridgeAccepted(),
    // The live half. Without this the frames were parsed and dropped into
    // `onContentUpdate?.(undefined)`: the page showed an answer that stopped
    // mid-sentence, which is the one failure this frame type exists to prevent.
    onContentUpdate: (body) => liveFeed.apply(body),
    // The answers to the session requests submitted below: the guard is what
    // tells one selector's frames from another's, and reading it here is what
    // keeps the page from having to know the frame vocabulary. Two selectors
    // arrive here, so each store keeps the frames it asked for.
    onSessionView: (payload) => {
      approvals.receive(payload);
      queueCount.receive(payload);
      // A `session.result` rather than a `session.view`: the subagent reading is
      // pulled (see `subagents.ts`), and this is the arm its answers arrive on.
      subagents.receive(payload);
    },
    onLayoutSnapshot: (body: LayoutSnapshotBody) => {
      const doc = body.items[0];

      if (doc !== undefined) publishLayout(doc, body.revision);
    },
  });
}

// Every terminal tab reads the same transport. Installed before the first render
// so the page definition never sees a half-wired shell.
wireTerminalPage({
  send,
  router: terminalRouter,
  subscribe: subscribeToFrames,
  isReady: engineReady.get,
  subscribeReady: engineReady.subscribe,
});

frameRegistry.register(terminalPage);

/**
 * Show the runtime error page when the engine could not start, and keep watching
 * readiness for as long as the engine is not up.
 *
 * The failed push can arrive before this component mounts; the status request on
 * mount covers that race. The reverse (a failure arriving twice) is harmless:
 * setting the same failure again renders the same page.
 *
 * The watch is deliberately not one-shot. A failure leaves the runtime restartable
 * from the failure page itself -- another directory, another engine, the bundled
 * one -- so the watch stays alive while the runtime is not ready and asks again;
 * only a ready answer ends it. Ending it on a failure is what made a successful
 * restart invisible: the frame returned, but nothing re-read the status, so the
 * terminal never auto-started, the conversation pair was never published, and a
 * reload was the only way to notice the engine.
 *
 * @param props the routed children
 * @returns the error page, or the children
 */
function RuntimeGate({ children }: { children: ReactElement }): ReactElement {
  const { failure, notice } = useSyncExternalStore(runtimeGate.subscribe, runtimeGate.get);

  useEffect(() => {
    const bridge = window.haruyuki;

    if (bridge === undefined) return;

    let stopped = false;
    let pending: ReturnType<typeof setTimeout> | undefined;
    let asking = false;

    /** Ask the status channel once, then let the gate decide about another ask. */
    const ask = (): void => {
      if (stopped || asking) return;

      asking = true;

      void bridge
        .invoke(RUNTIME_STATUS_CHANNEL)
        .then((value) => {
          asking = false;

          if (stopped) return;
          if (runtimeGate.applyStatus(value as RuntimeStatus | undefined)) schedule();
        })
        .catch(() => {
          // The status handler is registered after the full tree check; the
          // first invocation can therefore race it. Retry until it exists.
          asking = false;

          if (!stopped) schedule();
        });
    };

    /**
     * Ask again in a moment.
     *
     * A pending ask wins: one watch is enough, and a second timer per failure push
     * would double the poll rate for as long as the runtime stayed down.
     */
    const schedule = (): void => {
      if (stopped || pending !== undefined) return;

      pending = setTimeout(() => {
        pending = undefined;
        ask();
      }, 1_000);
    };

    const off = bridge.on(RUNTIME_FAILED_CHANNEL, (payload) => {
      const next = asRuntimeFailure(payload);

      if (next === null) return;

      runtimeGate.setFailure(next);
      // A failure can arrive after the watch had settled on ready, because a
      // restart from a running window is a fresh start: the failure page's answer
      // is another restart, and the watch has to be running to notice it succeed.
      schedule();
    });

    ask();

    return () => {
      stopped = true;
      off();

      if (pending !== undefined) clearTimeout(pending);
    };
  }, []);

  if (failure !== null) return <RuntimeFailureView failure={failure} setFailure={showFailure} />;

  return (
    <>
      {notice !== null ? (
        <p role="status" style={{ margin: "8px 16px" }}>
          {notice}
        </p>
      ) : null}
      {children}
    </>
  );
}

/** The error page with its four channel-backed actions. */
function RuntimeFailureView({
  failure,
  setFailure,
}: {
  failure: RuntimeFailure;
  setFailure: (failure: RuntimeFailure | null) => void;
}): ReactElement {
  // A home another process owns has a different answer set, so it gets its own
  // screen: "pick an engine folder" would relaunch into the same refusal, and the
  // user must not read this as a crash of the shell that is right in front of
  // them.
  if (failure.kind === "home-in-use") {
    return (
      <HomeConflictPage
        {...(failure.homeDir === undefined ? {} : { homeDir: failure.homeDir })}
        onChoose={() => {
          void chooseRuntimeHome(setFailure);
        }}
        onQuit={quitApplication}
      />
    );
  }

  return (
    <RuntimeErrorPage
      failure={failure}
      onPick={() => {
        void pickRuntimeEngine(setFailure);
      }}
      onUseBundled={() => {
        void resetRuntimeEngine(setFailure);
      }}
      onOpenLog={async () => {
        const bridge = window.haruyuki;

        if (bridge === undefined) return { ok: false, detail: "The bridge is unavailable." };

        const result = await bridge.invoke(RUNTIME_LOG_CHANNEL);

        return isRuntimeLogResult(result)
          ? result
          : { ok: false, detail: "The log channel returned an unexpected response." };
      }}
    />
  );
}

/**
 * Pick a directory for the engine's state and clear the page only when the
 * engine actually restarted.
 *
 * A dismissed dialog leaves the screen exactly as it was: the directory at stake
 * has not changed, so the sentence on screen is still true.
 *
 * @param setFailure clears or replaces the failure the gate renders
 */
async function chooseRuntimeHome(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_PICK_CHANNEL, {
    target: "home",
  })) as RuntimePickResult | undefined;

  if (result === undefined) return;

  if (result.ok) {
    setFailure(null);
    return;
  }

  if (result.canceled === true) return;

  setFailure({
    kind: result.failureKind,
    detail: result.detail ?? "The engine could not be started in that directory.",
    ...(result.homeDir === undefined ? {} : { homeDir: result.homeDir }),
  });
}

/**
 * Quit through the diagnostics exit handler.
 *
 * The handler is main's own `app.quit()`, which runs the ordinary quit path
 * (settings flush, log drain, the quit supervisor). The page has nothing to
 * unwind first: the refused start left no engine behind.
 */
function quitApplication(): void {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  void bridge.invoke(DIAGNOSTICS_CHANNELS.quit).catch(() => undefined);
}

/** Pick a directory and clear the page only when the engine actually restarted. */
async function pickRuntimeEngine(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_PICK_CHANNEL)) as RuntimePickResult | undefined;

  if (result?.ok === true) {
    setFailure(null);
    return;
  }

  if (result !== undefined && result.ok === false) {
    setFailure({
      kind: result.failureKind,
      detail: result.detail ?? "The selected engine could not be used.",
    });
  }
}

/** Clear the external pick and return to the bundled engine. */
async function resetRuntimeEngine(
  setFailure: (failure: RuntimeFailure | null) => void,
): Promise<void> {
  const bridge = window.haruyuki;

  if (bridge === undefined) return;

  const result = (await bridge.invoke(RUNTIME_RESET_CHANNEL)) as RuntimeResetResult | undefined;

  if (result?.ok === true) {
    setFailure(null);
    return;
  }

  setFailure({
    kind: "start-failed",
    detail: result?.detail ?? "The bundled engine could not be started.",
  });
}

/** Validate a pushed failure instead of trusting a channel payload. */
/**
 * Hand the conversation feed the pair that is known right now.
 *
 * It sits inside `RuntimeGate`, next to the frame it wraps, because the pair is
 * published only after the status arrives: subscribing here re-renders the feed and
 * not the frame. The boot URL's pair is the starting value, so a window created after
 * the runtime already resolved the pair paints history on its first page instead of
 * waiting for a status round-trip for a fact the URL carried.
 *
 * @param props the subtree that may read history
 * @returns the feed provider
 */
function ConversationFeedBoundary({ children }: { children: ReactNode }): ReactElement {
  const live = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );

  const resolved = live === undefined ? boot.identity : live;

  return (
    <ConversationFeedHost bridge={shellBridge ?? null} identity={resolved}>
      {/* Inside the feed, so both read the same resolved identity: a page whose
          history shows one conversation and whose sends go to another would be
          reading its own answer. The approval set is scoped by the agent, and
          the queue count by the conversation. */}
      <ApprovalsHost store={approvals} agentId={resolved?.agentId ?? null}>
        <QueueCountHost store={queueCount} conversationId={resolved?.conversationId ?? null}>
          <ConversationTransportHost
            bridge={shellBridge ?? null}
            conversationId={resolved?.conversationId ?? null}
          >
            {/* The live half, inside both, so a frame and a send agree about
                which conversation the page is showing. The session facts sit
                inside it for the same reason and one of their own: the turn-end
                edge they re-read on is the live feed's own `streaming` flag. */}
            <LiveFeedBoundary live={liveFeed}>
              <SessionFactsHost
                bridge={shellBridge ?? null}
                subagents={subagents}
                topics={topics}
                agentId={resolved?.agentId ?? null}
                conversationId={resolved?.conversationId ?? null}
              >
                {children}
              </SessionFactsHost>
            </LiveFeedBoundary>
          </ConversationTransportHost>
        </QueueCountHost>
      </ApprovalsHost>
    </ConversationFeedHost>
  );
}

/**
 * Provide the live conversation to the page.
 *
 * A boundary rather than a value threaded through props: the page reads it with a
 * hook, and the frames arrive on a store the composition root owns, so the two
 * have no component in common to pass it through.
 *
 * @param props the store and the subtree
 * @returns the provider element
 */
function LiveFeedBoundary({
  live,
  children,
}: {
  readonly live: ReturnType<typeof createLiveFeedStore>;
  readonly children: ReactNode;
}): ReactElement {
  const snapshot = useSyncExternalStore(live.subscribe, live.getSnapshot);

  const value = useMemo<LiveFeedValue>(
    () => ({
      blocks: snapshot.blocks,
      streaming: snapshot.streaming,
      late: snapshot.late,
      apply: (body: ContentUpdateBody) => live.apply(body),
      reset: () => live.reset(),
    }),
    [live, snapshot],
  );

  return <LiveFeedProvider value={value}>{children}</LiveFeedProvider>;
}

/**
 * The mounted shell.
 *
 * Three routes: the sample page proves the component library renders inside the
 * sandbox, the diagnostics panel is the first real surface, and the crash page is
 * what main reloads the window into when a process dies. All sit under the same
 * providers so a route cannot quietly opt out of the theme or the catalogue.
 *
 * The crash route also mounts the panel hidden: its export button sends `open` on the
 * same channel the menu uses, so the panel has to be listening before the user clicks.
 *
 * @returns the routed page inside its providers
 */
function Shell(): ReactElement {
  const [locale] = useState(boot.locale);
  const layout = useSyncExternalStore(subscribeLayout, () => layoutView);

  useEffect(() => {
    if (shellBridge === undefined) return;

    void shellBridge
      .invoke(BRIDGE_CHANNEL_NAMES.layoutState)
      .then((value) => {
        const state = value as LayoutState | undefined;

        if (state !== undefined && state.doc !== undefined)
          publishLayout(state.doc, state.revision);
      })
      .catch((error: unknown) => console.error("layout state failed", error));
  }, []);

  const saveLayout = (doc: LayoutDoc): void => {
    if (shellBridge === undefined) return;

    void shellBridge
      .invoke(BRIDGE_CHANNEL_NAMES.layoutSave, {
        baseRevision: layoutView.revision,
        doc,
      })
      .then((value) => {
        const ack = value as { ok?: boolean; revision?: number } | undefined;

        if (ack?.ok === true && typeof ack.revision === "number") {
          // Keep the document identity: only the revision moved, so the frame
          // must not re-apply its own save.
          publishLayout(layoutView.doc, ack.revision);
        }
      })
      .catch((error: unknown) => console.error("layout save failed", error));
  };

  // The document's own `lang` follows the resolved locale: a screen reader picks its
  // voice from this attribute, and a page that says `en` while showing Chinese is read
  // aloud in the wrong language.
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  return (
    <LocaleProvider locale={locale}>
      <ErrorBoundary
        fallback={(error, reset) => <RendererErrorPage error={error} onRetry={reset} />}
      >
        <RuntimeGate>
          {boot.crash !== null ? (
            <>
              <CrashPage />
              <DiagnosticsPanel initialOpen={false} />
            </>
          ) : boot.panel === "diagnostics" ? (
            <>
              <DiagnosticsPanel initialOpen />
              {/*
               * The command sample shares the diagnostics route because it is a
               * direct-load surface: it exercises the one shape the terminal page
               * does not (a request/response capability whose answer is rendered).
               */}
              <CommandSample />
            </>
          ) : (
            <>
              {/*
               * The feed wraps the frame, not the whole window: history belongs to
               * the pages inside the frame, and the diagnostics and crash routes do
               * not read it. The pair comes from the runtime -- the boot URL when the
               * window was created after it was known, the status channel when the
               * engine became ready while this window was already open -- and when
               * there is none the publisher says `unavailable` and the page says so
               * instead of asking about a conversation nobody named.
               */}
              <ConversationFeedBoundary>
                <div style={{ display: "flex", flexDirection: "column", height: "100vh" }}>
                  <TopBar
                    hasSettings={frameRegistry.get("settings") !== undefined}
                    hasUpdates={false}
                    onExportDiagnostics={() => {
                      if (shellBridge === undefined) return;

                      void shellBridge
                        .invoke(DIAGNOSTICS_CHANNELS.export, {
                          kind: "open",
                          sessionAvailable: false,
                        })
                        .catch((error: unknown) => console.error("diagnostics open failed", error));
                    }}
                    onResetLayout={() => {
                      publishLayout(DEFAULT_LAYOUT, layoutView.revision);
                      saveLayout(DEFAULT_LAYOUT);
                    }}
                  />
                  <AppFrame
                    registry={frameRegistry}
                    doc={layout.doc}
                    revision={layout.revision}
                    onLayoutChange={saveLayout}
                  />
                </div>
              </ConversationFeedBoundary>
              {/*
               * Mounted hidden on the default route so the menu's `open` message has a
               * listener without reloading the page. The panel renders nothing until
               * that message arrives (`initialOpen` is false).
               */}
              <DiagnosticsPanel initialOpen={false} />
            </>
          )}
        </RuntimeGate>
      </ErrorBoundary>
    </LocaleProvider>
  );
}

createRoot(container).render(
  <StrictMode>
    {/*
     * The display preferences wrap every route: the theme and density the boot URL
     * resolved are the first paint, and this provider is what keeps a change from
     * one of the pages -- the gallery's switches -- applied to the document and
     * written to the preferences file. A route that mounted outside it would offer
     * controls that throw rather than switch.
     */}
    <DisplayPrefsHost
      bridge={shellBridge ?? null}
      initial={{ theme: boot.theme, fontScale: boot.fontScale }}
    >
      <Shell />
    </DisplayPrefsHost>
  </StrictMode>,
);
