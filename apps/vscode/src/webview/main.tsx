/**
 * The webview entry: the React application that runs inside the panel.
 *
 * This module mounts and nothing else. It has no `require`, no `process` and no
 * Node builtins, because it is served into a VS Code webview and runs in a
 * browser context: the only things it can reach are the DOM and whatever the
 * shared UI package hands it. Talking to the extension host is therefore not
 * here -- a bridge module owns that seam -- and this file only decides which
 * tree is drawn over a document it keeps in memory.
 *
 * The panel draws one page and no frame
 *
 *   The editor is the dock: a panel is a tab in VS Code's own tab strip, with the
 *   editor's split, drag and layout memory. Rendering a dock inside that would
 *   ask the user to learn two drag semantics for one workspace and would make the
 *   panel re-implement what the editor already does, so the frame -- and the
 *   layout document the frame reads -- is gone. What remains is the shared page
 *   body, drawn straight into the panel through `page-host.tsx`.
 *
 * The provider order follows the desktop shell (`LocaleProvider` outermost) so
 * the two shells render the same shared pages under the same contexts. The
 * display and conversation providers are the seams the earlier wiring proved;
 * they are kept exactly as they were, because replacing a frame must not also
 * change where a page's theme or history comes from.
 */

import {
  StrictMode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";

import {
  Banner,
  Button,
  ConversationFeedProvider,
  DisplayPrefsProvider,
  LiveFeedProvider,
  LocaleProvider,
  RenderMathProvider,
  useT,
  type ConversationFeedValue,
  type DisplayPrefs,
  type LiveFeedValue,
  type RenderMathReading,
} from "@haruyuki/ui";

// Before the page's own stylesheet, so the shell's fill rules are in place for
// the first layout the page measures. See the file for why a webview needs them.
import "./shell.css";

import { applyElementLocale } from "../shared/i18n.js";
import { openPageRequestMessage } from "../shared/page-messages.js";
import { createRegistry } from "./registry.js";
import { PageHost, resolvePageId, resolvePageParams } from "./page-host.js";
import { readPersistedState, webviewApi, writePersistedState } from "./bridge.js";
import {
  createRestoreIdentityStore,
  createRestoreRecovery,
  panelRestoreStateOf,
  restoreContextOf,
  type RestoreIdentityStore,
  type RestoreRefusalReason,
} from "./restore-state.js";
import { PanelApprovalsHost } from "./approvals-host.js";
import { PanelContextReadingHost } from "./context-page-host.js";
import { PanelQueueCountHost } from "./queue-count-host.js";
import { PanelTransportHost } from "./panel-transport-host.js";
import { createPanelLiveFeed, type PanelLiveFeedStore } from "./panel-live-feed.js";
import { SystemReminderShell } from "./conversation-reminders.js";
import { createSessionViews } from "./session-views.js";
import { createModCommandsView } from "./mod-commands-view.js";
import { createSkillsStateView, type SkillsStateView } from "./skills-state-view.js";
import { createPanelUsage } from "./usage-view.js";
import { applyShellTheme } from "./theme.js";
import { ShellFault } from "./errors/ShellFault.js";
import {
  sendShellFaultAction,
  useBridgeNotice,
  useDisplayPrefsState,
  useRenderMathReading,
  useShellFault,
  webviewTransport,
  type ConversationFeedState,
  type WebviewTransport,
} from "./transport.js";

/**
 * The locale this panel renders in comes from the document.
 *
 * The extension host writes the editor's language tag onto the document root
 * when it produces the HTML, which is the one moment the panel's language is
 * decided: a panel reload is produced from the same place, so there is nothing
 * to poll and no message to keep in sync. Resolution and the `lang` mirror live
 * in `../shared/i18n.js`, shared with the host side so both spell a locale the
 * same way.
 */

/** The id the HTML template has to provide, and the only thing it provides. */
export const WEBVIEW_ROOT_ID = "root";

/** One row for the recovery notice's two buttons, under its message. */
const RESTORE_ACTIONS_STYLE = {
  display: "flex",
  gap: "8px",
  marginTop: "8px",
} as const;

function restoreNotice(reason: RestoreRefusalReason | null, t: ReturnType<typeof useT>): string {
  switch (reason) {
    case "engine":
    case "disconnected":
      return t("page.workspace.restore.connection");
    case "missing":
      return t("page.workspace.restore.missing");
    case "hidden":
      return t("page.workspace.restore.hidden");
    case "home":
      return t("page.workspace.restore.home");
    default:
      return t("page.workspace.restore.unknown");
  }
}

/**
 * Paint a pair on the document and keep it there.
 *
 * The theme binding is the module that owns the document's theme, and asking it
 * again hands back the binding already installed for this document: no second
 * observer and no second stylesheet. What this adds is the decision the binding
 * cannot make on its own -- that a pair a page's control produced is the user's
 * and outranks whatever combination the editor's `body` class implies.
 *
 * @param prefs the pair to show
 */
function paintDisplayPrefs(prefs: DisplayPrefs): void {
  applyShellTheme().show(prefs);
}

/** Props of {@link DisplayPrefsShell}. */
export interface DisplayPrefsShellProps {
  /**
   * The session this shell talks through.
   *
   * A prop rather than the shared singleton so a test can mount this one seam
   * over a transport of its own; the entry passes the shared session.
   */
  readonly session: WebviewTransport;
  /** The subtree whose display controls read and change the pair. */
  readonly children: ReactNode;
}

/** Props of {@link RenderMathShell}. */
export interface RenderMathShellProps {
  /**
   * The session this shell talks through.
   *
   * A prop rather than the shared singleton so a test can mount this one seam
   * over a transport of its own, exactly like the display pair next door.
   */
  readonly session: WebviewTransport;
  /** The subtree whose pages may read the formula switch. */
  readonly children: ReactNode;
}

/**
 * Provide the formula switch to the pages in the panel.
 *
 * The host owns the value: this shell asks for it once on mount and binds the one
 * verb a page has. A page outside this provider still renders -- the shared hook
 * falls back to the build default rather than throwing, because "drawn outside a
 * shell that stores the preference" is a state the page draws, not a defect.
 *
 * The ask on mount is what keeps the first frame honest. The host also publishes
 * on every announcement, but a document can paint before that answer arrives, and
 * it would then show the default until something unrelated moved.
 *
 * @param props the session and the subtree
 * @returns the provider the page is drawn inside
 */
export function RenderMathShell({ session, children }: RenderMathShellProps): ReactElement {
  const reading = useRenderMathReading(session);

  const onChange = useCallback(
    (next: boolean) => {
      session.renderMath.choose(next);
    },
    [session],
  );

  useEffect(() => {
    session.renderMath.request();
  }, [session]);

  // A new object only when the reading moved: the provider hands its value to
  // every page that reads it, and a fresh identity per render would re-render the
  // conversation page for unrelated frames.
  const value = useMemo<RenderMathReading>(
    () => ({ render: reading.render, known: reading.known, failure: reading.failure, onChange }),
    [reading, onChange],
  );

  return <RenderMathProvider value={value}>{children}</RenderMathProvider>;
}

/**
 * Provide the display preference to the pages in the panel.
 *
 * The pair is controlled because the shell is where "apply it" and "remember it"
 * live: a change is painted before it is posted, so the user's next frame is
 * theirs even when the host is slow, and a pair that arrives from the host is
 * painted the same way, because it is a choice made in an earlier session.
 *
 * @param props the session and the subtree
 * @returns the provider the page is drawn inside
 */
export function DisplayPrefsShell({ session, children }: DisplayPrefsShellProps): ReactElement {
  const prefs = useDisplayPrefsState(session);

  const onChange = useCallback(
    (next: DisplayPrefs) => {
      // The document first: a failed or slow write must not be able to take the
      // visible pair back with it.
      paintDisplayPrefs(next);
      session.displayPrefs.choose(next);
    },
    [session],
  );

  useEffect(() => {
    // A published pair is painted here rather than by the provider: the provider
    // hands its value to React, and this has to reach the document. Painting
    // twice for one click is deliberate and harmless -- the notification runs
    // after the explicit paint above and the same attributes are written again.
    return session.displayPrefs.subscribe(paintDisplayPrefs);
  }, [session]);

  useEffect(() => {
    // The host publishes the remembered pair as soon as the panel announces
    // itself, which can be before this component's effects run. Relying on the
    // subscription alone then leaves the document in the editor's own theme
    // while the controls already say otherwise -- a light gallery drawn on a
    // dark surface, or the reverse. Painting the value React holds closes that
    // gap whichever order the two arrive in.
    paintDisplayPrefs(prefs);
  }, [prefs]);

  return (
    <DisplayPrefsProvider theme={prefs.theme} fontScale={prefs.fontScale} onChange={onChange}>
      {children}
    </DisplayPrefsProvider>
  );
}

/** Props of {@link ConversationFeedShell}. */
export interface ConversationFeedShellProps {
  /**
   * The session this shell talks through.
   *
   * A prop rather than the shared singleton so a test can mount this seam over a
   * transport of its own; the entry passes the shared session.
   */
  readonly session: WebviewTransport;
  /** The subtree whose pages may read the conversation feed. */
  readonly children: ReactNode;
}

/**
 * Provide the conversation history to the page in the panel.
 *
 * The host owns the state: this shell only hands on what the store says and binds
 * the one verb a page has -- asking for the older page, which the store tracks as
 * a pending request. A page outside this provider still renders: the page layer's
 * hook falls back to an explicit unavailable feed rather than throwing, because
 * "this build cannot load a conversation" is a state the page draws.
 *
 * @param props the session and the subtree
 * @returns the provider the page is drawn inside
 */
export function ConversationFeedShell({
  session,
  children,
}: ConversationFeedShellProps): ReactElement {
  const store = session.conversation;
  const state = useSyncExternalStore<ConversationFeedState>(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );

  const loadOlder = useCallback((): Promise<void> => store.loadOlder(), [store]);
  const reload = useCallback((): Promise<void> => store.reload(), [store]);

  // A new value object only when the state or a verb moved: the provider hands
  // its value straight to every page that reads it, so a fresh object per render
  // would re-render the conversation page for unrelated frames.
  const value = useMemo<ConversationFeedValue>(
    () => ({ ...state, loadOlder, reload }),
    [state, loadOlder, reload],
  );

  return <ConversationFeedProvider value={value}>{children}</ConversationFeedProvider>;
}

/** What the tree needs from the document it is drawn into. */
export interface WebviewAppProps {
  /**
   * The document's language tag.
   *
   * The raw tag the host wrote (`zh-cn`) or the resolved locale the mount
   * mirrored onto it (`zh-CN`); resolution is idempotent, so the provider may
   * be handed either and both sides still read one table.
   */
  readonly locale: string;
  /**
   * The page to draw.
   *
   * Optional because a caller that only wants "the panel's page" should not have
   * to know the default; {@link resolvePageId} answers it when absent.
   */
  readonly pageId?: string;
  /**
   * The restore session the mount built.
   *
   * Optional because the tree still draws without one: a caller that renders this
   * component directly gets a session for the document it is over, while
   * {@link mountWebview} passes the one its own message listener feeds.
   */
  readonly restore?: RestoreIdentityStore;
  /**
   * The skill reading the mount built.
   *
   * Optional for the same reason as {@link WebviewAppProps.restore}: a caller
   * that renders this component directly gets a store of its own, while
   * {@link mountWebview} passes the one its early message listener feeds. That
   * listener is what keeps a state the host posts in answer to the document's
   * first announcement from landing before anything reads the channel.
   */
  readonly skills?: SkillsStateView;
}

/**
 * Point the editor tab's title at the page's override.
 *
 * `document.title` is the only title a webview can set on its own, and in a panel
 * it is not what the user reads: VS Code shows `panel.title`, which belongs to
 * the extension side. Until that side carries the verb, writing it here keeps the
 * value observable (a test, a detached document) and leaves the tab label to the
 * host instead of pretending a webview can rename it.
 *
 * @param title the title the page asked for
 */
function applyDocumentTitle(title: string): void {
  if (globalThis.document !== undefined) {
    globalThis.document.title = title;
  }
}

/**
 * Provide the live conversation to the panel's pages.
 *
 * A boundary rather than a value threaded through props: a page reads it with a
 * hook, and the frames arrive on a store this composition root owns, so the two
 * have no component in common to pass it through.
 *
 * @param props the store and the subtree
 * @returns the provider element
 */
function PanelLiveBoundary({
  live,
  children,
}: {
  readonly live: PanelLiveFeedStore;
  readonly children: ReactNode;
}): ReactElement {
  const snapshot = useSyncExternalStore(live.subscribe, live.getSnapshot);

  const value = useMemo<LiveFeedValue>(
    () => ({
      blocks: snapshot.blocks,
      streaming: snapshot.streaming,
      late: snapshot.late,
      // Nothing writes back through this store: a panel page never applies a
      // frame it produced, and a no-op keeps the hook's shape honest.
      apply: () => undefined,
      reset: () => live.reset(),
    }),
    [live, snapshot],
  );

  return <LiveFeedProvider value={value}>{children}</LiveFeedProvider>;
}

/**
 * Ask the extension host for another page.
 *
 * The panel draws one page in one editor tab, so "open a page" is a new tab, and
 * only the extension side can create one. The request therefore leaves as a
 * message and the host answers it by running the page command its palette and
 * its sidebar row already use -- so a page's own navigation and a click in the
 * editor reach the same opener instead of two that could disagree about which
 * pages exist.
 *
 * It leaves through the handle the transport acquired, not a second one: a
 * webview may acquire exactly one, and the second acquisition is the one that
 * throws.
 *
 * @param pageId the page the page asked for
 * @param params the params it asked for, when it named any
 */
function postOpenPageRequest(pageId: string, params: Record<string, unknown> | undefined): void {
  const handle = webviewApi();

  if (handle === null) return;

  try {
    handle.postMessage(openPageRequestMessage(pageId, params));
  } catch {
    // A disposed panel refuses the message. The tab it belonged to is gone, so
    // there is nothing left for the request to open into.
  }
}

/**
 * The panel instance this document belongs to.
 *
 * A document that names one keeps it, so a reload of the same panel is the same
 * instance; a document that names none gets a fresh id, because two panels
 * showing the same page are still two instances and the id must not be the page.
 *
 * @returns the instance id for this document
 */
function panelInstanceId(): string {
  const named = new URLSearchParams(globalThis.location?.search ?? "").get("id");

  if (named !== null && named !== "") return named;

  return globalThis.crypto?.randomUUID?.() ?? `panel-${String(Date.now())}`;
}

/**
 * The panel: one page, wired to the session.
 *
 * @param props the document's locale tag and, optionally, which page to draw
 * @returns the page inside its providers
 */
export function WebviewApp({ locale, pageId, restore, skills }: WebviewAppProps): ReactElement {
  const banner = useBridgeNotice();
  const fault = useShellFault();
  const registry = createRegistry();
  const page = pageId ?? resolvePageId();
  const t = useT();

  // The params the host wrote on the document. Read once, because they are the
  // document's own: a panel that changed them would be a reload, and this page
  // was mounted from the HTML that carried them.
  const params = useMemo(() => resolvePageParams(), []);

  // The restore session for a tree mounted without one. The mount normally
  // builds it next to the listener that feeds it; this keeps a direct mount
  // honest, and the two sessions are interchangeable because both are built
  // from the same document facts.
  const localRestore = useMemo(
    () =>
      createRestoreIdentityStore({
        context: restoreContextOf(page, params, panelInstanceId()),
        saved: readPersistedState(),
        persist: writePersistedState,
      }),
    [page, params],
  );
  const restoreSession = restore ?? localRestore;
  const restoreState = useSyncExternalStore(
    restoreSession.subscribe,
    restoreSession.getSnapshot,
    restoreSession.getSnapshot,
  );

  /**
   * Ask the host for another page.
   *
   * Stable, because the page receives it as one of its verbs and a new function
   * per render would be a new prop every frame.
   */
  const openPage = useCallback((nextPageId: string, nextParams?: Record<string, unknown>): void => {
    postOpenPageRequest(nextPageId, nextParams);
  }, []);

  // One session for the whole panel, not one per provider: two calls would build
  // two listeners over the same channel, and the second would overwrite the
  // first's identity with whatever it saw next.
  // The live conversation, fed by the frames the host forwards.
  //
  // The reader is a function rather than a value because the identity arrives
  // after the first frame can; a store that captured it once would answer for
  // the wrong conversation for the rest of the session. `session` is read at
  // frame time through a ref for the same reason, and because the transport is
  // built after the store that its own `onFrame` writes into.
  const session = useRef<WebviewTransport | null>(null);

  // One store for the life of the panel. Built inline it was a different instance
  // every render, so each render subscribed a fresh store to the same frames and
  // the merge applied every update twice -- the answer arrived with its words
  // doubled ("HelloHello there there").
  const liveFeed = useMemo(
    () =>
      createPanelLiveFeed(() => session.current?.conversation.identity()?.conversationId ?? null),
    [],
  );

  const transport = webviewTransport();

  // The two recovery buttons a refused restore offers, sharing one send guard.
  // The actions are names the host already handles; this side never builds a
  // command. `refused` is read through a ref so a press after the notice went
  // away sends nothing rather than reaching the previous tab's failure.
  const restoreRef = useRef(restoreState);

  restoreRef.current = restoreState;

  const recovery = useMemo(
    () =>
      createRestoreRecovery({
        // Also require a bridge that can still speak: a panel whose handshake was
        // refused has no host to recover into, and its own notice explains why.
        available: () =>
          restoreRef.current.refused && transport.bridge.snapshot().state !== "rejected",
        // The notice offers only the actions the host named for this refusal.
        allows: (action) => restoreRef.current.actions.includes(action),
        post: (message) => {
          transport.bridge.sendAction(message.action);
        },
      }),
    [transport],
  );

  // One subscription per panel, for the same reason the live feed is one: the
  // store it writes into is what every frame from the core is applied to, and a
  // second instance would fold the same frames twice.
  const sessionViews = useMemo(() => {
    const panelId = new URLSearchParams(globalThis.location?.search ?? "").get("id");
    return createSessionViews(undefined, panelId ?? globalThis.crypto?.randomUUID?.());
  }, []);

  // The runtime's declared mod commands: one subscription per document, named so
  // a second document's answers cannot be applied here. It is its own store
  // because it has its own selector, instance id and connection epoch.
  const modCommands = useMemo(() => {
    const panelId = new URLSearchParams(globalThis.location?.search ?? "").get("id");
    return createModCommandsView({ namespace: panelId ?? globalThis.crypto?.randomUUID?.() });
  }, []);

  // The runtime's declared skills: one store per document, reading the one
  // message family the host posts for this panel's binding. It opens nothing --
  // the host is the only subscriber -- so it is built here to be released with
  // the document, not to hold a second subscription. The mount may pass the
  // store its early listener already feeds, so a state posted in answer to the
  // document's first announcement is not offered to a listener that does not
  // exist yet.
  const skillsState = useMemo(() => skills ?? createSkillsStateView(), [skills]);

  // The usage reading the context page draws, one per document. Built here for
  // the same reason as the session views: one frame subscription for the panel,
  // released with it, and one answer for every drawing that asks for it.
  const panelUsage = useMemo(() => createPanelUsage(), []);

  session.current = transport;

  // The binding first, then everything that asks about it. The plan carries the
  // identity the host confirmed -- its message on a restore, or the document's
  // own params on a first open -- so applying it is not a guess. Applying it
  // after a first history request would let that request name no conversation
  // and read the window's instead.
  useEffect(() => {
    const target = restoreState.plan.target;

    if (!restoreState.plan.restored || target === null) return;

    transport.conversation.adoptIdentity({
      kind: "conversation.identity",
      agentId: target.agentId,
      conversationId: target.conversationId,
    });
  }, [restoreState, transport]);

  // The frame subscription belongs to the document, not to the page it draws:
  // released on unmount so a detached panel leaves no listener on the transport.
  useEffect(() => () => panelUsage.dispose(), [panelUsage]);

  // Subscribed after the transport exists and before the first paint, so a frame
  // the host already posted is not lost.
  useEffect(
    () =>
      transport.onFrame((frame) => {
        if (frame.type === "content.update") liveFeed.receive(frame.payload);
        if (frame.type === "session.view" || frame.type === "session.result") {
          sessionViews.receive(frame.payload);
          modCommands.receive(frame.payload);
        }
      }),
    [liveFeed, transport, sessionViews],
  );

  // The tab's own figures, subscribed once the host has named the conversation.
  //
  // Before that the request would name no conversation and the core would answer
  // `SESSION_BAD_PARAMS` -- an error for a question the page had no business
  // asking yet. After it, this is the subscription that makes the tab badge move
  // when a turn finishes in another tab: no `content.update` frame says so,
  // because that frame describes one conversation and the badge is the tab's.
  //
  // Read through the feed's own subscription rather than once per render: the
  // identity arrives as a message, and a value captured before it landed would
  // leave the panel subscribed to nothing for the life of the session.
  const conversationId = useSyncExternalStore(
    transport.conversation.subscribe,
    () => transport.conversation.identity()?.conversationId ?? null,
  );

  /**
   * The agent whose waiting approvals this panel draws.
   *
   * Read from the same identity the conversation id comes from rather than from a
   * second message: the pair is published together, and a panel that took one
   * half from one place and the other from another could scope an answer to the
   * wrong agent.
   */
  const agentId = useSyncExternalStore(
    transport.conversation.subscribe,
    () => transport.conversation.identity()?.agentId ?? null,
  );

  useEffect(() => {
    if (agentId === null || conversationId === null) return;

    // The pair is the subscription's scope: two agents may each call a
    // conversation `default`, and a watch that named the conversation alone
    // would mark the wrong agent's conversation read.
    sessionViews.watch(page, agentId, conversationId, true);

    return () => {
      sessionViews.unwatch(page);
    };
  }, [agentId, conversationId, page, sessionViews]);

  // Whether the conversation's history has answered. A binding is written only
  // after the host confirmed the identity or after this answered: a request that
  // is still in flight is not a confirmed binding.
  const feedStatus = useSyncExternalStore(
    transport.conversation.subscribe,
    () => transport.conversation.getSnapshot().status,
  );

  // Remember the binding only once the host has published it: a control whose
  // answer the host has not accepted must not outlive the document. The session
  // writes the identity the host delivered itself; this path covers a panel that
  // was never told one, once its history has answered and bound the conversation.
  // The settings page never writes a conversation binding.
  useEffect(() => {
    if (agentId === null || conversationId === null) return;
    if (restoreState.authoritative) return;
    if (feedStatus !== "ready" && feedStatus !== "empty") return;

    const plan = restoreState.plan;

    if (plan.pageId === "settings") return;

    const state = panelRestoreStateOf({
      pageId: plan.pageId,
      home: plan.home,
      instanceId: plan.instanceId,
      target: { agentId, conversationId },
    });

    if (state !== null) writePersistedState(state);
  }, [agentId, conversationId, feedStatus, restoreState]);

  // The reload action's advertisement, subscribed the moment the agent is known.
  //
  // The subscription is also the panel telling the child which runtime it shows:
  // the child opens that agent's channel on it, and the first advertisement
  // arrives because of this effect rather than because somebody asked to reload.
  // The pair (agent, subscribe-owner) is what the reply is later matched against.
  useEffect(() => {
    if (agentId === null) return;

    sessionViews.watchReload(page, agentId);

    return () => {
      sessionViews.unwatchReload(page);
    };
  }, [agentId, page, sessionViews]);

  return (
    <LocaleProvider locale={locale}>
      <RenderMathShell session={transport}>
        <DisplayPrefsShell session={transport}>
          {/*
            The fault page and the panel are composed, not substituted. The page is
            rendered either way and its params are never touched here: a fault owns
            the state area and leaves the page in place, so a reconnect finds it
            exactly as it was. That is the difference between this and an error
            screen that replaces the workspace.
          */}
          {fault === undefined ? null : (
            <ShellFault failure={fault} onAction={(action) => sendShellFaultAction(action)} />
          )}
          {/*
            The bridge notice keeps its old meaning: the frame is usable, something
            it was handed was not. Without the frame there is no banner slot, so it
            is drawn above the page rather than inside it -- a notice that replaced
            the page would be a shell that hid the user's content to describe a
            problem.
          */}
          {banner === undefined ? null : (
            <div className="hz-panel-notice">
              <Banner {...banner} />
            </div>
          )}
          {/*
            A restore identity that could not be applied keeps the page on its
            skeleton and offers the two recovery actions the host already answers:
            reconnect this panel, or start a new conversation. The notice never
            replaces the page for the same reason the bridge notice does not: a tab
            that was refused should still be able to show where it is.
          */}
          {restoreState.refused ? (
            <div
              className="hz-panel-notice"
              data-testid="restore-notice"
              data-reason={restoreState.reason ?? undefined}
            >
              <Banner tone="warning" message={restoreNotice(restoreState.reason, t)} />
              <div style={RESTORE_ACTIONS_STYLE}>
                {restoreState.actions.includes("reconnect") ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => recovery.send("reconnect")}
                    data-testid="restore-reconnect"
                  >
                    {t("page.workspace.restore.reconnect")}
                  </Button>
                ) : null}
                {restoreState.actions.includes("newConversation") ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => recovery.send("newConversation")}
                    data-testid="restore-new-conversation"
                  >
                    {t("page.workspace.newConversation")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : null}
          <ConversationFeedShell session={transport}>
            {/*
              No `setTitle` is wired past the document and no `close` disposes a
              panel: both are verbs the extension host owns, and this build answers
              them locally (see `page-host.tsx`). They are passed as nothing rather
              than as empty callbacks so the seam is visible where a later change
              fills it in. `openPage` is wired: a page's request for another page
              leaves as a message and the host answers it with its page command.
            */}
            <PanelTransportHost
              agentId={agentId}
              conversationId={transport.conversation.identity()?.conversationId ?? null}
              sessionViews={sessionViews}
              modCommandsView={modCommands}
              skillsStateView={skillsState}
            >
              {/* The live half, inside both, so a frame and a send agree about
                  which conversation the page is showing. */}
              <PanelLiveBoundary live={liveFeed}>
                {/* Outside the page box, because the set is the agent's rather
                    than one instance's: the same requests are waiting whichever
                    page of that agent is on screen. */}
                <PanelApprovalsHost
                  views={sessionViews}
                  agentId={agentId}
                  conversationId={conversationId}
                  liveFeed={liveFeed}
                >
                  {/* Inside it and outside the page, because the count is the
                      conversation's: the line reports the queue this panel is
                      showing, whichever instance draws it. */}
                  <PanelQueueCountHost views={sessionViews} conversationId={conversationId}>
                    {/* The context page's figures are the conversation's, and only
                        that page reads them: the provider is mounted around the
                        host so a context tab and a conversation tab both render,
                        and only the context body consumes it. */}
                    <PanelContextReadingHost
                      views={sessionViews}
                      conversationId={conversationId}
                      agentId={agentId}
                      usage={panelUsage}
                      params={params}
                      openPage={openPage}
                    >
                      <SystemReminderShell>
                        <PageHost
                          pageId={page}
                          instanceId={page}
                          params={params}
                          registry={registry}
                          onTitle={applyDocumentTitle}
                          onOpenPage={openPage}
                          views={sessionViews}
                          conversationId={conversationId}
                          agentId={agentId}
                          conversation={transport.conversation}
                        />
                      </SystemReminderShell>
                    </PanelContextReadingHost>
                  </PanelQueueCountHost>
                </PanelApprovalsHost>
              </PanelLiveBoundary>
            </PanelTransportHost>
          </ConversationFeedShell>
        </DisplayPrefsShell>
      </RenderMathShell>
    </LocaleProvider>
  );
}

/**
 * Mount the application into a container.
 *
 * The locale is read once, from the document the container belongs to, and the
 * resolved value is mirrored onto `lang` before the tree renders: the attribute
 * has to describe the language the components behind it are drawn in, and the
 * host writes the editor's raw tag rather than a resolved one.
 *
 * @param container the element the tree is drawn into
 * @param options the page to draw, when the caller names one
 * @returns a function that unmounts the tree
 */
export function mountWebview(
  container: HTMLElement,
  options: { readonly pageId?: string } = {},
): () => void {
  const document = container.ownerDocument;
  const locale = applyElementLocale(document.documentElement);
  const pageId = options.pageId ?? resolvePageId(document);
  const params = resolvePageParams(document);

  // The restore session and the skill reading, and the listener that feeds
  // both, exist before the tree mounts: the host posts the identity when it
  // adopts the panel and again in answer to `ready`, and a message with no
  // listener yet would leave the panel on its skeleton forever. The transport
  // attaches its own listener during the first render, which is later than this
  // one, and the host states the skills in the same answer as the identity --
  // so the store that reads them has to be attached here too, or the first
  // frame would be posted into a document that is not reading yet.
  const restore = createRestoreIdentityStore({
    context: restoreContextOf(pageId, params, panelInstanceId()),
    saved: readPersistedState(),
    persist: writePersistedState,
  });
  const skills = createSkillsStateView();
  const view = document.defaultView;
  const onMessage = (event: MessageEvent): void => {
    restore.receive(event.data);
    skills.receive(event.data);
  };

  view?.addEventListener("message", onMessage);

  const root = createRoot(container);

  root.render(
    <StrictMode>
      <WebviewApp locale={locale} pageId={pageId} restore={restore} skills={skills} />
    </StrictMode>,
  );

  return () => {
    view?.removeEventListener("message", onMessage);
    root.unmount();
  };
}

/**
 * Mount into the template's `#root`.
 *
 * A missing container is a broken template rather than a recoverable state: the
 * page would render nothing, and a silent no-op would make that look like a
 * rendering bug instead of a build one.
 */
function bootstrap(): void {
  const container = document.getElementById(WEBVIEW_ROOT_ID);

  if (container === null) {
    throw new Error(`the webview document needs a #${WEBVIEW_ROOT_ID} element`);
  }

  // The theme seam: before the first paint, so the panel never flashes the
  // palette while the editor's already says otherwise.
  applyShellTheme();

  mountWebview(container);
}

bootstrap();
