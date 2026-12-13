import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";
import {
  AppFrame,
  Banner,
  Button,
  EmptyState,
  PageTray,
  SettingsFirstRunSurface,
  WorkspaceTopBar,
  useT,
  type AppFrameProps,
  type PageTrayEntry,
} from "@haruyuki/ui";

import {
  ABOUT_REVEAL_CHANNEL,
  BRIDGE_CHANNEL_NAMES,
  DIAGNOSTICS_CHANNELS,
} from "../shared/bridge.js";
import { AboutPage } from "./about-page.js";
import { useAgentCommandDirectorySinkOwner } from "./agent-command-directory-sink.js";
import { registerAgentCommandNavigation } from "./agent-command-navigation-sink.js";
import { DesktopPageScope, DraftShareBoundary } from "./boundaries.js";
import { shellBridge } from "./boot.js";
import { DEFAULT_LAYOUT } from "./default-layout.js";
import { frameRegistry } from "./frame-registry.js";
import { promoteRailCard } from "./rail-promotion.js";
import { engineReady, runtimeGate } from "./runtime-wiring.js";
import {
  openDomainPage,
  openSearchPage,
  resolveActiveConversationPair,
  type DesktopDomainPageId,
} from "./search-page-open.js";
import { openConversationPage, openSettingsPage } from "./settings-page-host.js";
import {
  activateWorkspaceAgentLayout,
  activeWorkspaceAgentId,
  commitWorkspaceAgentLayout,
  selectWorkspaceAgentLayout,
  stripDerivedConversationParams,
  workspaceAgentLayoutFence,
} from "./stores.js";
import {
  defaultWorkspaceRailLayout,
  STRUCTURE_CARD_ID,
  readWorkspaceRailLayout,
  resetWorkspaceRailLayout,
  writeWorkspaceRailLayout,
} from "./workspace-rail-layout.js";
import {
  createWorkspaceRailDragChannel,
  WorkspaceRail,
  type WorkspaceRailLabels,
} from "./workspace-rails.js";
import { useRailPreferences } from "./workspace-rail-prefs.js";
import { useWorkspaceNavigation } from "./workspace-navigation.js";
import { createWorkspaceConversationListTransport } from "./workspace-conversation-list-state.js";
import { createWorkspaceConversationCommandIo } from "./workspace-conversation-command-io.js";
import {
  readConversationHistory,
  SessionCommandProvider,
  type SessionCommandPorts,
} from "./workspace-session-command-transport.js";
import { WorkspaceAgentSwitcher, type AgentSwitcherCopy } from "./workspace-agent-header.js";
import { WorkspaceMemfsCard } from "./workspace-rail-memfs.js";
import { WorkspaceContextTurnCard } from "./workspace-rail-context-turn.js";
import { filesRailCard } from "./workspace-rail-files.js";
import { concurrencyRailCard } from "./workspace-rail-concurrency.js";
import { WorkspaceOverlays, type WorkspaceOverlay } from "./workspace-overlays.js";
import {
  sameWorkspaceFirstRunStatus,
  type WorkspaceFirstRunStatus,
} from "./workspace-first-run-state.js";
import "./workspace-window.css";

/**
 * One request to bring a conversation into the window.
 *
 * `conversationId` is the whole difference between the two paths. A request that
 * carries one names a conversation that already exists -- the pair an explicit
 * bind returned -- so the window focuses or opens it and never asks the engine
 * to create another. A request without one is the first launch of a workspace or
 * the product's own "new conversation", where the real conversation has to be
 * resolved (and, when none is empty, created) before the first send.
 */
export interface WorkspaceStartRequest {
  /** The engine's id for the agent whose conversation is wanted. */
  readonly agentId: string;
  /** The conversation the bind returned, when this request opens an existing one. */
  readonly conversationId?: string;
}

interface WorkspaceWindowProps {
  readonly doc: LayoutDoc;
  readonly revision: number;
  readonly initialAgentId: string | null;
  readonly startRequest: WorkspaceStartRequest | null;
  readonly save: (doc: LayoutDoc) => Promise<boolean>;
  readonly retrySave: () => Promise<boolean>;
  readonly saveFailed: boolean;
  readonly loadConversations: NonNullable<AppFrameProps["loadConversations"]>;
}

/**
 * The page's ordinary input, as this window looks it up under itself.
 *
 * The composer is the control a reader types into on the page setup opens, and
 * the class is the control's own: the delivered stylesheet draws it. Reaching for
 * a test hook instead would make the window depend on a test's copy of the name
 * rather than on the control the reader sees.
 */
const WORKSPACE_INPUT_SELECTOR = "textarea.hz-composer__input";

/**
 * The info cards the rail can draw, in reading order.
 *
 * The file tree and the concurrent-work card are the two surfaces the rail gained
 * once their pages had real data behind them: a card no page can promote into was
 * a promise the shell did not keep.
 */
const RAIL_INFO_CARD_IDS = ["context", "memory", "files", "concurrency"] as const;

/**
 * Whether a keystroke would land in an element.
 *
 * The same three editable controls the platform provides. Spelled out rather than
 * asked of the element's behaviour so the answer is checkable: a reader who is
 * already typing somewhere keeps the keyboard.
 *
 * @param element the element that currently has the focus
 * @returns whether a keystroke would go into it
 */
function takesTyping(element: Element): boolean {
  const tag = element.tagName.toLowerCase();

  if (tag === "textarea") return true;

  if (tag === "input") {
    const type = (element.getAttribute("type") ?? "text").toLowerCase();

    return type !== "checkbox" && type !== "radio" && type !== "button" && type !== "submit";
  }

  return element.getAttribute("contenteditable") === "true";
}

/**
 * Hand the keyboard to the page's ordinary input, when the moment allows it.
 *
 * Called when the setup overlay leaves because its question was answered rather
 * than dismissed. The dialog owns the focus while it is open, and its own cleanup
 * can only return the keyboard to whatever opened it -- on a first launch that is
 * the document body -- so without this the reader's next keystroke goes nowhere
 * visible until they click the box. A control elsewhere that already accepts
 * typing keeps the focus: the reader chose it, and moving the caret would swallow
 * the next word.
 *
 * @param root the window's own element, so the lookup cannot reach another window
 * @returns whether the input now holds the focus
 */
function focusWorkspaceInput(root: HTMLElement | null): boolean {
  const input = root?.querySelector<HTMLTextAreaElement>(WORKSPACE_INPUT_SELECTOR) ?? null;

  if (input === null || input.disabled || input.readOnly) return false;

  const active = document.activeElement;

  if (active === input) return true;
  if (active !== null && active !== document.body && takesTyping(active)) return false;

  input.focus();

  return document.activeElement === input;
}

function keptTabs(node: LayoutNode): LayoutTab[] {
  if (node.type === "split") return node.children.flatMap(keptTabs);
  return node.tabs.filter(
    (tab) => tab.hidden === true || frameRegistry.get(tab.pageId) === undefined,
  );
}

function resetDocument(doc: LayoutDoc): LayoutDoc {
  const root = DEFAULT_LAYOUT.root;
  if (root.type !== "panel") return DEFAULT_LAYOUT;
  return {
    ...DEFAULT_LAYOUT,
    root: { ...root, tabs: keptTabs(doc.root) },
    extras: resetWorkspaceRailLayout(doc.extras),
  };
}

const DESKTOP_TRAY_ENTRIES: readonly PageTrayEntry[] = [
  { pageId: "terminal", icon: "refresh", key: "page.frame.tray.terminal" },
  { pageId: "context", icon: "info", key: "page.frame.tray.context" },
  { pageId: "search", icon: "search", key: "page.search.title" },
  { pageId: "schedule", icon: "calendar", key: "page.schedule.title" },
  { pageId: "memory", icon: "file", key: "page.memory.title" },
  { pageId: "topics", icon: "link", key: "page.topic.title" },
  { pageId: "dream", icon: "clock", key: "page.dream.title" },
  { pageId: "settings", icon: "settings", key: "page.frame.tray.settings" },
];

type PinnedDomainPageId = Exclude<DesktopDomainPageId, "search">;

function isPinnedDomainPageId(pageId: string): pageId is PinnedDomainPageId {
  return pageId === "schedule" || pageId === "memory" || pageId === "topics" || pageId === "dream";
}

export function WorkspaceWindow(props: WorkspaceWindowProps): ReactElement {
  const t = useT();
  const { doc, revision, startRequest, save, saveFailed, retrySave, loadConversations } = props;
  const ready = useSyncExternalStore(engineReady.subscribe, engineReady.get, engineReady.get);
  const nav = useWorkspaceNavigation(props.initialAgentId, ready);
  const agentId = nav.agentId;
  // The fence this render's frame writes against. It is read as a value, not a
  // ref: a write produced by this frame's instance must be dropped when the
  // window has moved to another agent or home since the frame was rendered.
  const fence = workspaceAgentLayoutFence();
  // The rails are stored against the pair the layout is keyed by: the canonical
  // home token beside the agent id. Reading them through the fence rather than
  // through the header's selection keeps the two surfaces on one key -- two homes
  // can host an agent with the same id, and the rails must follow the layout the
  // reader is actually looking at. The header's agent is the fallback for the
  // first render, before the activation effect has keyed the layout: reading the
  // global value once and then the agent's own would be a second answer for a
  // scope the window is not showing yet.
  const prefs = useRailPreferences(shellBridge, fence.agentId ?? agentId, fence.home);
  /**
   * Store one layout change under the workspace that is active *now*.
   *
   * For the window's own actions (a settings open, a rail change, a reset) the
   * active workspace is the one the action belongs to; the live fence is what
   * commits it. A write produced by a frame instance instead goes through the
   * fence it was rendered under, which is what stops a late frame event from
   * landing in the workspace the reader switched to.
   */
  const saveLayout = (next: LayoutDoc): Promise<boolean> => {
    const applied = commitWorkspaceAgentLayout(next, workspaceAgentLayoutFence());

    // The committed document is the live one: it is what the frame paints, and it
    // may carry a one-shot request a page is answering. The save boundary is the
    // only place that request is dropped, so the file never replays it.
    return applied === null
      ? Promise.resolve(false)
      : save(stripDerivedConversationParams(applied));
  };
  const saveFrameLayout = (next: LayoutDoc): void => {
    const applied = commitWorkspaceAgentLayout(next, fence);

    if (applied !== null) void save(stripDerivedConversationParams(applied));
  };
  // The header's choice moves the frame to that agent's own workspace. The
  // activation is synchronous so the very next render paints the right layout;
  // the controller persists it through the shell's installed save.
  const selectAgent = (nextAgentId: string): void => {
    nav.select(nextAgentId);
    selectWorkspaceAgentLayout(nextAgentId);
  };
  // The agent commands' own switch: a saved profile may name an agent this
  // window is not showing, and the command may not claim a move the frame did
  // not make. The answer is the layout read back after the switch, so "loaded"
  // and "now showing" are the same fact. The action is read at press time, which
  // is why it stays registered for the window's lifetime and follows the current
  // `selectAgent` through a ref rather than being rebuilt on every render.
  const selectAgentRef = useRef(selectAgent);
  selectAgentRef.current = selectAgent;
  useEffect(
    () =>
      registerAgentCommandNavigation((nextAgentId) => {
        selectAgentRef.current(nextAgentId);

        return activeWorkspaceAgentId() === nextAgentId;
      }),
    [],
  );
  // A selection the header did not make -- the first directory read, or a pair
  // the runtime bound -- still has to reach its workspace.
  useEffect(() => {
    if (agentId !== null) activateWorkspaceAgentLayout(agentId);
  }, [agentId]);
  const [dragChannel] = useState(createWorkspaceRailDragChannel);
  const [openOverlay, setOverlay] = useState<"none" | "about" | "command-palette">("none");
  const [memfsRefresh, setMemfsRefresh] = useState(0);
  // Which first-run posture the reader closed, if any. The answer itself, not a
  // boolean: a dismissal is about the posture the reader saw, and "skip setup"
  // must not also hide a read that fails afterwards.
  const [dismissedPosture, setDismissedPosture] = useState<WorkspaceFirstRunStatus | null>(null);
  const [resetFailed, setResetFailed] = useState(false);
  const { workspace } = useSyncExternalStore(runtimeGate.subscribe, runtimeGate.get);

  /** The window's own element, so the input lookup stays inside this window. */
  const root = useRef<HTMLDivElement | null>(null);
  /** Whether the setup dialog was open on the previous render. */
  const wasSetupOpen = useRef(false);
  /**
   * Whether the setup dialog left because its question was answered, and the
   * page's input has not taken the keyboard yet.
   *
   * A flag rather than an action because the input may mount in a later commit:
   * the bind's conversation page is opened by a layout write, and focusing before
   * that page exists would do nothing.
   */
  const refocusPending = useRef(false);

  const { create } = nav;
  const openConversation = (scope: { agentId: string; conversationId: string }) =>
    openConversationPage((next) => void saveLayout(next), scope);
  // The session-command verbs every conversation page in this window may run.
  //
  // The handle is built once and reads the live navigation through a ref: a
  // command typed into a page must act on the workspace the reader is looking at
  // now, not on the render that built the transport. Creating and resume
  // resolution are the rail's own session actions, so the two entries cannot
  // drift into different bookkeeping, and opening is the frame's ordinary
  // navigation rather than a second way to move it.
  const navRef = useRef(nav);
  navRef.current = nav;
  /**
   * The rail repaint a settled agent write asks for.
   *
   * A rename or a pin changes a row this window's switcher is drawing, and the
   * reply that proves it belongs to the pane that asked. The rail is the
   * window's, so the window answers with its own refresh instead of a second
   * directory read composed here; the reading itself still travels in the
   * reply, which is what the pane draws.
   */
  const agentDirectorySink = useCallback(() => {
    navRef.current.refreshAgents();
  }, []);
  useAgentCommandDirectorySinkOwner(agentDirectorySink);
  const openRef = useRef(openConversation);
  openRef.current = openConversation;
  /**
   * The window's own target generation.
   *
   * A number that moves when the workspace on screen moves -- the agent or the
   * engine home -- so a write that answered for the previous target is not applied
   * to the next one. It is this window's local counter, not the wire's epoch: the
   * engine's generation belongs to the connection, while this one answers "is the
   * reader still where they were when the request was made".
   */
  const targetGeneration = useRef(0);
  const targetKey = useRef(`${fence.home ?? ""}\u0000${agentId ?? ""}`);
  const showing = `${fence.home ?? ""}\u0000${agentId ?? ""}`;
  if (targetKey.current !== showing) {
    targetKey.current = showing;
    targetGeneration.current += 1;
  }
  const [sessionCommands] = useState<SessionCommandPorts | null>(() => {
    if (shellBridge === undefined) return null;

    const bridge = shellBridge;
    const listTransport = createWorkspaceConversationListTransport(bridge);

    return {
      // The page decides nothing about the created pair: it hands the outcome
      // back to the runner, which opens it only while the reader is still on the
      // agent it belongs to.
      create: (agentId) => navRef.current.create(agentId, () => undefined),
      // The pane's confirmed owner travels with the request. The transport runs a
      // pinned pane's commands under that pane's own binding, so forwarding it
      // here is what keeps a pinned `/resume` inside its own agent instead of
      // falling back to the workspace the rail shows. The parameter stays optional
      // only until the port type beside this window names it; a closure that
      // dropped it would silently resolve the window's agent again.
      resume: (query: string | null, agentId?: string | null) =>
        navRef.current.resume(query, agentId ?? null),
      open: (target) => openRef.current(target),
      readHistory: (target, before) => readConversationHistory(bridge, target, before),
      currentAgentId: () => navRef.current.agentId,
      // One write handle per pane: it presents the claim that pane's bind was
      // issued, which is the only form the write routes accept. The token is read
      // inside the two closures that need it, so the shared logic and the command
      // binding key never see it.
      conversationIo: (claimToken) =>
        createWorkspaceConversationCommandIo({
          updateConversation: async (request) => {
            const token = claimToken();

            if (token === null)
              throw new Error("this pane has no verified claim for its conversation");

            return bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationUpdate, { ...request, token });
          },
          forkConversation: async (request) => {
            const token = claimToken();

            if (token === null)
              throw new Error("this pane has no verified claim for its conversation");

            return bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationFork, { ...request, token });
          },
          readConversations: (request) => listTransport.readPage(request),
          sendMessage: (request) =>
            bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationSend, {
              text: request.text,
              target: { agentId: request.agentId, conversationId: request.conversationId },
            }),
          currentAgentId: () => navRef.current.agentId,
          generation: () => targetGeneration.current,
        }),
    };
  });
  useEffect(() => {
    if (startRequest === null) return;

    // The bind that produced this request is the window's notice that provider,
    // model or agent may have moved: the setup guide's own "open conversation"
    // reaches the engine through exactly this path, and the pass the gate took
    // when the engine came up predates it. Asking again here is what lets the
    // overlay leave once the reads say the gap closed -- one event, not a poll.
    runtimeGate.refreshFirstRun();

    // Move the window and agent layout to the bound agent before opening its
    // conversation tab so a newly created agent does not open inside a
    // previously selected agent's workspace.
    selectAgentRef.current(startRequest.agentId);

    // A named conversation is one the reader already has: the bind returned its
    // pair, and opening it is the whole request. Creating here would replace a
    // conversation the reader picked with a different, empty one.
    if (startRequest.conversationId !== undefined) {
      openConversation({
        agentId: startRequest.agentId,
        conversationId: startRequest.conversationId,
      });

      return;
    }

    // No conversation named: the first launch of a workspace, or an explicit
    // "new conversation". The creator resolves the real conversation the send
    // must use, so no empty agent-direct alias is adopted by omission.
    void create(startRequest.agentId, openConversation);
  }, [startRequest]);

  const openSettings = () => openSettingsPage((next) => void saveLayout(next));
  // The search page's entry, opened the same way: a tab in the layout document,
  // published and saved through this window's own save path, pinning the active
  // conversation pair so Search keeps a valid pane claim from any tab.
  const openSearch = () =>
    openSearchPage((next) => void saveLayout(next), {
      pinPair: resolveActiveConversationPair(),
    });
  const openDomain = (pageId: PinnedDomainPageId) =>
    openDomainPage(pageId, (next) => void saveLayout(next), {
      pinPair: resolveActiveConversationPair(),
    });
  const openDiagnostics =
    shellBridge === undefined
      ? undefined
      : () => {
          void shellBridge
            ?.invoke(DIAGNOSTICS_CHANNELS.export, { kind: "open", sessionAvailable: false })
            .catch((error: unknown) => console.error("diagnostics open failed", error));
        };

  async function reset(): Promise<void> {
    const [saved, stored] = await Promise.all([saveLayout(resetDocument(doc)), prefs.reset()]);
    setResetFailed(!saved || !stored);
  }

  useEffect(() => shellBridge?.on(ABOUT_REVEAL_CHANNEL, () => setOverlay("about")), []);

  useEffect(() => {
    const keyDown = (event: KeyboardEvent) => {
      if (
        (!event.ctrlKey && !event.metaKey) ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "b" && !event.altKey) {
        event.preventDefault();
        void prefs.toggle(event.shiftKey ? "right" : "left");
      } else if (key === "p" && event.shiftKey) {
        event.preventDefault();
        setOverlay((open) => (open === "command-palette" ? "none" : "command-palette"));
      }
    };
    document.addEventListener("keydown", keyDown);
    return () => document.removeEventListener("keydown", keyDown);
  }, [prefs.toggle]);

  const closeConversationRef = useRef<
    ((scope: { agentId: string; conversationId: string }) => void) | undefined
  >(undefined);
  const activePair = resolveActiveConversationPair(doc);

  const commands = [
    { id: "settings", label: t("page.topbar.settings"), run: openSettings },
    { id: "search", label: t("page.workspace.searchConversations"), run: openSearch },
    ...(activePair !== null && activePair.conversationId !== "default"
      ? [
          {
            id: "delete-conversation",
            label: t("page.workspace.deleteConversation"),
            run: () => {
              setOverlay("none");
              void nav.deleteConversation(
                {
                  agentId: activePair.agentId,
                  conversationId: activePair.conversationId,
                  title: null,
                },
                (scope) => closeConversationRef.current?.(scope),
              );
            },
          },
        ]
      : []),
    { id: "schedule", label: t("page.schedule.title"), run: () => openDomain("schedule") },
    { id: "memory", label: t("page.memory.title"), run: () => openDomain("memory") },
    { id: "topics", label: t("page.topic.title"), run: () => openDomain("topics") },
    { id: "dream", label: t("page.dream.title"), run: () => openDomain("dream") },
    { id: "about", label: t("common.about.title"), run: () => setOverlay("about") },
    ...(openDiagnostics === undefined
      ? []
      : [{ id: "diagnostics", label: t("page.topbar.diagnostics"), run: openDiagnostics }]),
    {
      id: "left",
      label: t("page.frame.sideRail.left"),
      hint: "Ctrl+B",
      run: () => void prefs.toggle("left"),
    },
    {
      id: "right",
      label: t("page.frame.sideRail.right"),
      hint: "Ctrl+Shift+B",
      run: () => void prefs.toggle("right"),
    },
  ];
  // The setup dialog is open for a named gap or a failed read unless the reader
  // closed that same answer. Comparing the posture rather than remembering a
  // boolean is what keeps "skip for now" from also hiding the failure that comes
  // after it -- and clearing the dismissal when the posture leaves those two
  // phases makes a later first run show the guide again.
  const setupStatus =
    (workspace.phase === "missing" || workspace.phase === "failed") &&
    (dismissedPosture === null || !sameWorkspaceFirstRunStatus(dismissedPosture, workspace))
      ? workspace
      : null;

  const overlay: WorkspaceOverlay =
    openOverlay === "command-palette"
      ? { kind: openOverlay, items: commands }
      : openOverlay === "about"
        ? { kind: openOverlay }
        : setupStatus !== null
          ? { kind: "first-run", status: setupStatus, canSkip: true }
          : { kind: "none" };

  const setupOpen = overlay.kind === "first-run";

  useEffect(() => {
    if (workspace.phase === "missing" || workspace.phase === "failed") return;
    if (dismissedPosture === null) return;

    // The answer the dismissal was about is gone, so the dismissal is too: a
    // workspace that falls back into a gap later gets its guide back rather than
    // staying hidden behind a choice made about a different state.
    setDismissedPosture(null);
  }, [workspace.phase, dismissedPosture]);

  useEffect(() => {
    const left = wasSetupOpen.current && !setupOpen;

    wasSetupOpen.current = setupOpen;

    if (left && (workspace.phase === "ready" || workspace.phase === "ready-no-conversation")) {
      // The dialog did not leave because it was dismissed -- its question was
      // answered. The reader's next act is typing, so the page takes the keyboard
      // back from the dialog that unmounted.
      refocusPending.current = true;
    }

    if (!refocusPending.current) return;

    if (workspace.phase !== "ready" && workspace.phase !== "ready-no-conversation") {
      refocusPending.current = false;

      return;
    }

    if (focusWorkspaceInput(root.current)) {
      refocusPending.current = false;

      return;
    }

    // The bound conversation may still be opening, and its page is what mounts the
    // input. A create that has finished without producing one is not going to.
    if (!nav.creating) refocusPending.current = false;
  }, [setupOpen, workspace.phase, doc, startRequest, nav.creating]);

  const rails = readWorkspaceRailLayout(doc.extras, RAIL_INFO_CARD_IDS);
  const railLayout =
    rails.status === "ok" ? rails.layout : defaultWorkspaceRailLayout(RAIL_INFO_CARD_IDS);
  const railAgentId = activePair?.agentId ?? fence.agentId ?? agentId;
  const railConversationId = activePair?.conversationId ?? null;
  const visible = { left: !prefs.visibility.leftHidden, right: !prefs.visibility.rightHidden };
  const leftRail = t("page.frame.sideRail.left");
  const rightRail = t("page.frame.sideRail.right");
  const retry = t("page.frame.conversations.retry");
  const railLabels: WorkspaceRailLabels = {
    region: t("page.frame.sideRail.title"),
    leftRail,
    rightRail,
    hideRail: t("page.workspace.hideSidebar"),
    showRail: t("page.workspace.showSidebar"),
    emptyRail: t("page.frame.sideRail.empty"),
    collapseCard: t("page.workspace.collapse"),
    expandCard: t("page.workspace.expand"),
    moveCardLeft: t("page.workspace.moveLeft"),
    moveCardRight: t("page.workspace.moveRight"),
    hideCard: t("page.workspace.hideCard"),
    showCard: t("page.workspace.showCard"),
    openCardAsPage: t("page.workspace.openPage"),
    resizeRail: t("page.workspace.resizeSidebar"),
    hiddenCards: t("page.workspace.hiddenCards"),
  };
  const switcherCopy: AgentSwitcherCopy = {
    label: t("page.workspace.agents"),
    selectLabel: t("page.workspace.agentSelect"),
    loading: t("page.workspace.agentLoading"),
    empty: t("page.workspace.agentEmpty"),
    failure: t("page.workspace.agentFailed"),
    retry: t("page.frame.conversations.retry"),
  };

  return (
    <div className="hz-desktop-workspace" ref={root}>
      <WorkspaceTopBar
        labels={{
          rails: railLabels.region,
          leftRail,
          rightRail,
          search: t("page.workspace.search"),
          diagnostics: t("page.topbar.diagnostics"),
          settings: t("page.topbar.settings"),
          more: t("page.workspace.more"),
          resetLayout: t("page.topbar.resetLayout"),
          resetLayoutTitle: t("page.topbar.resetTitle"),
          resetLayoutBody: t("page.topbar.resetBody"),
          resetLayoutConfirm: t("page.topbar.resetConfirm"),
          cancel: t("page.topbar.cancel"),
        }}
        leading={
          <WorkspaceAgentSwitcher
            snapshot={nav.snapshot}
            copy={switcherCopy}
            onSelect={selectAgent}
            onRetry={nav.refreshAgents}
          />
        }
        onSearch={() => setOverlay("command-palette")}
        onOpenSettings={openSettings}
        {...(openDiagnostics === undefined ? {} : { onExportDiagnostics: openDiagnostics })}
        onResetLayout={() => void reset()}
      />
      {(resetFailed || saveFailed || prefs.status === "failed") && (
        <Banner
          tone="warning"
          message={
            resetFailed
              ? t("page.workspace.resetFailed")
              : saveFailed
                ? t("page.workspace.layoutFailed")
                : t("page.workspace.preferencesFailed")
          }
          actionLabel={retry}
          onAction={() => {
            if (resetFailed) void reset();
            else if (saveFailed) void retrySave();
            else void prefs.retry();
          }}
        />
      )}
      <DraftShareBoundary>
        <SessionCommandProvider ports={sessionCommands}>
          <AppFrame
            // One frame instance per workspace: a dock rebuilt for another agent or
            // another engine home must not keep the previous frame's page instances
            // alive, because a late event from one of them would be produced by a
            // frame this window no longer shows. The home is part of the identity
            // because two homes can host the same agent id -- and their layouts can
            // be identical down to the tab ids, which is exactly the case a document
            // comparison cannot tell apart.
            key={`${fence.home ?? ""}\u0000${agentId ?? ""}`}
            registry={frameRegistry}
            doc={doc}
            revision={revision}
            onLayoutChange={saveFrameLayout}
            pageScope={DesktopPageScope}
            loadConversations={loadConversations}
            workspace={{
              renderTray: (openPage) => (
                <PageTray
                  entries={DESKTOP_TRAY_ENTRIES}
                  onOpen={(pageId) => {
                    if (pageId === "search") {
                      openSearch();
                      return;
                    }
                    if (isPinnedDomainPageId(pageId)) {
                      openDomain(pageId);
                      return;
                    }
                    openPage(pageId);
                  }}
                />
              ),
              renderRail: (side, actions) => {
                closeConversationRef.current = actions.closeConversation;
                return (
                  <WorkspaceRail
                    side={side}
                    visible={visible[side]}
                    layout={railLayout}
                    dragChannel={dragChannel}
                    {...(typeof railLayout.extras[side + "Width"] === "number"
                      ? { width: railLayout.extras[side + "Width"] as number }
                      : {})}
                    {...(rails.status === "read-only"
                      ? {}
                      : {
                          onResize: (width: number) => {
                            const next = {
                              ...railLayout,
                              extras: { ...railLayout.extras, [side + "Width"]: width },
                            };
                            const result = writeWorkspaceRailLayout(doc.extras, next);
                            if (result.status === "written")
                              void saveLayout({ ...doc, extras: result.extras });
                          },
                        })}
                    labels={railLabels}
                    content={{
                      structure: {
                        title: t("page.workspace.navigate"),
                        header: nav.render(actions),
                        body: null,
                      },
                      infoCards: [
                        {
                          id: "context",
                          title: t("page.workspace.rail.contextTurn"),
                          content: (
                            <WorkspaceContextTurnCard
                              agentId={railAgentId}
                              conversationId={railConversationId}
                              onTurnFinished={() => setMemfsRefresh((n) => n + 1)}
                            />
                          ),
                        },
                        {
                          id: "memory",
                          title: t("page.workspace.rail.memfs"),
                          content: (
                            <WorkspaceMemfsCard
                              agentId={railAgentId}
                              conversationId={railConversationId}
                              refreshSignal={memfsRefresh}
                            />
                          ),
                        },
                        // The project tree. It is handed no scope on purpose: the
                        // card asks the window for the same home and agent its page
                        // does, so the two surfaces share one store rather than
                        // showing two trees that disagree about the selection.
                        filesRailCard({ title: t("page.tree.title") }),
                        // The two figures a reader glances at before opening the
                        // concurrent-work page: the window's own conversation, so
                        // the card and the page describe the same queue.
                        concurrencyRailCard({
                          title: t("page.workspace.sidebar.concurrency"),
                          conversationId: railConversationId,
                        }),
                      ],
                    }}
                    onVisibilityChange={(requestedSide, next) => {
                      if (visible[requestedSide] !== next) void prefs.toggle(requestedSide);
                    }}
                    onCardToPage={(cardId, pageId) => {
                      // The rail names the page a card promotes to; the frame's
                      // one-argument open verb takes it from there.
                      promoteRailCard(actions.openPage, cardId, pageId);
                    }}
                    onLayoutChange={(next) => {
                      const result = writeWorkspaceRailLayout(doc.extras, next);
                      if (result.status !== "written") return;
                      void saveLayout({ ...doc, extras: result.extras });
                      // Moving the structure group into a hidden rail reveals that
                      // rail: the whole navigation would otherwise disappear with
                      // the card. This is the preference owner's existing rule and
                      // the only reason a card move reaches it; an info card landing
                      // on a hidden rail leaves the visibility alone.
                      for (const destination of ["left", "right"] as const) {
                        const hasStructure = (layout: typeof railLayout) =>
                          layout[destination].some((card) => card.id === STRUCTURE_CARD_ID);
                        if (
                          !visible[destination] &&
                          hasStructure(next) &&
                          !hasStructure(railLayout)
                        ) {
                          void prefs.toggle(destination);
                        }
                      }
                    }}
                  />
                );
              },
              renderEmpty: (actions) => (
                <div className="hz-frame__empty">
                  <EmptyState
                    title={t("page.workspace.startTitle")}
                    description={t("page.workspace.startDescription")}
                    action={
                      <Button
                        disabled={nav.creating}
                        onClick={() => {
                          if (nav.agentId === null) openSettings();
                          else void nav.create(nav.agentId, actions.openConversation);
                        }}
                      >
                        {nav.agentId === null
                          ? t("page.topbar.settings")
                          : t("page.workspace.newConversation")}
                      </Button>
                    }
                  />
                </div>
              ),
            }}
          />
        </SessionCommandProvider>
      </DraftShareBoundary>
      <WorkspaceOverlays
        overlay={overlay}
        content={{ firstRun: <SettingsFirstRunSurface />, about: <AboutPage /> }}
        labels={{
          firstRunTitle: t("page.workspace.setup"),
          aboutTitle: t("common.about.title"),
          diagnosticsTitle: t("page.topbar.diagnostics"),
          commandPaletteTitle: t("page.workspace.commands"),
          commandSearch: t("page.workspace.search"),
          close: t("page.workspace.close"),
          closeHint: "Esc",
          skip: t("page.workspace.skip"),
          retry,
          // The translated cause sits above the host's verbatim sentence. A start
          // failure is the engine's; anything else the overlay can draw is this
          // window failing to read the workspace, which is a different repair.
          firstRunReason:
            workspace.phase === "failed" && workspace.origin === "engine"
              ? t("error.shell.engineUnavailable")
              : t("page.settings.failure.read"),
          firstRunNoDetail: t("page.workspace.firstRunNoDetail"),
          continueFromSettings: t("page.workspace.continueSetup"),
          emptyCommands: t("page.workspace.noCommands"),
        }}
        onClose={() => {
          if (overlay.kind === "first-run") setDismissedPosture(overlay.status);
          else setOverlay("none");
        }}
        onSkip={() => setDismissedPosture(workspace)}
        onRetry={() => runtimeGate.retryFirstRun()}
        onContinueFromSettings={() => {
          setDismissedPosture(workspace);
          openSettings();
        }}
        onRunCommand={(id) => {
          commands.find((command) => command.id === id)?.run();
        }}
      />
    </div>
  );
}
