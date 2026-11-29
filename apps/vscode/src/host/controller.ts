/**
 * The composition root: the one place the parts in this directory are assembled
 * into a running shell.
 *
 * Every other module in `host/` takes its collaborators as injected arguments,
 * which is what makes each of them testable and none of them runnable alone.
 * This file supplies the arguments. It adds no capability of its own; its whole
 * value is the order things are created in, and one step of that order is a hard
 * constraint rather than a preference.
 *
 * The order, and why only this one works
 *
 *   1. The panel exists -- it owns the only message sink this host has.
 *   2. The outbox is bound to that panel's `postMessage`.
 *   3. The frame forwarder subscribes to the core's frames THROUGH the outbox.
 *   4. The command path is created over the same core and outbox.
 *   5. Only now is the child started.
 *
 *   Step 3 before step 5 is the constraint. The core subscribes to its engine and
 *   emits its first frame batch while it starts, before it answers `ready`; a
 *   forwarder installed afterwards therefore loses that batch, and the symptom is
 *   a panel that reports itself connected and then renders nothing. It was
 *   measured, not reasoned about, so a test here records the call order rather
 *   than the end state -- an end-state assertion cannot see this mistake.
 *
 * Lazy, then exactly once
 *
 *   `open()` starts the child at most once per activation, and a second call only
 *   reveals the panel that is already open. This is what keeps a window where
 *   nobody opened the panel free of a forked process and a spawned engine, which
 *   is the cost the lazy-activation design exists to avoid; a second start would
 *   also be a second engine over the same user data.
 *
 * Refusals are shown in the panel, never announced
 *
 *   A shell that cannot find an engine, has no tested build of one, or has no
 *   workspace folder still opens its panel and says so there. The editor's
 *   notification surface is deliberately unused: a toast that appears once and
 *   cannot be reopened is a worse home for "pick an engine directory" than a page
 *   that stays.
 *
 *   The wire message is `status`, which the panel already reads, and its phase
 *   word is the one the status bar rendered -- after that render it is the single
 *   spelling of the state in this process, so no second table here decides how a
 *   phase is named.
 *
 * What this file does not own
 *
 *   - Teardown order and the shutdown budget: `./lifecycle.ts`.
 *   - The editor's API: `../extension.ts` builds this assembly and passes the
 *     answers in, so nothing here imports `vscode`.
 *   - The engine's argv and environment: `./host-port.ts`.
 */

import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import {
  asPermissionMode,
  listConversationPage,
  type ConversationTarget,
  type PermissionMode,
} from "@haruyuki/core";
import { decideHomeSelection, type HomeDiscovery } from "@haruyuki/core/engine";

import { createPageLink } from "./page-link.js";
import { createPagePosters } from "./page-posters.js";
import { createSettingsLink, type SettingsPanelDeps } from "./settings-panel.js";
import { createSettingsBackend } from "./settings-backend.js";
import { createFirstTierBank } from "./settings-first-tier.js";
import { createTierVerifier } from "./settings-tier-verify.js";
import { createConversationChannel } from "./conversation-channel.js";
import { createHomeScopedChat, createHomeScopedFeed } from "./home-scoped-chat.js";
import { createConversationFeed } from "./conversation-feed.js";
import { abortPanelTurn } from "./panel-abort.js";
import { createPanelChat, type PanelChat } from "./panel-chat.js";
import { createPanelDrafts } from "./panel-drafts.js";
import { createPanelSender, type PanelCommandInvoker } from "./conversation-send.js";
import {
  CoreProcessHost,
  type CoreHost,
  type LogListener,
  type StatusListener,
} from "./core-host.js";
import { createPanelDraftSync } from "./draft-sync.js";
import { createPanelReloadSync } from "./reload-sync.js";
import { homeRefusalOf } from "./engine-failure.js";
import { isHomeClaimed } from "./home-claim.js";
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

import type { Controller, ControllerOptions, HomeSelectionOutcome } from "./controller-contract.js";
import { createControllerStart } from "./controller-start.js";
import type { PanelHost, PanelLink, PanelLinkFactory } from "./panel.js";
import { createPanelPrefsStore } from "./prefs.js";
import {
  createBindFence,
  createSettingsCoordinator,
  selectedConversation,
} from "./settings-coordinator.js";
import { createSecureInboundAnswerer } from "./secrets.js";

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

/** Build the assembly; nothing starts until its `open` is called. */
export function createController(options: ControllerOptions): Controller {
  const { log } = options;

  /** The next child's home; start paths read it at use, never capture it. */
  const defaultHome = defaultEngineHome(options.storageRoot);
  let activeHome = defaultHome;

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
    homeLoad ??= loadHomeSetting();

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

  // Which conversation the panel shows: one resolution per ready child.
  const conversation = createConversationFeed({
    invoke: (call) => core.invoke(call),
    log: (code, detail) => log.event(code, detail),
  });

  // The drafts live under the extension's global storage, beside the display
  // preferences and for the same reason: they have to outlive the panel.
  const drafts = createPanelDrafts({
    globalStorage: options.storageRoot,
    log: (code, detail) => log.event(code, detail),
  });

  const draftSync = createPanelDraftSync(drafts, (code) => log.event(code, {}));

  // The reload state, one per conversation for the whole window. Kept beside the
  // drafts because it is the same problem in a different vocabulary: two documents
  // showing one conversation have to agree, and this process is where they meet.
  const reloadSync = createPanelReloadSync((code) => log.event(code, {}));

  /** One conversation target, with an optional first-bind tier. */
  type PanelTarget = ConversationTarget & { readonly permissionMode?: PermissionMode };

  const firstTiers = createFirstTierBank(options.storageRoot);
  const firstTier = firstTiers.follow(() => servedHome());
  const verifyMode = createTierVerifier(core, () => settings.context().generation);
  const bindFence = createBindFence(
    () => servedHome(),
    () => settings.context().generation,
  );

  function makeChat(target: PanelTarget | null): PanelChat {
    return createPanelChat({
      sender: createPanelSender({
        invoke: (call) => core.invoke(call),
        firstTier,
        verifyMode,
        fence: bindFence,
      }),
      knownPair: () => target ?? conversation.identity,
      boundHome: {
        capture: () => servedHome(),
        current: (token) => token === servedHome(),
      },
      ...(target !== null ? {} : { adopt: conversation.adopt }),
      abort: (conversationId, agentId) =>
        abortPanelTurn(
          (call: Parameters<PanelCommandInvoker>[0]) => core.invoke(call),
          conversationId,
          (code, detail) => log.event(code, detail),
          agentId,
        ),
      drafts,
      log: (code, detail) => log.event(code, detail),
    });
  }
  let primaryChat = makeChat(null);
  const selectedChats = new Map<string, PanelChat>();

  function chatFor(target: PanelTarget | null): PanelChat {
    const primary = conversation.identity;
    if (
      target === null ||
      (target.agentId === primary?.agentId && target.conversationId === primary.conversationId)
    ) {
      return primaryChat;
    }

    const key = JSON.stringify([target.agentId, target.conversationId]);
    const chat = selectedChats.get(key) ?? makeChat(target);
    selectedChats.set(key, chat);
    return chat;
  }

  let phase: Phase = "idle";
  let starting: Promise<void> | null = null;

  /** The settings page's pair/generation; the generation is monotonic per start. */
  /** The explicitly opened conversation; settings follows it, not the primary. */
  let explicitConversation: { agentId: string; conversationId: string } | null = null;

  const settings = createSettingsCoordinator({
    core,
    identity: () =>
      homeTransition || homeWithoutLiveCore
        ? null
        : (explicitConversation ?? conversation.identity),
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

  /** Tell every open page's document; nothing happens while none is open. */
  const postStatus = (message: StatusMessage): void => {
    lastStatus = message;
    statusPosters.post(message);
  };

  /**
   * Tell the panel that is open what display preference is stored.
   *
   * A panel is a fresh document on every open and every reload, so this is the
   * only message that carries a choice from an earlier session. Posted when a
   * document announces itself -- the one moment it is certainly listening -- and
   * again when the store's load settles, because that load starts with the
   * assembly and a panel opened first can speak before the file is read.
   */
  function publishDisplayPrefs(): void {
    prefsPosters.post(storedDisplayPrefs((key) => prefs.get(key)));
  }

  void prefs.ready.then(publishDisplayPrefs);

  /** Subscriptions this file installed, unwound by `close`. */
  const installed: { dispose(): void }[] = [];

  /**
   * The open panels' directions, one per page and one per instance of it.
   *
   * Keyed rather than singular because the panel host can show several pages at
   * once, and keyed by instance as well because it can now show two documents of
   * one page. A single slot per page would let the second document's link replace
   * the first's, and the first tab would then be a connected document nobody was
   * posting to -- it would sit on a stale status forever.
   */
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

  const start = createControllerStart({
    options,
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
    if (phase === "started" && (!retry || options.status.state !== "failed")) {
      return Promise.resolve();
    }

    phase = "started";
    log.event("HOST_START_BEGIN", {});
    starting = ensureHomeLoaded()
      .then(() => start.startOnce())
      .then((started) => {
        coreStarted = started;
      })
      .finally(() => {
        starting = null;
      });

    return starting;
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
    },
  );

  settingsBackend.currentHome = () => servedHome();
  settingsBackend.createdAgent = (id, home) => firstTiers.forHome(home ?? servedHome()).add(id);
  settingsBackend.permissionModeLocked = async (id) =>
    (await firstTiers.forHome(servedHome()).state(id)) !== "configured";
  settingsBackend.conversationAvailable = () => !homeTransition && phase !== "closed";

  const pickHomeDirectory = options.editor?.pickHomeDirectory?.bind(options.editor);
  const confirmHome = options.editor?.confirmHome?.bind(options.editor);

  const settingsDeps: SettingsPanelDeps = {
    settings: settingsBackend,
    notices: settings.notices,
    actions: {
      inspectHomes: (pickedHome) => {
        if (settingsActions === null) {
          return Promise.reject(new Error("the settings panel is not ready"));
        }

        return settingsActions.inspectHomes(pickedHome);
      },
      selectHome: (home) => {
        if (settingsActions === null) {
          return Promise.reject(new Error("the settings panel is not ready"));
        }

        return settingsActions.selectHome(home);
      },
    },
    ...(pickHomeDirectory === undefined ? {} : { pickDirectory: pickHomeDirectory }),
    ...(confirmHome === undefined ? {} : { confirmHome }),
    log,
  };

  /** The two directions for one page's panel, installed the moment it exists. */
  const link: PanelLinkFactory = (concrete, pageId, instanceKey, params): PanelLink => {
    // The settings page speaks its own narrow family; every other page keeps
    // the conversation-shaped link it has always had.
    if (pageId === "settings") {
      // A page opened over an already-settled conversation needs the child to
      // hold the same pair before its first settings action arrives.
      settings.notify();
      return createSettingsLink(settingsDeps, concrete);
    }

    const pageHome = servedHome();
    const agentId = params?.["agentId"];
    const conversationId = params?.["conversationId"];
    const permissionMode = asPermissionMode(params?.["permissionMode"]);
    const target: PanelTarget | null =
      typeof agentId === "string" &&
      agentId !== "" &&
      typeof conversationId === "string" &&
      conversationId !== ""
        ? {
            agentId,
            conversationId,
            ...(permissionMode === null ? {} : { permissionMode }),
          }
        : null;
    const feed =
      target === null
        ? conversation
        : createHomeScopedFeed(
            () => servedHome(),
            pageHome,
            createConversationFeed({
              target,
              invoke: (call) => core.invoke(call),
              log: (code, detail) => log.event(code, detail),
            }),
          );
    return createPageLink(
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
          // The shared replay cell is what a page opened later is told on
          // arrival. The last page to speak wins, which is what "the status
          // bar's word" means.
          lastStatus = message;
        },
        handleAction: start.handleAction,
        ...(pageId !== "conversation"
          ? {}
          : {
              draftSync,
              reloadSync,
              writable: () => concrete.active !== false,
            }),
        chat: createHomeScopedChat(() => servedHome(), pageHome, {
          send: (text) => chatFor(target).send(text),
          stop: () => chatFor(target).stop(),
          readDraft: () => chatFor(target).readDraft(),
          writeDraft: (text) => chatFor(target).writeDraft(text),
        }),
      },
      { announcementOf: bridgeAnnouncementOf, applyDisplayPrefsChange, actionOf },
      concrete as never,
      pageId,
      instanceKey,
    );
  };

  /** One status snapshot from the child, to both sinks. */
  const onStatus: StatusListener = (snapshot) => {
    if (snapshot.phase === "failed") {
      coreStarted = false;
      primaryChat = makeChat(null);
      selectedChats.clear();
    }

    // A stopped child is gone too. It is not a failure the user must see, but
    // the next start still owes a clean state and no stop call.
    if (snapshot.phase === "stopped") coreStarted = false;

    // Every command waiting on the child that just ended is now unanswerable, and
    // the panels must stop showing it as running. A settled result is left alone:
    // it is a fact about a process that already answered, not a request.
    if (snapshot.phase === "failed" || snapshot.phase === "stopped") reloadSync.failAll();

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

  const controllerHandle: Controller = {
    prefs,
    onConversationChanged: conversation.subscribe,
    activeConversation: () => panel?.activeConversation?.(),

    homePath: () => activeHome,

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
            primaryChat = makeChat(null);
            selectedChats.clear();
            reloadSync.failAll();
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

          // The old panels were opened against the previous home's agent ids. Drop
          // their targets; a later send must re-resolve instead of binding an id
          // the new engine may reuse for a different agent.
          explicitConversation = null;
          selectedChats.clear();
          primaryChat = makeChat(null);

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

          if (!isClosed()) settings.notify();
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

      // An explicitly opened conversation becomes settings' hand-off pair; a
      // default open clears it so the feed's primary pair is used again.
      if (pageId === "conversation") {
        const next = selectedConversation(params);

        if (
          next?.agentId !== explicitConversation?.agentId ||
          next?.conversationId !== explicitConversation?.conversationId
        ) {
          explicitConversation = next;
          settings.notify();
        }
      }

      // The panel first, always: its outbox must exist before the child emits.
      panel ??= options.createPanel(link);

      const openHome = pageId === "conversation" ? servedHome() : undefined;

      if (column === undefined) panel.open(pageId, params, undefined, openHome);
      else panel.open(pageId, params, column, openHome);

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
      reloadSync.dispose();

      await panel?.close();
    },
  };

  settingsActions = controllerHandle;
  settingsPageHandle = controllerHandle;

  return controllerHandle;
}
