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

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { listConversationPage } from "@haruyuki/core";
import { decideHomeSelection, type HomeDiscovery } from "@haruyuki/core/engine";

import { createPageLink, type ConversationPageLinkDeps } from "./page-link.js";
import { createPagePosters } from "./page-posters.js";
import { createSettingsLink } from "./settings-panel.js";
import { createSettingsSession } from "./settings-origin.js";
import { withConversationSettings } from "./conversation-settings-link.js";
import { createControllerSettingsDeps } from "./controller-settings-deps.js";
import { createCompactionSettingsDispatch } from "./compaction-settings-dispatch.js";
import { createSettingsBackend } from "./settings-backend.js";
import { canonicalHomeKey, createFirstTierBank } from "./settings-first-tier.js";
import { createTierVerifier } from "./settings-tier-verify.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createHomeScopedChat, createHomeScopedFeed } from "./home-scoped-chat.js";
import { createConversationFeed } from "./conversation-feed.js";
import { createControllerChats } from "./controller-chats.js";
import { createPanelDrafts } from "./panel-drafts.js";
import {
  CoreProcessHost,
  type CoreHost,
  type LogListener,
  type StatusListener,
} from "./core-host.js";
import { createPanelDraftSync } from "./draft-sync.js";
import { createPanelWindowSyncs } from "./window-syncs.js";
import { homeRefusalOf } from "./engine-failure.js";
import { isHomeClaimed, waitForHomeRelease } from "./home-claim.js";
import { createVSCodeHostPort, defaultEngineHome } from "./host-port.js";
import {
  actionOf,
  applyDisplayPrefsChange,
  bridgeAnnouncementOf,
  storedDisplayPrefs,
  type DisplayPrefsPublished,
  type ReportedFailure,
  type StatusMessage,
} from "./panel-messages.js";
import type { PageId } from "@haruyuki/ui";

import type {
  Controller,
  ControllerOptions,
  HomeSelectionOutcome,
  WorkspaceConnection,
  WorkspaceController,
} from "./controller-contract.js";
import { createControllerStart } from "./controller-start.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "./panel.js";
import { createPanelPrefsStore } from "./prefs.js";
import { pageTargetOf, type PageTarget } from "./page-target.js";
import {
  createBindFence,
  createSettingsCoordinator,
  selectedConversation,
} from "./settings-coordinator.js";
import { createSecureInboundAnswerer } from "./secrets.js";
import { createWorkspaceActionFence } from "./workspace-conversation-action-fence.js";
import { createWorkspaceRuntime } from "./workspace-runtime.js";
import { controllerConversationCommands } from "./controller-conversation-commands.js";
import {
  createCoreModCommandAsk,
  createPanelModCommandWiring,
} from "./panel-mod-command-wiring.js";
import { clearSupportOf, decideLocalClear } from "./local-backend-clear.js";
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

/** Where the assembly is in its own lifecycle. */
type Phase = "idle" | "started" | "closed";

export function createController(options: ControllerOptions): WorkspaceController {
  const { log } = options;

  /** The next child's home; start paths read it at use, never capture it. */
  const defaultHome = defaultEngineHome(options.storageRoot);
  let activeHome = defaultHome;
  let initialHome = defaultHome;

  /** The home a trial is probing, before adoption and while status reports it. */
  let trialHome: string | null = null;
  /** Whether a home selection owns the core through trial and rollback. */
  let homeTransition = false;
  /** Serializes confirmed selections even after the settings panel is replaced. */
  let homeSelecting = false;

  /** The home the running child actually serves: the trial before adoption. */
  const servedHome = (): string => trialHome ?? activeHome;

  /** One persisted-choice read per activation; cached even on failure. */
  let homeLoad: Promise<void> | null = null;

  /** Read and validate the persisted choice. Nothing is written here. */
  async function loadHomeSetting(): Promise<void> {
    const store = options.homeSettings;

    if (store === undefined) return;

    let stored: string | undefined;

    try {
      stored = await store.read();
    } catch (error) {
      // The default is still a usable home, so the start proceeds. The log line
      // is what tells a user why their saved choice was not honoured.
      log.failure("HOST_HOME_READ_FAILED", error);

      return;
    }

    if (stored === undefined) return;

    // A relative path would be resolved against two different working
    // directories by the host and the child. Ignoring it here keeps the default
    // reproducible; the setting itself is left untouched for the user to fix.
    if (!isAbsolute(stored)) {
      log.event("HOST_HOME_SETTING_IGNORED", {});

      return;
    }

    activeHome = stored;
  }

  /** @returns a promise that settles once the persisted choice was read */
  function ensureHomeLoaded(): Promise<void> {
    homeLoad ??= loadHomeSetting().then(() => {
      initialHome = activeHome;
    });

    return homeLoad;
  }

  /** Write the default as empty, since its storage root can move. */
  async function persistHome(home: string): Promise<void> {
    const store = options.homeSettings;

    if (store === undefined) {
      throw new Error("no persisted home store is wired");
    }

    await store.write(home === defaultHome ? "" : home);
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
    engineHome: () => trialHome ?? activeHome,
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
    home: () => initialHome,
    log: (code, detail) => log.event(code, detail),
  });

  const draftActivation = () => ({
    home: canonicalHomeKey(servedHome()),
    generation: settings.context().generation,
  });
  const draftSync = createPanelDraftSync(drafts, (code) => log.event(code, {}), {
    activation: () => (homeTransition ? null : draftActivation()),
  });
  const actionFence = createWorkspaceActionFence({
    scope: () => (workspaceConnection().phase === "connected" ? draftActivation() : null),
    log: (code, detail) => log.event(code, detail),
  });

  const windowSyncs = createPanelWindowSyncs((code) => log.event(code, {}));
  const { reload: reloadSync } = windowSyncs;

  const firstTiers = createFirstTierBank(options.storageRoot);
  const firstTier = firstTiers.follow(() => servedHome());
  const verifyMode = createTierVerifier(core, () => settings.context().generation);
  const bindFence = createBindFence(
    () => servedHome(),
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
    servedHome,
    drafts,
    log: (code, detail) => log.event(code, detail),
  });

  let phase: Phase = "idle";
  let starting: Promise<void> | null = null;

  /** The settings page's subject: the conversation pane it was opened from. */
  const settingsSession = createSettingsSession({
    connection: workspaceConnection,
    canonicalHome: canonicalHomeKey,
    windowIdentity: () => conversation.identity,
    unavailable: () => homeTransition || homeWithoutLiveCore,
    notify: () => settings.notify(),
  });

  const settings = createSettingsCoordinator({
    core,
    identity: settingsSession.identity,
    prefs,
  });

  /** Whether a child is running; `phase` only records that a start was attempted. */
  let coreStarted = false;
  /** A rollback that could not restart the previous child leaves no scope to bind. */
  let homeWithoutLiveCore = false;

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
    available: () => !homeTransition && !isClosed(),
    core,
    log,
  });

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

  const start = createControllerStart({
    options: {
      ...options,
      onStarted(host, dir) {
        coreStarted = true;
        options.onStarted?.(host, dir);
        workspace.notify();
      },
    },
    core,
    conversation,
    paths: port.paths,
    home: () => servedHome(),
    env: options.env ?? process.env,
    osHomeDir: options.homeDir ?? homedir(),
    capabilities: port.capabilities,
    log,
    isClosed,
    nextGeneration: settings.nextGeneration,
    postStatus,
    lastStatus: () => lastStatus,
  });

  function startForEntry(retry = false): Promise<void> {
    if (phase === "closed") return Promise.resolve();
    if (starting !== null) return starting;
    const state = options.status.state;
    if (phase === "started" && (!retry || (state !== "failed" && state !== "disconnected"))) {
      return Promise.resolve();
    }

    phase = "started";
    log.event("HOST_START_BEGIN", {});
    starting = ensureHomeLoaded()
      .then(() => (state === "disconnected" ? core.stop() : undefined))
      .then(() => start.startOnce())
      .then(async (started) => {
        const heldHome = lastStatus?.failure?.homeInUse?.homeDir;
        if (
          !started &&
          heldHome !== undefined &&
          (await waitForHomeRelease(
            heldHome,
            () => !isClosed() && !homeTransition && heldHome === servedHome(),
          ))
        )
          started = await start.startOnce();
        coreStarted = started;
      })
      .finally(() => {
        starting = null;
      });

    return starting;
  }

  function workspaceConnection(): WorkspaceConnection {
    const detail = lastStatus?.failure?.detail;
    const state = options.status.state;
    return {
      home: canonicalHomeKey(activeHome),
      generation: settings.generation(),
      phase: homeTransition || (state === "connected" && !coreStarted) ? "starting" : state,
      ...(homeTransition || detail === undefined ? {} : { detail }),
    };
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

        return !homeTransition && phase === "started" && options.status.state === "connected";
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

  settingsBackend.currentHome = () => servedHome();
  // The same cell the page's scope comes from, so a stale pane cannot stamp a
  // live connection the page is not looking at.
  settingsBackend.compactionScope = () => settingsSession.compactionScope();
  settingsBackend.createdAgent = (id, home) => firstTiers.forHome(home ?? servedHome()).add(id);
  settingsBackend.permissionModeLocked = async (id) =>
    (await firstTiers.forHome(servedHome()).state(id)) !== "configured";
  settingsBackend.conversationAvailable = () => !homeTransition && phase !== "closed";

  const settingsDeps = createControllerSettingsDeps({
    settings: settingsBackend,
    notices: settings.notices,
    compaction,
    actions: () => settingsActions,
    editor: options.editor,
    log,
  });

  /** The two directions for one page's panel, installed the moment it exists. */
  const link: PanelLinkFactory = (concrete, pageId, instanceKey, params): PanelLink => {
    // The settings page speaks its own narrow family; every other page keeps
    // the conversation-shaped link it has always had.
    if (pageId === "settings") {
      // A page opened over an already-settled conversation needs the child to
      // hold the same pair before its first settings action arrives.
      settings.notify();
      return createSettingsLink(settingsDeps, concrete, options.editor);
    }

    const pageHome = servedHome();
    // A params record that names only a conversation still binds the page to it,
    // taking the agent from the window's served pair -- see `./page-target.js`.
    // Passing no target is what shared the window's feed with a page that named
    // another conversation, so its figures came from the wrong one.
    const target: PageTarget | null = pageTargetOf(params, conversation.identity);
    const pane = target === null ? null : { home: pageHome, ...target };
    const feed =
      target === null
        ? conversation
        : createHomeScopedFeed(
            () => servedHome(),
            pageHome,
            createConversationFeed({
              target,
              invoke: (call) => core.invoke(call),
              generation: () => settings.context().generation,
              log: (code, detail) => log.event(code, detail),
            }),
          );
    const conversationLink = createPageLink(
      {
        core,
        conversation: feed,
        prefs,
        log,
        statusPosters,
        prefsPosters,
        links,
        publishDisplayPrefs,
        lastStatus: () => lastStatus,
        rememberStatus: (message) => {
          // Replay the latest status when a page opens.
          lastStatus = message;
        },
        handleAction: start.handleAction,
        ...(pageId !== "conversation"
          ? {}
          : ({
              draftSync,
              draftActivation: () =>
                canonicalHomeKey(pageHome) === canonicalHomeKey(servedHome())
                  ? draftActivation()
                  : null,
              actionFence,
              reloadSync,
              commands: modCommands.join(
                controllerConversationCommands({
                  core,
                  conversation: feed,
                  status: () => lastCoreStatus,
                  current: options.conversationCommands,
                }),
              ),
              modelSync: windowSyncs.model,
              writable: () => concrete.active !== false,
            } satisfies ConversationPageLinkDeps)),
        chat: createHomeScopedChat(() => servedHome(), pageHome, {
          send: (text, attachments) => chats.chatFor(target).send(text, attachments),
          stop: () => chats.chatFor(target).stop(),
          readDraft: () => chats.chatFor(target).readDraft(),
          writeDraft: (text) => chats.chatFor(target).writeDraft(text),
        }),
      },
      { announcementOf: bridgeAnnouncementOf, applyDisplayPrefsChange, actionOf },
      concrete as never,
      pageId,
      instanceKey,
    );

    // A conversation document asks the settings family too, under the page's link.
    return withConversationSettings(conversationLink, settingsDeps, concrete, options.editor, pane);
  };

  /** One status snapshot from the child, to both sinks. */
  const onStatus: StatusListener = (snapshot) => {
    lastCoreStatus = snapshot;

    if (snapshot.phase === "failed") {
      coreStarted = false;
      chats.reset();
    }

    // A stopped child is gone too. It is not a failure the user must see, but
    // the next start still owes a clean state and no stop call.
    if (snapshot.phase === "stopped") coreStarted = false;

    // Every command waiting on the child that just ended is now unanswerable, and
    // the panels must stop showing it as running. A settled result is left alone:
    // it is a fact about a process that already answered, not a request.
    if (snapshot.phase === "failed" || snapshot.phase === "stopped") windowSyncs.failAll();

    // A ready edge changes the generation; a failure or stop changes what the
    // next start will answer. Either way an open settings document must not keep
    // drawing the previous connection until its reader clicks something.
    settings.notify();

    // The status bar owns the phase-to-word mapping, so nothing here repeats it.
    options.status.apply(snapshot);

    // A phase change is the only warning this host gets that the child is gone.
    log.event("CORE_STATUS", {
      phase: snapshot.phase,
      ...(snapshot.failure === undefined ? {} : { kind: snapshot.failure.kind }),
    });

    // The child's own failure is forwarded whole. It is the crash and
    // start-failed case, and the panel has to be able to render it: the phase
    // alone would leave the error surface with a heading and no facts.
    //
    // The one thing added here is the held-home name. A refused home arrives as
    // a plain start failure because the frozen engine taxonomy has no code for
    // it; the panel can only name the cause if this process says which failure
    // it was, and the evidence is on disk rather than in the sentence.
    const refusalHome = trialHome ?? activeHome;

    const failure: ReportedFailure | undefined =
      snapshot.failure === undefined
        ? undefined
        : {
            ...snapshot.failure,
            ...homeRefusalOf(snapshot.failure, refusalHome, isHomeClaimed(refusalHome)),
          };

    postStatus({
      kind: "status",
      phase: options.status.state,
      clear: clearSupportOf(decideLocalClear(lastCoreStatus)),
      ...(failure === undefined ? {} : { failure }),
    });
  };

  /** One log line from the child, tagged so a pasted log names its source. */
  const onLog: LogListener = (entry) => {
    log.write(`[core] ${entry.line}`);
  };

  installed.push({ dispose: core.onStatus(onStatus) });
  installed.push({ dispose: core.onLog(onLog) });
  installed.push({ dispose: conversation.subscribe(settings.notify) });

  const controllerHandle: WorkspaceController = {
    prefs,
    workspace,
    onConversationChanged: conversation.subscribe,
    activeConversation: () => panel?.activeConversation?.(),
    panelHost: () => (panel ??= options.createPanel(link)),
    openConversationSettings(home, agentId, conversationId) {
      if (homeTransition || isClosed() || home !== workspace.connection().home) return;

      // The band names one conversation in this home, already checked live.
      settingsSession.follow({ home, agentId, conversationId });
      controllerHandle.open("settings");
    },

    homePath: () => activeHome,
    loadedHomePath: async () => {
      await ensureHomeLoaded();
      return activeHome;
    },

    async inspectHomes(pickedHome?: string): Promise<HomeDiscovery> {
      await ensureHomeLoaded();

      const picked = typeof pickedHome === "string" ? pickedHome.trim() : "";

      if (picked !== "" && !isAbsolute(picked)) {
        throw new TypeError(`a picked home must be absolute: ${picked}`);
      }

      // Read-only by construction: the discovery probes directories and returns
      // a view. No child is started and no setting is written here.
      return start.inspectHomes(picked === "" ? undefined : picked);
    },

    async selectHome(home: string): Promise<HomeSelectionOutcome> {
      if (phase === "closed") {
        return { kind: "kept", reason: "closed", home: activeHome };
      }

      if (homeSelecting) {
        return { kind: "kept", reason: "busy", home: activeHome };
      }

      homeSelecting = true;

      try {
        // Answer with the home the shell would start in, not the cell default.
        await ensureHomeLoaded();

        const candidate = typeof home === "string" ? home.trim() : "";

        // A dismissed picker answers nothing; the entry simply does not call this
        // method. An empty string is kept as the same no-op so a caller that does
        // call it cannot accidentally adopt the process's working directory.
        if (candidate === "") {
          return { kind: "kept", reason: "cancelled", home: activeHome };
        }

        if (!isAbsolute(candidate)) {
          return { kind: "kept", reason: "not-offered", home: activeHome };
        }

        if (options.homeSettings === undefined) {
          return { kind: "kept", reason: "not-configured", home: activeHome };
        }

        // A start already running is the current selection's start. Let it settle
        // before deciding whether the old child has to be stopped.
        if (starting !== null) {
          try {
            await starting;
          } catch {
            // The start path reports its own refusal; this call only waits for it.
          }
        }

        if (isClosed()) {
          return { kind: "kept", reason: "closed", home: activeHome };
        }

        const discovery = await start.inspectHomes(candidate);
        const decision = decideHomeSelection(discovery, { kind: "confirm", path: candidate });

        if (isClosed()) {
          return { kind: "kept", reason: "closed", home: activeHome };
        }

        if (decision.kind !== "adopted") {
          return {
            kind: "kept",
            reason: decision.kind === "refused" ? decision.refusal : "cancelled",
            home: activeHome,
          };
        }

        const target = decision.selection.path;
        const previous = activeHome;
        const hadChild = coreStarted;

        homeTransition = true;
        workspace.notify();
        settings.notify();

        try {
          phase = "started";

          if (hadChild) {
            try {
              await core.stop();
            } catch (error) {
              // The old child may still be alive. Its home is different from the
              // candidate's, so the trial start is still safe, but the failure is
              // kept rather than hidden.
              log.failure("HOST_HOME_STOP_FAILED", error);
            }

            coreStarted = false;

            // A new child resolves its own conversation. Drop the old pair's chat
            // and any receipt that was waiting on the old command channel.
            chats.reset();
            windowSyncs.failAll();
          }

          if (isClosed()) {
            activeHome = previous;

            return { kind: "kept", reason: "closed", home: activeHome };
          }

          // Old-home tabs must be gone before candidate frames; settings stays.
          panel?.closePage?.("conversation");

          let candidateStarted = false;

          trialHome = target;
          starting = start.startOnce(target).then((started) => {
            candidateStarted = started;
            coreStarted = started;

            if (started) homeWithoutLiveCore = false;
          });

          try {
            await starting;
          } catch (error) {
            // `startOnce` answers refusals as `false`; a throw here would be a bug
            // above it, and the trial still has to restore the previous selection.
            log.failure("HOST_HOME_START_FAILED", error);
            coreStarted = false;
          } finally {
            starting = null;
            trialHome = null;
          }

          if (!candidateStarted) {
            const detail = lastStatus?.failure?.detail;

            activeHome = previous;

            // Put the engine back where it was: the user tried another home, and a
            // failed trial must not leave them without the sessions they had.
            if (hadChild && !isClosed()) {
              try {
                coreStarted = await start.startOnce(previous);
              } catch (error) {
                log.failure("HOST_HOME_RESTORE_FAILED", error);
                coreStarted = false;
                homeWithoutLiveCore = true;
              }

              if (!coreStarted) log.event("HOST_HOME_RESTORE_FAILED", {});
              else homeWithoutLiveCore = false;
            }

            return {
              kind: "kept",
              reason: "start-failed",
              home: activeHome,
              ...(detail === undefined ? {} : { detail }),
            };
          }

          activeHome = target;

          // The old panels were opened against the previous home's agent ids; the
          // settings subject was captured in that home and is dropped with them.
          settingsSession.clear();
          chats.reset();

          // A close that landed while the trial child was booting must not let this
          // method write a setting into a shell that is already going away.
          if (isClosed()) {
            try {
              await core.stop();
            } catch (error) {
              log.failure("HOST_HOME_STOP_FAILED", error);
            }

            coreStarted = false;
            activeHome = previous;

            return { kind: "kept", reason: "closed", home: activeHome };
          }

          try {
            // Persistence is part of the decision, not a formality: a home the next
            // activation will not read is not adopted, even though this child is
            // already running in it.
            await persistHome(target);
          } catch (error) {
            log.failure("HOST_HOME_SAVE_FAILED", error);

            try {
              await core.stop();
            } catch (stopError) {
              log.failure("HOST_HOME_STOP_FAILED", stopError);
            }

            coreStarted = false;
            activeHome = previous;

            // Best effort: the failed write may have left the previous value
            // untouched, or may have written nothing at all. Writing it back is the
            // only restoration this process can attempt.
            try {
              await persistHome(previous);
            } catch (restoreError) {
              log.failure("HOST_HOME_SAVE_RESTORE_FAILED", restoreError);
            }

            if (hadChild && !isClosed()) {
              try {
                coreStarted = await start.startOnce(previous);
              } catch (restoreError) {
                log.failure("HOST_HOME_RESTORE_FAILED", restoreError);
                coreStarted = false;
                homeWithoutLiveCore = true;
              }

              if (coreStarted) homeWithoutLiveCore = false;
            }

            return { kind: "kept", reason: "save-failed", home: activeHome };
          }

          return { kind: "adopted", home: activeHome };
        } finally {
          homeTransition = false;

          if (!isClosed()) {
            settings.notify();
            workspace.notify();
          }
        }
      } finally {
        homeSelecting = false;
      }
    },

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
      if (homeTransition && pageId === "conversation") return;

      const host = controllerHandle.panelHost();

      // A conversation opened on an explicit pair is that pair's page; one opened
      // with no pair is the window's, which is the settings fallback.
      if (pageId === "conversation") {
        const pair = selectedConversation(params);

        // A tab opened while the stored home is loading must not capture the default.
        const home = workspaceConnection().phase === "connected" ? servedHome() : undefined;

        settingsSession.follow(
          pair === null ? null : { ...(home === undefined ? {} : { home }), ...pair },
        );
      } else if (pageId === "settings") {
        // The pane the request came from is the subject. Read before the settings
        // tab is created, because creating it moves the active tab.
        const pane = host.activeConversationScope?.() ?? null;

        if (pane !== null) settingsSession.follow(pane);
      }

      const openHome = pageId === "conversation" || pageId === "context" ? servedHome() : undefined;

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

  return controllerHandle;
}
