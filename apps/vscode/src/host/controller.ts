/**
 * The composition root: the one place the parts in this directory are assembled
 * into a running shell.
 *
 * A panel that starts the child installs its outbox and frame forwarder first.
 * The child can emit frames before replying `ready`. A panel attached to an
 * already running child requests replay for the bound conversation.
 *
 * The first workspace entry starts the child. Concurrent entries join that start.
 * The panel and sidebar share its status and start failures.
 */

import { join } from "node:path";
import { inspectHomeLock, listConversationPage } from "@haruyuki/core";

import { createControllerPanelLink } from "./controller-panel-link.js";
import { openSearchHit } from "./search-hit-open.js";
import { createSearchHitWiring } from "./search-hit-wiring.js";
import { createSearchScopeWiring } from "./search-scope-wiring.js";
import type { ScheduleRunOpenPorts } from "./schedule-run-open.js";
import { createMemoryResetBackupHost } from "./memory-backup-store.js";
import { createPagePosters } from "./page-posters.js";
import { createSettingsSession } from "./settings-origin.js";
import { createControllerSettingsDeps } from "./controller-settings-deps.js";
import { createCompactionSettingsDispatch } from "./compaction-settings-dispatch.js";
import { createSettingsBackend } from "./settings-backend.js";
import { canonicalHomeKey, createFirstTierBank } from "./settings-first-tier.js";
import { createTierVerifier } from "./settings-tier-verify.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createConversationFeed } from "./conversation-feed.js";
import { createControllerChats } from "./controller-chats.js";
import { createPanelDrafts } from "./panel-drafts.js";
import { CoreProcessHost, type CoreHost } from "./core-host.js";
import { createPanelDraftSync } from "./draft-sync.js";
import { createPanelWindowSyncs } from "./window-syncs.js";
import { createVSCodeHostPort, defaultEngineHome } from "./host-port.js";
import {
  storedDisplayPrefs,
  type DisplayPrefsPublished,
  type StatusMessage,
} from "./panel-messages.js";
import type { PageId } from "@haruyuki/ui";

import type {
  Controller,
  ControllerOptions,
  WorkspaceConnection,
  WorkspaceController,
} from "./controller-contract.js";
import { createCoreReportListeners } from "./controller-core-status.js";
import { createEntryStart, type ControllerPhase } from "./controller-entry-start.js";
import { createHomeSelection, type HomeSelectionRuntime } from "./controller-home-selection.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "./panel.js";
import { createPanelPrefsStore } from "./prefs.js";
import {
  createBindFence,
  createSettingsCoordinator,
  selectedConversation,
} from "./settings-coordinator.js";
import { createSecureInboundAnswerer } from "./secrets.js";
import { createWorkspaceActionFence } from "./workspace-conversation-action-fence.js";
import { createWorkspaceRuntime } from "./workspace-runtime.js";
import {
  createCoreModCommandAsk,
  createPanelModCommandWiring,
} from "./panel-mod-command-wiring.js";
import type { CoreStatusSnapshot } from "../core/ipc.js";

export type {
  Controller,
  ControllerEditor,
  ControllerOptions,
  HomeSelectionOutcome,
  HomeSelectionRefusal,
} from "./controller-contract.js";

/** Where the built core child sits, relative to the installed extension root. */
const CORE_ENTRY_RELATIVE = join("dist", "core.mjs");

export function createController(options: ControllerOptions): WorkspaceController {
  const { log } = options;

  /** The next child's home; start paths read it at use, never capture it. */
  const defaultHome = defaultEngineHome(options.storageRoot);

  /** Whether a child is running; `phase` only records that a start was attempted. */
  let coreStarted = false;
  /** The start this assembly is waiting on, joined by every later entry. */
  let starting: Promise<void> | null = null;

  /**
   * The two start facts the home cursor reads and writes.
   *
   * The home sequence stops a child, starts another and rolls back; each of those
   * changes the answer to "is a child running" and "is a start in flight". Both
   * cells stay here, and the cursor reaches them through this pair of getters and
   * setters rather than keeping a copy that could disagree.
   */
  const homeRuntime: HomeSelectionRuntime = {
    started: () => coreStarted,
    setStarted: (value) => {
      coreStarted = value;
    },
    starting: () => starting,
    setStarting: (value) => {
      starting = value;
    },
  };

  /**
   * The home cursor: the chosen home, the trial home and the one confirmed move
   * between two homes.
   *
   * The sequence itself lives in `./controller-home-selection.js`, because it is
   * a state machine with its own rollback order and this function is already the
   * longest assembly in the shell. Its ports are the effects below, so nothing is
   * reached for that the assembly does not already own.
   */
  const home = createHomeSelection({
    log,
    store: options.homeSettings,
    defaultHome,
    inspectHomes: (picked) => start.inspectHomes(picked),
    startOnce: (target) => start.startOnce(target),
    stopCore: () => core.stop(),
    isClosed,
    markStartAttempted: () => {
      phase = "started";
    },
    statusDetail: () => lastStatus?.failure?.detail,
    closeConversationPage: () => {
      panel?.closePage?.("conversation");
    },
    resetChats: () => chats.reset(),
    abandonPendingCommands: () => windowSyncs.failAll(),
    resetSettingsSubject: () => settingsSession.clear(),
    notifyWorkspace: () => workspace.notify(),
    notifySettings: () => settings.notify(),
    runtime: homeRuntime,
    // The question, the stop and the recovery notice are the entry's: the
    // composition root binds no editor API, so a build without one passes
    // nothing here and the cursor answers `not-configured`.
    ...(options.homeTakeover === undefined ? {} : { takeover: options.homeTakeover }),
  });

  /**
   * Read the claim of a home before a start reads it, and show the recovery
   * notice once when the start is about to replace a stale one.
   *
   * The start path cannot see the claim it replaced, so this reads it first. A
   * failure here is the inspection's, never the start's: an unreadable claim is
   * not a reason to refuse a start, so the error is logged and the start runs.
   *
   * @param targetHome the home the child is about to use
   */
  async function noteStartOf(targetHome: string): Promise<void> {
    const flow = options.homeTakeover;

    if (flow === undefined) return;

    try {
      flow.noteStart(await inspectHomeLock(targetHome));
    } catch (error) {
      log.failure("HOST_HOME_TAKEOVER_INSPECT_FAILED", error);
    }
  }

  // The port is built once: it holds the secret store and the shutdown callbacks
  // for the whole session, and a second one would be a second store.
  const port = createVSCodeHostPort({
    secrets: options.secrets,
    storageRoot: options.storageRoot,
    ensureDirectory: options.ensureDirectory,
    toFileUri: options.toFileUri,
    // Read at spawn time rather than captured: an adopted or trial home has to
    // reach the child that is started after the decision.
    engineHome: () => home.served(),
    log: (line) => {
      log.write(line);
    },
  });

  const prefs = createPanelPrefsStore({
    globalStorage: options.storageRoot,
    log: (code, detail) => {
      log.event(code, detail);
    },
  });

  // The child's secret requests are answered from the same store the host's own
  // `secure` calls reach, so the two directions cannot disagree about a value.
  const answerSecret = createSecureInboundAnswerer({
    store: port.secure,
    log: (line) => {
      log.write(line);
    },
  });

  const core: CoreHost =
    options.core ??
    new CoreProcessHost({
      entryPath: join(options.extensionPath, CORE_ENTRY_RELATIVE),
      secureInbound: answerSecret,
    });

  // Mod reads and runs use the child's live catalog and engine connection.
  const modCommands = createPanelModCommandWiring(createCoreModCommandAsk(core), (code, detail) =>
    log.event(code, detail),
  );

  // Which conversation the panel shows: one resolution per ready child.
  const conversation = createConversationFeed({
    invoke: (call) => core.invoke(call),
    generation: () => settings.context().generation,
    log: (code, detail) => log.event(code, detail),
  });

  const drafts = createPanelDrafts({
    globalStorage: options.storageRoot,
    home: home.initial,
    log: (code, detail) => log.event(code, detail),
  });

  const draftActivation = () => ({
    home: canonicalHomeKey(home.served()),
    generation: settings.context().generation,
  });
  const draftSync = createPanelDraftSync(drafts, (code) => log.event(code, {}), {
    activation: () => (home.transitioning() ? null : draftActivation()),
  });
  const actionFence = createWorkspaceActionFence({
    scope: () => (workspaceConnection().phase === "connected" ? draftActivation() : null),
    log: (code, detail) => log.event(code, detail),
  });

  const windowSyncs = createPanelWindowSyncs((code) => log.event(code, {}));
  const { reload: reloadSync } = windowSyncs;

  const firstTiers = createFirstTierBank(options.storageRoot);
  const firstTier = firstTiers.follow(() => home.served());
  const verifyMode = createTierVerifier(core, () => settings.context().generation);
  const bindFence = createBindFence(
    () => home.served(),
    () => settings.context().generation,
  );

  // Every chat this controller hands out, replaced together when the child it
  // was bound to goes away. See `./controller-chats.js` for the sharing rule.
  const chats = createControllerChats({
    invoke: (call) => core.invoke(call),
    firstTier,
    verifyMode,
    fence: bindFence,
    conversation,
    servedHome: home.served,
    drafts,
    log: (code, detail) => log.event(code, detail),
  });

  let phase: ControllerPhase = "idle";

  /** The settings page's subject: the conversation pane it was opened from. */
  const settingsSession = createSettingsSession({
    connection: workspaceConnection,
    canonicalHome: canonicalHomeKey,
    windowIdentity: () => conversation.identity,
    unavailable: () => home.unavailable(),
    notify: () => settings.notify(),
  });

  const settings = createSettingsCoordinator({
    core,
    identity: settingsSession.identity,
    prefs,
  });

  /** Whether teardown has run; a function so each `await` re-reads the truth. */
  function isClosed(): boolean {
    return phase === "closed";
  }

  /** The panel host, built on the first open and kept for the session. */
  let panel: PanelHost | null = null;

  /**
   * Every open page's poster, one family per message kind.
   *
   * Families rather than slots: the host can show several pages at once, and a
   * slot would mean only the page opened last ever heard a status. The first tab
   * would then be a connected document showing whatever it saw at mount, with no
   * way to learn that the engine had since become ready or failed.
   */
  const statusPosters = createPagePosters<StatusMessage>();
  const prefsPosters = createPagePosters<DisplayPrefsPublished>();
  const workspace = createWorkspaceRuntime({
    connection: workspaceConnection,
    connect: startForEntry,
    available: () => !home.transitioning() && !isClosed(),
    core,
    log,
  });

  /** The panel open verb, filled once the controller handle below exists. */
  let openConversationPage:
    ((target: { readonly agentId: string; readonly conversationId: string }) => void) | null = null;

  // The window's one search-result opener and pointer channel. A hit is proved
  // through the runtime above, and the conversation document of its pair consumes
  // the pointer once; absent, the search page answers every activation with a
  // sentence rather than opening a tab nothing can be moved in.
  const searchHits = createSearchHitWiring({
    workspace,
    home: home.served,
    invoke: (call) => core.invoke(call),
    generation: () => settings.context().generation,
    confirm: (text) => options.editor?.confirmSearchHit?.(text) ?? Promise.resolve(false),
    openConversation: (target) => openConversationPage?.(target),
    log: (code, detail) => log.event(code, detail),
  });

  // The window's one search-scope policy. It reads the trusted pair and the home
  // serving it on every call, and it decides whether a stated widening may run.
  // The whole-home permission port is `null` on purpose: neither shell injects one
  // yet, so every widening is refused with the policy's own `permission-unknown`
  // sentence instead of being granted by a default. A widening this build cannot
  // prove must not look available.
  const searchScope = createSearchScopeWiring({
    source: workspace,
    binding: () => conversation.identity,
    permissions: null,
    confirm: (text) => options.editor?.confirmSearchScope?.(text) ?? Promise.resolve(false),
    open: (target) =>
      openSearchHit(target, { ...searchHits.ports, binding: () => conversation.identity }),
    log: (code, detail) => log.event(code, detail),
  });

  /** The page open verb, filled once the controller handle below exists. */
  let openScheduleRunPage:
    ((pageId: PageId, params: Readonly<Record<string, unknown>>) => void) | null = null;

  /** How many hidden-record entries this window has asked for. */
  let recordsEntrySeq = 0;

  /**
   * The schedule page's "open that run" verb, as this window can perform it.
   *
   * A recorded run wrote into a conversation, and the panel frame owns the two
   * destinations: a conversation page pinned to that pair, or the settings page's
   * read-only hidden-records reader. The verb itself decides which one a record
   * is -- this object only states where each one is and which agent the window
   * shows, because a hidden record is read per agent and the settings page is
   * bound to the one in front.
   */
  const scheduleOpen: ScheduleRunOpenPorts = {
    invoke: (call) => core.invoke(call),
    shownAgentId: () => settings.context().scope?.agentId ?? null,
    openConversation: (target) => {
      openScheduleRunPage?.("conversation", {
        agentId: target.agentId,
        conversationId: target.conversationId,
      });
    },
    openRecords: () => {
      if (openScheduleRunPage === null) return false;

      recordsEntrySeq += 1;

      try {
        openScheduleRunPage("settings", {
          section: "records",
          request: `schedule-run-${String(recordsEntrySeq)}`,
        });
      } catch (error) {
        log.failure("SCHEDULE_RUN_OPEN_RECORDS_FAILED", error);

        return false;
      }

      // This shell's opener reports no instance id, so "reached" is the weaker
      // fact this side can honestly state: the panel host accepted the request.
      return true;
    },
  };

  // Check the page's compaction scope against the current workspace connection.
  const compaction = createCompactionSettingsDispatch({
    source: workspace,
    agentId: () => settings.context().scope?.agentId ?? null,
    log: (code, detail) => log.event(code, detail),
  });

  /** Tell every open page's document; nothing happens while none is open. */
  const postStatus = (message: StatusMessage): void => {
    lastStatus = message;
    statusPosters.post(message);
    workspace.notify();
  };

  /** Replay display preferences on document readiness and on the initial disk read. */
  function publishDisplayPrefs(): void {
    prefsPosters.post(storedDisplayPrefs((key) => prefs.get(key)));
  }

  void prefs.ready.then(publishDisplayPrefs);

  /** Subscriptions this file installed, unwound by `close`. */
  const installed: { dispose(): void }[] = [];

  /** A link per page instance, so closing one document leaves its siblings live. */
  const links = new Map<PageId, Map<string, PanelLink>>();

  /**
   * The last status this host told any panel.
   *
   * A closed panel is not a stopped core: the child keeps running and the
   * status bar keeps its word, so a panel that is opened again is a new document
   * looking at a phase nobody will re-report. Without this replay the reopened
   * panel would show a frame and no status until the next unrelated change --
   * which for a refused start is never.
   */
  let lastStatus: StatusMessage | null = null;
  /** The child's last status snapshot, for the `/clear` proof; read when asked. */
  let lastCoreStatus: CoreStatusSnapshot | undefined;

  /** The start gate: one start at a time, joined by every later entry. */
  const entry = createEntryStart({
    log,
    options,
    core,
    conversation,
    paths: port.paths,
    capabilities: port.capabilities,
    home,
    runtime: {
      phase: () => phase,
      setPhase: (value) => {
        phase = value;
      },
      starting: () => starting,
      setStarting: (value) => {
        starting = value;
      },
      coreStarted: () => coreStarted,
      setCoreStarted: (value) => {
        coreStarted = value;
      },
    },
    nextGeneration: settings.nextGeneration,
    generation: settings.generation,
    postStatus,
    lastStatus: () => lastStatus,
    isClosed,
    notifyWorkspace: () => workspace.notify(),
    noteStart: (targetHome) => noteStartOf(targetHome),
  });
  const start = entry.start;

  function startForEntry(retry = false): Promise<void> {
    return entry.startForEntry(retry);
  }

  function workspaceConnection(): WorkspaceConnection {
    return entry.workspaceConnection();
  }

  /**
   * The controller's home verbs, filled once the handle below exists.
   *
   * The settings link is created by a factory while this function is still
   * building; the panel host calls that factory only after the handle has been
   * returned, so the cell is always filled by the time a document can ask.
   */
  let settingsActions: Pick<Controller, "inspectHomes" | "selectHome"> | null = null;

  /** The settings page handle, filled once the controller below exists. */
  let settingsPageHandle: Pick<Controller, "open"> | null = null;

  const settingsBackend = createSettingsBackend(
    {
      request: (payload) => {
        try {
          return core.sessionRequest(payload);
        } catch {
          return false;
        }
      },
      onFrame: (listener) => core.onFrame(listener),
      ready: async () => {
        if (starting !== null) {
          try {
            await starting;
          } catch {
            // A failed start still resolves this question with `false` below.
          }
        }

        return !home.transitioning() && phase === "started" && options.status.state === "connected";
      },
    },
    settings.context,
    settings.onContextChange,
    (agentId) => {
      settingsPageHandle?.open("conversation", {
        agentId,
        conversationId: "default",
      });
      workspace.agentCreated(agentId);
    },
    settingsSession.follow,
  );

  settingsBackend.currentHome = () => home.served();
  // The same cell the page's scope comes from, so a stale pane cannot stamp a
  // live connection the page is not looking at.
  settingsBackend.compactionScope = () => settingsSession.compactionScope();
  settingsBackend.createdAgent = (id, homeDir) =>
    firstTiers.forHome(homeDir ?? home.served()).add(id);
  settingsBackend.permissionModeLocked = async (id) =>
    (await firstTiers.forHome(home.served()).state(id)) !== "configured";
  settingsBackend.conversationAvailable = () => !home.transitioning() && phase !== "closed";

  const settingsDeps = createControllerSettingsDeps({
    settings: settingsBackend,
    notices: settings.notices,
    compaction,
    actions: () => settingsActions,
    editor: options.editor,
    log,
  });

  /** The two directions for one page's panel, installed the moment it exists. */
  const link: PanelLinkFactory = createControllerPanelLink({
    core,
    conversation,
    prefs,
    log,
    statusPosters,
    prefsPosters,
    links,
    publishDisplayPrefs,
    lastStatus: () => lastStatus,
    rememberStatus: (message) => {
      lastStatus = message;
    },
    handleAction: start.handleAction,
    servedHome: home.served,
    generation: () => settings.context().generation,
    draftSync,
    draftActivation,
    actionFence,
    reloadSync,
    modCommands,
    modelSync: windowSyncs.model,
    chats,
    conversationCommands: options.conversationCommands,
    lastCoreStatus: () => lastCoreStatus,
    settingsDeps,
    editor: options.editor,
    notifySettings: () => settings.notify(),
    searchHits,
    searchScope,
    scheduleOpen,
    memoryResetBackup: createMemoryResetBackupHost(options.storageRoot),
    ...(options.notificationFeeds === undefined
      ? {}
      : { notificationFeeds: options.notificationFeeds }),
  });

  /** The takeover question, read once: the entry builds it or passes nothing. */
  const takeoverFlow = options.homeTakeover;

  /** The two listeners that turn the child's reports into the shell's facts. */
  const reports = createCoreReportListeners({
    log,
    status: options.status,
    servedHome: home.served,
    rememberSnapshot: (snapshot) => {
      lastCoreStatus = snapshot;
    },
    lastSnapshot: () => lastCoreStatus,
    markStopped: () => {
      coreStarted = false;
    },
    resetChats: () => chats.reset(),
    abandonPendingCommands: () => windowSyncs.failAll(),
    notifySettings: () => settings.notify(),
    postStatus,
    // Both halves are the entry's absence-aware seam: without a takeover flow
    // there is no way to tell a taken-over window from a stopped one, and the
    // child's own failure is then the whole truth.
    serving: () => coreStarted,
    ...(takeoverFlow === undefined
      ? {}
      : {
          takenOver: (wasServing: boolean) =>
            takeoverFlow.describeTakenOver({
              wasServing,
              // The claim names the process that wrote it and keeps it fresh,
              // which is the core child -- not this extension host. Comparing
              // against the window's own pid would read every claim this window
              // wrote as somebody else's, and a restarted child as a takeover.
              // The host keeps the last child's pid for exactly this question,
              // so a claim a crashed child left behind still reads as ours.
              ownHostPid: core.pid?.() ?? process.pid,
              home: home.served(),
            }),
        }),
    ...(options.notifyHomeTakenOver === undefined
      ? {}
      : { notifyTakenOver: options.notifyHomeTakenOver }),
  });

  installed.push({ dispose: core.onStatus(reports.onStatus) });
  installed.push({ dispose: core.onLog(reports.onLog) });
  installed.push({ dispose: conversation.subscribe(settings.notify) });

  const controllerHandle: WorkspaceController = {
    prefs,
    workspace,
    onConversationChanged: conversation.subscribe,
    activeConversation: () => panel?.activeConversation?.(),
    panelHost: () => (panel ??= options.createPanel(link)),
    openConversationSettings(targetHome, agentId, conversationId) {
      if (home.transitioning() || isClosed() || targetHome !== workspace.connection().home) return;

      // The band names one conversation in this home, already checked live.
      settingsSession.follow({ home: targetHome, agentId, conversationId });
      controllerHandle.open("settings");
    },

    homePath: () => home.path(),
    loadedHomePath: async () => {
      await home.ensureLoaded();

      return home.path();
    },

    inspectHomes: (pickedHome?: string) => home.inspect(pickedHome),
    selectHome: (targetHome: string) => home.select(targetHome),
    takeOverHome: (targetHome: string) => home.takeOver(targetHome),

    open(
      pageId: PageId = "conversation",
      params: Readonly<Record<string, unknown>> = {},
      column?: number,
    ): void {
      if (phase === "closed") return;

      // A home trial owns the core until persistence or rollback settles. A
      // conversation opened now would outlive the candidate home and receive the
      // next child's frames; settings stays open so the user can still see the
      // selection and status.
      if (home.transitioning() && pageId === "conversation") return;

      const host = controllerHandle.panelHost();

      // A conversation opened on an explicit pair is that pair's page; one opened
      // with no pair is the window's, which is the settings fallback.
      if (pageId === "conversation") {
        const pair = selectedConversation(params);

        // A tab opened while the stored home is loading must not capture the default.
        const scopeHome = workspaceConnection().phase === "connected" ? home.served() : undefined;

        settingsSession.follow(
          pair === null
            ? null
            : { ...(scopeHome === undefined ? {} : { home: scopeHome }), ...pair },
        );
      } else if (pageId === "settings") {
        // The pane the request came from is the subject. Read before the settings
        // tab is created, because creating it moves the active tab.
        const pane = host.activeConversationScope?.() ?? null;

        if (pane !== null) settingsSession.follow(pane);
      }

      const openHome =
        pageId === "conversation" || pageId === "context" ? home.served() : undefined;

      host.open(pageId, params, column, openHome);

      void startForEntry();
    },

    async listConversations(after, retry) {
      await startForEntry(retry);

      if (options.status.state !== "connected") {
        return { ok: false, reason: lastStatus?.failure?.detail ?? "The engine is unavailable." };
      }

      const result = await listConversationPage(
        (call) => core.invoke(call),
        conversation.identity,
        after,
      );
      const primary = after === null && result.ok ? result.rows[0] : undefined;

      if (primary?.conversationId === "default" && conversation.identity === null) {
        conversation.adopt(primary);
      }

      return result;
    },

    async close(): Promise<void> {
      if (phase === "closed") return;

      phase = "closed";

      // Snapshot before disposing: a link's own `dispose` removes its entry, so
      // iterating the maps directly would skip every other one.
      const open = [...links.values()].flatMap((byInstance) => [...byInstance.values()]);

      for (const handle of open) handle.dispose();

      links.clear();
      statusPosters.clear();
      prefsPosters.clear();
      workspace.dispose();
      searchHits.dispose();
      // A confirmed widening is a grant for this window; it must not outlive the
      // assembly that asked for it.
      searchScope.policy.reset();

      for (const subscription of installed.splice(0)) {
        try {
          subscription.dispose();
        } catch {
          log.event("HOST_UNSUBSCRIBE_FAILED", {});
        }
      }

      // Flushed before the panel lets go. The lifecycle abandons a webview whose
      // `close` outlives its slice of the teardown budget, and one of the two
      // must not be able to strand the other: a preference that was still inside
      // the write window has to reach the disk. The store refuses mutations from
      // here on, which is its documented closed state rather than a timer left
      // behind a host that is going away.
      await Promise.all([prefs.close(), draftSync.close()]);

      // After the documents, not before: a receipt published while the links are
      // still installed reaches panels that are about to be disposed, and one of
      // them could post into a document the host no longer owns.
      windowSyncs.dispose();

      await panel?.close();
    },
  };

  settingsActions = controllerHandle;
  settingsPageHandle = controllerHandle;
  openConversationPage = (target) => {
    controllerHandle.open("conversation", target);
  };

  openScheduleRunPage = (pageId, params) => {
    controllerHandle.open(pageId, params);
  };

  return controllerHandle;
}
