/**
 * The extension host entry that VS Code loads.
 *
 * `activate` registers the output channel, status item, commands and tree.
 * The controller starts the core and engine when the conversation tree becomes
 * visible or a panel is opened. A window with neither surface stays idle.
 *
 * The panel is installed here, built elsewhere
 *   Opening the panel is a `WebviewPanel`, a document and a CSP, and those live
 *   in `./host/panel.ts`. This file declares the seam it arrives through --
 *   `setPanelOpener` -- installs the host during activation and calls it.
 *   Constructing the host starts nothing: it joins two URIs and reads no
 *   document, so the panel itself is still created only when a command or a tree
 *   item asks for it. A build that installs no opener would say so in the log
 *   and open nothing, which is why the seam stays optional.
 *
 * The activity bar opens one workspace view and the native conversation tree.
 * The workspace view and palette use the same workspace commands.
 */

import { mkdirSync } from "node:fs";
import { homedir } from "node:os";

import * as vscode from "vscode";

import { createTranslator, type PageId } from "@haruyuki/ui";

import { createAgentCommandAssembly } from "./host/agent-command-assembly.js";
import { installVSCodeAutostart } from "./host/autostart-wiring.js";
import { createController, type ControllerEditor } from "./host/controller.js";
import { createConversationTree } from "./host/conversation-tree.js";
import { registerDomainCommands } from "./host/domain-commands.js";
import { createDreamCommand } from "./host/dream-command.js";
import {
  confirmAgentCommand,
  confirmMaintenanceRecompile,
  confirmMaintenanceStop,
  pickAgentPreset,
} from "./host/editor-dialogs.js";
import { createVSCodeEngineSettings } from "./host/engine-source.js";
import {
  currentMaintenancePanelCommands,
  currentPanelCommandDispatch,
  currentRecallCommandDispatch,
  currentSessionDispatcher,
  currentSessionPanelCommands,
  currentShellLog,
  currentStatusBar,
  forgetActivationHandles,
  setAgentCommandAssembly,
  setCoreHost,
  setMaintenancePanelCommands,
  setPanelCommandDispatch,
  setRecallCommandDispatch,
  setSessionDispatcher,
  setSessionPanelCommands,
  setShellLog,
  setStatusBar,
  takeCoreHost,
} from "./host/extension-state.js";
import { createVSCodeHomeSettings } from "./host/home-settings.js";
import { createLifecycle, type Lifecycle } from "./host/lifecycle.js";
import { createShellLog } from "./host/log.js";
import {
  createMaintenanceCommandWiring,
  type MaintenanceCommandWiring,
} from "./host/maintenance-command-wiring.js";
import { createRecordsEntry, type RecordsEntry } from "./host/maintenance-records-entry.js";
import { createMaintenanceRefresh } from "./host/maintenance-refresh.js";
import { createPanelActionEditor } from "./host/panel-action-editor.js";
import { createPanelCommandChain } from "./host/panel-command-chain.js";
import { createPanelCommandOwnerList } from "./host/panel-command-owners.js";
import { createPanelHost, type PanelLinkFactory, type PanelTitles } from "./host/panel.js";
import {
  currentPanelOpener,
  setPanelOpener,
  takePanelOpener,
  type PanelOpener,
} from "./host/panel-entry.js";
import { createRecallCommandDispatch } from "./host/recall-command-dispatch.js";
import { createSearchCommand } from "./host/search-command.js";
import { createStatusBar } from "./host/status.js";
import { createWorkspaceFeature } from "./host/workspace-feature.js";
import { createConversationTreeCommands } from "./host/workspace-conversation-tree-commands.js";
import {
  createSessionPanelDispatch,
  createWorkspaceSessionCommandWiring,
  type SessionPanelDispatch,
  type WorkspaceSessionDispatcher,
} from "./host/workspace-session-command-wiring.js";
import {
  CONVERSATION_ACTION_REASONS,
  PAGE_UNAVAILABLE_REASONS,
  createWorkspaceCommands,
} from "./host/workspace-commands.js";
import { createWorkspaceFirstConversation } from "./host/workspace-first-conversation.js";
import { COMMAND_OPEN_DREAM, COMMAND_OPEN_SEARCH, OUTPUT_CHANNEL_NAME } from "./shared/channels.js";
import { PANEL_PAGE_DECLARATIONS } from "./shared/panel-pages.js";
import { APP_VERSION } from "./shared/version.js";

export type { PanelOpener } from "./host/panel-entry.js";
export {
  openPanel,
  openPanelBeside,
  openPanelPage,
  openSettingsPanel,
  setPanelOpener,
} from "./host/panel-entry.js";
export { setCoreHost } from "./host/extension-state.js";

/**
 * The session commands this activation built.
 *
 * Exported so the assembly that owns the panel's command channel can hand it to
 * the pages, instead of rebuilding the verbs over a second set of seams.
 *
 * @returns the dispatcher, or `undefined` before activation or after teardown
 */
export function sessionCommandDispatcher(): WorkspaceSessionDispatcher | undefined {
  return currentSessionDispatcher();
}

/**
 * The panel channel's dispatcher for the session paths.
 *
 * Exported for the same reason as {@link sessionCommandDispatcher}: the panel
 * host is assembled elsewhere, and this is the one object it should install.
 *
 * @returns the dispatcher, or `undefined` before activation or after teardown
 */
export function sessionPanelCommands(): SessionPanelDispatch | undefined {
  return currentSessionPanelCommands();
}

/**
 * The panel channel's dispatcher for the maintenance paths.
 *
 * Exported for the same reason as {@link sessionPanelCommands}: the composed
 * channel is assembled in this file, and a surface or a test that needs to know
 * which maintenance paths this activation carries reads it here instead of
 * rebuilding the wiring over a second set of seams.
 *
 * @returns the dispatcher, or `undefined` before activation or after teardown
 */
export function maintenancePanelCommands(): MaintenanceCommandWiring | undefined {
  return currentMaintenancePanelCommands();
}

/**
 * The hidden-record entry this shell can offer a maintenance command.
 *
 * The settings page follows the active conversation pane, so the entry reads
 * that pane at press time and refuses a pair it does not match: opening the page
 * for another conversation would show a different agent's hidden records. The
 * page is opened exactly as the native entries do, at its `records` route, with
 * a token that makes each entry a new landing.
 *
 * @param controller the workspace controller, for its panel host and its pages
 * @returns the opener the maintenance wiring calls
 */
function createSettingsRecordsEntry(controller: ReturnType<typeof createController>): RecordsEntry {
  return createRecordsEntry({
    activeScope: () => {
      const pane = controller.panelHost().activeConversationScope?.() ?? null;

      return pane === null ? null : { agentId: pane.agentId, conversationId: pane.conversationId };
    },
    openSettings: (params) => {
      controller.open("settings", params);
    },
  });
}

/**
 * The panel actions that need an editor surface.
 *
 * The ones that only move the controller's own state never reach here; what does
 * is a request for something only the editor can show -- its settings page, a
 * folder picker, the log channel. A request this build does not answer is logged
 * rather than swallowed, so a button that does nothing says so somewhere.
 *
 * @param action the action the panel sent
 */
function handlePanelAction(action: string): void {
  const log = currentShellLog();

  switch (action) {
    case "openSettings":
      void vscode.commands.executeCommand("workbench.action.openSettings", "haruyuki.enginePath");

      return;

    case "openLogs":
      log?.show();

      return;

    default:
      log?.event("PANEL_ACTION_UNHANDLED", { action });
  }
}

/**
 * The editor surfaces the controller's panel actions reach.
 *
 * Truncated to a call because the object itself moved to a module of its own: this
 * file is the window's composition root, and every dialog added here would be another
 * line in the file every command also grows.
 */
const panelActionEditor: ControllerEditor = createPanelActionEditor();

/**
 * The tab title of every page this build draws.
 *
 * Read from the same declarations the picker lists, so a row and its tab cannot
 * name one page differently. The sentence itself is the shared catalogue's,
 * translated in the editor's language: a literal here would be the one English
 * word in a translated editor.
 *
 * @param locale `vscode.env.language`
 * @returns the titles, keyed by page id
 */
function panelTitles(locale: string): PanelTitles {
  const t = createTranslator(locale);
  const entries = PANEL_PAGE_DECLARATIONS.map((page) => [page.id, t(page.titleKey)] as const);

  return Object.fromEntries(entries);
}

/**
 * Activate the extension.
 *
 * Everything it does is registration: no child process, no port, no engine
 * lookup. See the file comment for why that is a rule rather than a preference.
 *
 * @param context the extension context VS Code hands over
 */
export function activate(context: vscode.ExtensionContext): void {
  const channel = vscode.window.createOutputChannel(OUTPUT_CHANNEL_NAME);
  const log = createShellLog({ channel });

  setShellLog(log);
  log.event("EXTENSION_ACTIVATED", { appVersion: APP_VERSION });

  // The diagnostic sink every wiring's log half receives; the handle is not a call.
  const report = (code: string, fields?: Record<string, unknown>) => log.event(code, fields);

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  const status = createStatusBar({
    item,
    // The editor's own language, not the panel's: the item is drawn in the
    // editor's chrome, so it has to speak what the rest of that chrome speaks.
    locale: vscode.env.language,
    log: report,
  });

  setStatusBar(status);

  // The assembly itself. Built here but started later: constructing it builds a
  // host port, a secret store and two subscriptions, and starts no process, so
  // activation still costs nothing and the seam is filled by the time any entry
  // point can be reached. `open` is what forks the child, and it does so once.
  const controller = createController({
    extensionPath: context.extensionUri.fsPath,
    secrets: context.secrets,
    storageRoot: context.globalStorageUri.fsPath,
    // VS Code documents `globalStorageUri` as a directory the extension creates,
    // so the parent and its four roots are made before anything uses them. The
    // engine's token file is written from the core child, which cannot ask the
    // shell to create a directory, so a missing root there is a start failure
    // with nothing on screen to explain it.
    ensureDirectory: (absPath) => {
      mkdirSync(absPath, { recursive: true });
    },
    toFileUri: (absPath) => vscode.Uri.file(absPath),
    locale: vscode.env.language,
    // Read at every start, not captured at activation: activation happens on the
    // first view or command, which can precede the user opening a folder. The
    // array is a snapshot, so capturing it once reported "no folder is open" for
    // a window that had one by the time the panel opened.
    folders: () => vscode.workspace.workspaceFolders,
    homeDir: homedir(),
    settings: createVSCodeEngineSettings((section) => vscode.workspace.getConfiguration(section)),
    // The other machine-scoped setting: an explicitly adopted engine home. It is
    // read by the start path and written only by `selectHome` after a child
    // started in the candidate, so browsing candidates persists nothing.
    homeSettings: createVSCodeHomeSettings((section) => vscode.workspace.getConfiguration(section)),
    ...(process.env["PATH"] === undefined ? {} : { pathEnv: process.env["PATH"] }),
    log,
    status,
    createPanel: (link: PanelLinkFactory) =>
      createPanelHost({
        extensionUri: context.extensionUri,
        language: vscode.env.language,
        // The tab and the picker row name one page the same way; the sentences
        // are the shared catalogue's, not literals in this file.
        titles: panelTitles(vscode.env.language),
        log: report,
        createLink: link,
      }),
    // The child and its token directory reach `deactivate` through the one seam
    // the teardown reads, so nothing here has to be duplicated there.
    onStarted: (host, dir) => {
      setCoreHost(host, dir);
    },
    onAction: (action) => {
      handlePanelAction(action);
    },
    // A page's command runs go to the one composed dispatcher this activation
    // builds, read lazily: the dispatcher is built below, and reading it at link
    // creation is what keeps a panel opened later from binding an older one.
    conversationCommands: () => currentPanelCommandDispatch(),
    editor: panelActionEditor,
  });

  installVSCodeAutostart({ context, controller, editor: vscode });

  const workspace = createWorkspaceFeature(context.extensionUri, controller, log);
  const installedOpener: PanelOpener = {
    open: () => {
      controller.open();
    },
    openInstance: (pageId, params, column, home) => {
      if (home !== undefined && home !== controller.workspace.connection().home) return;
      // The page command already named the conversation it can vouch for, so this
      // fills the pair in only for an opener that named none (the picker, a
      // restored tab). Replacing a named pair would let a request for one
      // conversation open another.
      if (pageId === "context" && params["conversationId"] === undefined) {
        const focused = workspace.scopes.focused();
        if (focused !== null) {
          controller.open(
            pageId,
            { ...params, agentId: focused.agentId, conversationId: focused.conversationId },
            column,
          );
          return;
        }
      }
      controller.open(pageId, params, column);
    },
    activeConversation: controller.activeConversation,
    close: async () => {
      await controller.close();
    },
  };
  setPanelOpener(installedOpener);

  const firstConversation = createWorkspaceFirstConversation({
    selection: workspace.scopes.selection,
    runtime: controller.workspace,
    log: report,
  });
  const commands = createWorkspaceCommands({
    locale: vscode.env.language,
    panel: () => currentPanelOpener(),
    connection: controller.workspace.connection,
    // The context row names no conversation, so it reads the one this window can
    // vouch for: `focused()` answers only when the connection and the selection
    // name one home and one agent and the panel host confirms the pair. With none
    // the page opens naming no conversation and states only the cost.
    recentConversation: () => workspace.scopes.focused(),
    conversations: {
      normalOpen() {
        if (currentPanelOpener() === installedOpener) return workspace.normalOpen();
        currentPanelOpener()?.open();
        return Promise.resolve({ kind: "handled" });
      },
      async create() {
        const connection = await controller.workspace.connect();
        if (connection.phase !== "connected") {
          controller.open();
          return { kind: "handled" };
        }
        const result = await firstConversation.prepare();
        if (result.status === "needs-setup") {
          controller.open("settings");
          return { kind: "handled" };
        }
        if (result.status === "ready") {
          const { scope, agentId, conversationId } = result.conversation.target;
          return { kind: "created", target: { home: scope.home, agentId, conversationId } };
        }
        return {
          kind: "unavailable",
          reason: { code: result.code, reasonKey: "page.workspace.createFailed" },
        };
      },
      // The engine confirmed a row the loaded list predates; read the scope's
      // page again so the native tree draws it without a toggle or a reload.
      async created() {
        await workspace.scopes.navigation.refresh();
      },
      async reconnect() {
        const connection = await controller.workspace.connect(true);
        return connection.phase === "connected"
          ? { kind: "connected" }
          : {
              kind: "unavailable",
              reason: CONVERSATION_ACTION_REASONS.reconnectFailed,
            };
      },
    },
    unavailable: workspace.showUnavailable,
    log,
  });

  // The scope the page commands open at: the workspace scope's own answer, plus
  // the three narrower facts that only name a refusal. One object, because two
  // commands that each read the window themselves could disagree about it.
  const pageEntryScope = {
    focused: () => workspace.scopes.focused(),
    connection: () => controller.workspace.connection(),
    selectedAgent: () => workspace.scopes.current().agentId,
    activeConversation: () => controller.panelHost().activeConversationScope?.() ?? null,
  };
  const openAtScope = (pageId: PageId, params: Readonly<Record<string, unknown>>) =>
    controller.open(pageId, params);
  const warnCommandRefused = (message: string) => void vscode.window.showWarningMessage(message);

  // The search command: the workspace scope's own answer, handed to the opener.
  const openSearch = createSearchCommand(pageEntryScope, openAtScope, warnCommandRefused, log);
  context.subscriptions.push(vscode.commands.registerCommand(COMMAND_OPEN_SEARCH, openSearch));

  // The dream command: the same confirmed place, opened on the shared dream page.
  const openDream = createDreamCommand(pageEntryScope, openAtScope, warnCommandRefused, log);
  context.subscriptions.push(vscode.commands.registerCommand(COMMAND_OPEN_DREAM, openDream));

  // The schedule, memory and topics commands: the same confirmed place, each
  // opened on its own page. Their construction and registration live in one
  // module so this composition root stays inside its line budget.
  context.subscriptions.push(
    ...registerDomainCommands({
      register: (command, handler) => vscode.commands.registerCommand(command, handler),
      controller: pageEntryScope,
      openPage: openAtScope,
      notify: warnCommandRefused,
      log,
    }),
  );

  // The session verbs reach every surface through this one object: the palette
  // entry above is the create seam, the tree's write verbs are the same actions
  // instance, and the panel's command channel reads the panel half through the
  // accessor below. Building it once is what keeps a repeated trigger one run.
  const session = createWorkspaceSessionCommandWiring({
    runtime: controller.workspace,
    actions: workspace.actions,
    scopes: workspace.scopes,
    commands,
    locale: vscode.env.language,
    log: report,
  });
  setSessionDispatcher(session);
  setSessionPanelCommands(createSessionPanelDispatch(session, controller.workspace));

  // The agent verbs are bound to the same workspace runtime the session verbs
  // read: the owner's connection fence, the preference file this activation
  // owns, and the child's own settings/session wire. The native ports are the
  // editor's surfaces, which only this file may bind.
  const agentAssembly = createAgentCommandAssembly({
    source: controller.workspace,
    preferences: controller.prefs,
    sessionRequest: (home, payload) => controller.workspace.sessionRequest(home, payload),
    onFrame: (listener) =>
      controller.workspace.onFrame((frame, connection) => listener(frame, connection)),
    confirm: confirmAgentCommand,
    pickPreset: pickAgentPreset,
    // The toolset control lives in this shell's settings page; opening it is the
    // one "show me that setting" act this build has. A bare `/agent toolset` is
    // the locating form, so it opens the page at the field the command names --
    // the same section-and-field address the context commands use -- instead of
    // the page's first view.
    focus: () => {
      controller.open("settings", { section: "execution", field: "toolset" });
    },
    // A confirmed agent write changes a row the sidebar and the agent picker
    // draw. Reading both again is the shell's existing refresh, not a new event.
    refresh: () => {
      void workspace.scopes.selection.refresh().catch((error: unknown) => {
        log.failure("AGENT_COMMAND_REFRESH_FAILED", error);
      });
      void workspace.scopes.navigation.refresh().catch((error: unknown) => {
        log.failure("AGENT_COMMAND_REFRESH_FAILED", error);
      });
    },
    log: report,
  });
  setAgentCommandAssembly(agentAssembly);

  // The maintenance verbs are the third path owner. They read the same live
  // runtime, the same child session wire and the same frame pipe as the agent
  // verbs. Doctor, reflect and recompile are the child's own commands; the two
  // record paths read the child's device frame and open the settings page, and
  // the editor's modal confirms a recompile or a stop before anything is sent.
  const settingsRecordsEntry = createSettingsRecordsEntry(controller);

  const maintenanceWiring = createMaintenanceCommandWiring({
    source: controller.workspace,
    sessionRequest: (home, payload) => controller.workspace.sessionRequest(home, payload),
    onFrame: (listener) =>
      controller.workspace.onFrame((frame, connection) => listener(frame, connection)),
    confirm: confirmMaintenanceRecompile,
    confirmStop: confirmMaintenanceStop,
    openRecords: (agentId, conversationId) => settingsRecordsEntry.open(agentId, conversationId),
    refresh: createMaintenanceRefresh({ scopes: workspace.scopes, log }),
    log: report,
  });
  setMaintenancePanelCommands(maintenanceWiring);

  setRecallCommandDispatch(
    createRecallCommandDispatch({
      source: controller.workspace,
      log: report,
    }),
  );
  // One channel, three named owners and the registered domains; the session and
  // maintenance owners are readers, so a link built before activation still works.
  setPanelCommandDispatch(
    createPanelCommandChain({
      agent: agentAssembly.dispatch,
      session: currentSessionPanelCommands,
      maintenance: currentMaintenancePanelCommands,
      owners: createPanelCommandOwnerList({
        source: controller.workspace,
        context,
        log,
        report,
        recall: () => currentRecallCommandDispatch(),
      }),
    }),
  );

  const tree = createConversationTree({
    navigation: workspace.scopes.navigation,
    pins: workspace.pins,
    selection: workspace.scopes.selection,
    read: workspace.readConversation,
    connection: controller.workspace.connection,
    onConnectionChanged: controller.workspace.onConnectionChanged,
    searchReasonKey: PAGE_UNAVAILABLE_REASONS.search.reasonKey,
    live: workspace.live,
    log: report,
  });
  const treeCommands = createConversationTreeCommands({
    tree,
    pins: workspace.pins,
    actions: workspace.actions,
    navigation: workspace.scopes.navigation,
    connection: controller.workspace.connection,
    onConversationUnavailable: (scope, detail) => {
      controller.panelHost().invalidateConversation?.(scope, detail);
    },
    log: report,
  });
  context.subscriptions.push(
    channel,
    item,
    ...commands.disposables,
    workspace,
    firstConversation,
    ...tree.disposables,
    ...treeCommands,
    agentAssembly,
    maintenanceWiring,
  );
}

/**
 * Deactivate the extension.
 *
 * The whole teardown is one call into {@link createLifecycle}, which owns the
 * order -- panel, then the core child (which stops the engine first), then the
 * capability-token file, then the status bar -- and the budget it runs inside.
 * Nothing about that order is repeated here: a second copy of a sequence is a
 * second sequence, and the one that runs would be whichever was edited last.
 *
 * Every module-level handle is cleared before the teardown starts, so a
 * deactivation that is still in flight cannot be observed by a call that
 * happens during it, and a reactivated window starts from no shared state.
 *
 * @returns a promise that settles once the teardown is over, within its budget
 */
export async function deactivate(): Promise<void> {
  const log = currentShellLog();
  const opener = takePanelOpener();
  const { host, dir } = takeCoreHost();

  forgetActivationHandles();

  const lifecycle: Lifecycle = createLifecycle({
    panel: opener,
    coreHost: host,
    tokenDir: dir,
    log,
    status: currentStatusBar(),
  });

  await lifecycle.dispose();

  log?.event("EXTENSION_DEACTIVATED", {
    panel: opener?.close !== undefined,
    core: host !== undefined,
  });
}
