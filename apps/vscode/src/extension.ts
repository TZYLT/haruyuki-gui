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
 *   {@link setPanelOpener} -- installs the host during activation and calls it.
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

import { createController, type ControllerEditor } from "./host/controller.js";
import { createConversationTree } from "./host/conversation-tree.js";
import { createVSCodeEngineSettings } from "./host/engine-source.js";
import { createVSCodeHomeSettings } from "./host/home-settings.js";
import { createLifecycle, type Lifecycle, type LifecycleCoreHost } from "./host/lifecycle.js";
import { createShellLog, type ShellLog } from "./host/log.js";
import { createPanelHost, type PanelLinkFactory, type PanelTitles } from "./host/panel.js";
import { createStatusBar, type StatusBar } from "./host/status.js";
import { createWorkspaceFeature } from "./host/workspace-feature.js";
import { createConversationTreeCommands } from "./host/workspace-conversation-tree-commands.js";
import {
  CONVERSATION_ACTION_REASONS,
  PAGE_UNAVAILABLE_REASONS,
  createWorkspaceCommands,
} from "./host/workspace-commands.js";
import { createWorkspaceFirstConversation } from "./host/workspace-first-conversation.js";
import { OUTPUT_CHANNEL_NAME } from "./shared/channels.js";
import { PANEL_PAGE_DECLARATIONS } from "./shared/panel-pages.js";
import { isNativeSettingKey } from "./shared/settings-panel.js";
import { APP_VERSION } from "./shared/version.js";

/**
 * What this file needs in order to open the panel.
 *
 * Deliberately one required method: an opener that also knew how to close would
 * be a lifetime owner, and the panel's lifetime -- the `WebviewPanel`, its frame
 * path, its command path -- belongs to the module that creates it. `close` is
 * optional for the same reason: a shell that has nothing to tear down at
 * deactivation has nothing to implement.
 */
export interface PanelOpener {
  /** Create the panel, or focus it when it is already there. Must be idempotent. */
  open(): void;
  /**
   * Create one named instance of a page, or focus it when it is already open.
   *
   * Separate from {@link open} because the two answer different requests. `open`
   * is "show me the panel", which every entry point in this shell means and which
   * therefore names no instance: it reveals whatever the page's default view is.
   * This one is "show me *that* view", and the params are what the panel host
   * reads its instance key out of -- so a caller that wants a second view of the
   * same conversation asks for one instead of hoping a bare open will produce it.
   *
   * Optional so a build with a simpler host still satisfies this seam; a caller
   * that finds it absent says so in the log rather than opening the wrong thing.
   *
   * @param pageId the page to show
   * @param params the instance to show, in the page's own vocabulary
   */
  openInstance?(
    pageId: PageId,
    params: Readonly<Record<string, unknown>>,
    column?: number,
    home?: string,
  ): void;
  activeConversation?(): Readonly<Record<string, unknown>> | undefined;
  /** Release the panel and everything it owns. Called once, from `deactivate`. */
  close?(): Promise<void>;
}

/**
 * The seam the panel arrives through.
 *
 * The panel implementation (its document, its CSP, its frame path, its command
 * path) installs itself here. It is a module-level variable rather than a
 * parameter because `activate` is called by VS Code with an argument this shell
 * does not choose, and the panel module is loaded by the extension host, not by
 * this one.
 */
let panelOpener: PanelOpener | undefined;

/** The log the entry writes to; retained so `deactivate` can report itself. */
let shellLog: ShellLog | undefined;

/** The status bar, retained so `deactivate` can return it to idle. */
let statusBar: StatusBar | undefined;

/**
 * The core child this activation started, and where its token went.
 *
 * Both are `undefined` until something opens the panel: activation itself starts
 * nothing (see the file comment). The opener that does start the child hands it
 * over through {@link setCoreHost}, so teardown never has to guess a path or
 * reach into another module's state.
 */
let coreHost: LifecycleCoreHost | undefined;
let tokenDir: string | undefined;

/**
 * Record the core child this activation owns.
 *
 * Called by whatever starts the child -- the controller -- so `deactivate` knows
 * what to stop and which single directory holds the token file. Passing
 * `undefined` forgets it, which is what a test does to leave no state behind.
 *
 * @param host the running child, or `undefined` when none was started
 * @param dir the directory the engine wrote its capability token into
 */
export function setCoreHost(host: LifecycleCoreHost | undefined, dir?: string): void {
  coreHost = host;
  tokenDir = dir;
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
  switch (action) {
    case "openSettings":
      void vscode.commands.executeCommand("workbench.action.openSettings", "haruyuki.enginePath");

      return;

    case "openLogs":
      shellLog?.show();

      return;

    default:
      shellLog?.event("PANEL_ACTION_UNHANDLED", { action });
  }
}

/**
 * The editor surfaces the controller's panel actions reach.
 *
 * Bound here rather than inside the controller because that module deliberately
 * imports no editor API: this is the one file that may, and a second binding
 * site would be a second composition root. Only the editor's own surfaces live
 * here -- the picker and the folder chooser -- since the log and the settings
 * page are reachable without a dialog.
 */
const panelActionEditor: ControllerEditor = {
  async pickEngineDirectory(): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      // No `openLabel`: the editor's own label is already in the user's language,
      // and a literal here would be the one English word in a translated dialog.
      // The setting's description says which directory this is for.
    });

    return picked?.[0]?.fsPath;
  },

  openSettings(): void {
    void vscode.commands.executeCommand("workbench.action.openSettings", "haruyuki.enginePath");
  },

  openNativeSetting(key): void {
    // The closed union already limits this to the two static settings this page
    // owns; the runtime check is the entry's own, because the command string is
    // built here and must never accept an arbitrary key from a document.
    if (!isNativeSettingKey(key)) return;

    void vscode.commands.executeCommand("workbench.action.openSettings", `haruyuki.${key}`);
  },

  openFolder(): void {
    // The editor's own command, so the folder opened is the one the workspace
    // then reports and the run that follows reads it back from there.
    void vscode.commands.executeCommand("vscode.openFolder");
  },

  async pickHomeDirectory(): Promise<string | undefined> {
    const picked = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
    });

    return picked?.[0]?.fsPath;
  },

  async confirmHome(home: string): Promise<boolean> {
    // A modal question, not a notification: the answer decides which sessions
    // the next engine start will show, so dismissing it must not be possible by
    // clicking elsewhere. The button text is the only affirmative answer.
    const answer = await vscode.window.showWarningMessage(
      `Use ${home} as the Haruyuki engine home?`,
      {
        modal: true,
        detail:
          "The engine will restart in this directory. Sessions and settings from the current home will no longer be shown until you switch back.",
      },
      "Use This Home",
    );

    return answer === "Use This Home";
  },
};

/**
 * Install the panel opener.
 *
 * Passing `undefined` removes the current one, which is what a test does to
 * leave no seam behind between cases. Replacing an opener is allowed: a second
 * activation of the same window is not a case VS Code produces.
 *
 * @param opener the panel implementation, or `undefined` to remove it
 */
export function setPanelOpener(opener: PanelOpener | undefined): void {
  panelOpener = opener;
}

/**
 * Open the panel.
 *
 * This is the whole of what the command does. It is a named export so the
 * status-bar click, the tree item and the command palette all reach one
 * function rather than three copies of the same three lines.
 */
export function openPanel(): void {
  // Logged before the seam: when the opener is missing this line is the only
  // thing that tells the user the click was received.
  shellLog?.event("PANEL_OPEN_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener === undefined) {
    shellLog?.write(
      "the panel is not wired in this build: no panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.open();
  } catch (error) {
    // The one call that turns a thrown panel failure into a log line: the
    // summary drops the stack and the redaction still runs before the append.
    shellLog?.failure("PANEL_OPEN_FAILED", error);

    statusBar?.set("failed");
  }
}

/**
 * Open the settings page through the installed panel opener.
 *
 * The opener's instance verb reaches the controller's `open("settings")`, so
 * this command starts nothing at activation and creates only the one page.
 */
export function openSettingsPanel(): void {
  shellLog?.event("PANEL_SETTINGS_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    shellLog?.write(
      "the settings panel is not wired in this build: no panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.openInstance("settings", {});
  } catch (error) {
    shellLog?.failure("PANEL_OPEN_FAILED", error);
    statusBar?.set("failed");
  }
}

/**
 * Open one named page through the installed panel opener.
 *
 * The one implementation the palette, the page picker, the sidebar row and a
 * page's own request share. The command has already checked that the id is one
 * this build offers; what is left is to say what the click meant and let the
 * seam decide whether that is a new tab or a reveal of the one already open.
 *
 * The params travel with the page because a request can name a place inside it
 * -- the usage section of the context page -- and the panel host reads them for
 * both of its decisions: which instance this is, and what the document is shown
 * with.
 *
 * A build with no instance-aware opener logs the refusal instead of falling back
 * to {@link openPanel}: the default page is the conversation, which would put a
 * different page behind the requested name.
 *
 * @param pageId the page to show
 * @param params the instance and the place inside it, as the page reads them
 */
export function openPanelPage(
  pageId: PageId,
  params: Readonly<Record<string, unknown>> = {},
): void {
  shellLog?.event("PANEL_PAGE_REQUESTED", { page: pageId, appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    shellLog?.write(
      "the page is not wired in this build: no instance-aware panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    panelOpener.openInstance(pageId, params);
  } catch (error) {
    shellLog?.failure("PANEL_OPEN_FAILED", error);
    statusBar?.set("failed");
  }
}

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
 * The page a second panel shows.
 *
 * The conversation, because that is the only page this shell can show twice: its
 * contracts name an instance key, and the split it declares is exactly "the same
 * conversation, a second view". Any other page is one tab by construction, so
 * asking for a second view of one would focus the tab that is already open.
 */
const BESIDE_PAGE_ID: PageId = "conversation";

/**
 * The split this shell asks for when it opens a second panel.
 *
 * The label is the conversation page's own vocabulary: `split` marks the second
 * view and `splitOf` gives it the stable name that keeps the instance key the
 * same across reopenings. `"right"` is what the desktop frame uses for "the pane
 * on the right", so a reader who learns the mark in one shell finds it in the
 * other. It is not a column index: VS Code places the panel in the column this
 * side asks for, and the key is only an identity.
 */
const BESIDE_SPLIT = { split: true, splitOf: "right" } as const;

/**
 * The instance a second panel asks for.
 *
 * The conversation's own id is deliberately NOT named here. Two panels of the
 * same conversation must share it, and the pair the shell resolved is the only
 * answer to "which conversation" this process has -- but reaching into the feed
 * from this file would make the entry a second reader of the resolution rule. A
 * view that names no conversation follows the window's, which is the same
 * conversation the first panel shows, so {@link BESIDE_SPLIT} is the whole
 * difference and the two panels agree on everything else.
 *
 * @param pageId the page being opened beside
 * @returns the params for that page's second view
 */
function besideParams(pageId: PageId): Readonly<Record<string, unknown>> {
  return pageId === BESIDE_PAGE_ID ? { ...BESIDE_SPLIT } : {};
}

/**
 * Open a second panel of the conversation, in a column of its own.
 *
 * The editor's own split command creates the column: `createWebviewPanel` is
 * always called with `ViewColumn.Active`, and a panel host that guessed a column
 * number would be wrong as soon as the user rearranged theirs. Splitting the
 * active group first makes the newly created panel land beside the first one
 * instead of on top of it, which is the whole point of the command.
 *
 * The split command is awaited before the panel is asked for, because the order
 * is the feature: opening first and splitting afterwards would create the panel
 * in the old group and then move the reader's focus away from it.
 */
export async function openPanelBeside(): Promise<void> {
  shellLog?.event("PANEL_BESIDE_REQUESTED", { appVersion: APP_VERSION });

  if (panelOpener?.openInstance === undefined) {
    shellLog?.write(
      "the panel cannot open beside itself in this build: no instance-aware panel opener is installed, so the command did nothing",
    );

    return;
  }

  try {
    const selected = panelOpener.activeConversation?.();

    if (selected === undefined) {
      await vscode.commands.executeCommand("workbench.action.splitEditorRight");
      panelOpener.openInstance(BESIDE_PAGE_ID, besideParams(BESIDE_PAGE_ID));
    } else {
      await vscode.commands.executeCommand("workbench.action.newGroupRight");
      panelOpener.openInstance(
        BESIDE_PAGE_ID,
        { ...selected, ...BESIDE_SPLIT },
        vscode.window.tabGroups.activeTabGroup.viewColumn,
      );
    }
  } catch (error) {
    shellLog?.failure("PANEL_BESIDE_FAILED", error);
  }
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

  shellLog = log;
  log.event("EXTENSION_ACTIVATED", { appVersion: APP_VERSION });

  const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  const status = createStatusBar({
    item,
    // The editor's own language, not the panel's: the item is drawn in the
    // editor's chrome, so it has to speak what the rest of that chrome speaks.
    locale: vscode.env.language,
    log: (code, fields) => log.event(code, fields),
  });

  statusBar = status;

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
        log: (code, fields) => log.event(code, fields),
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
    editor: panelActionEditor,
  });

  const workspace = createWorkspaceFeature(context.extensionUri, controller, log);
  const installedOpener: PanelOpener = {
    open: () => {
      controller.open();
    },
    openInstance: (pageId, params, column, home) => {
      if (home !== undefined && home !== controller.workspace.connection().home) return;
      if (pageId === "context") {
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
    log: (code, fields) => log.event(code, fields),
  });
  const commands = createWorkspaceCommands({
    locale: vscode.env.language,
    panel: () => panelOpener,
    connection: controller.workspace.connection,
    conversations: {
      normalOpen() {
        if (panelOpener === installedOpener) return workspace.normalOpen();
        panelOpener?.open();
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
  const tree = createConversationTree({
    navigation: workspace.scopes.navigation,
    pins: workspace.pins,
    selection: workspace.scopes.selection,
    read: workspace.readConversation,
    connection: controller.workspace.connection,
    onConnectionChanged: controller.workspace.onConnectionChanged,
    searchReasonKey: PAGE_UNAVAILABLE_REASONS.search.reasonKey,
    live: workspace.live,
    log: (code, fields) => log.event(code, fields),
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
    log: (code, fields) => log.event(code, fields),
  });
  context.subscriptions.push(
    channel,
    item,
    ...commands.disposables,
    workspace,
    firstConversation,
    ...tree.disposables,
    ...treeCommands,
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
  const log = shellLog;
  const opener = panelOpener;
  const host = coreHost;
  const dir = tokenDir;

  panelOpener = undefined;
  coreHost = undefined;
  tokenDir = undefined;

  const lifecycle: Lifecycle = createLifecycle({
    panel: opener,
    coreHost: host,
    tokenDir: dir,
    log,
    status: statusBar,
  });

  await lifecycle.dispose();

  log?.event("EXTENSION_DEACTIVATED", {
    panel: opener?.close !== undefined,
    core: host !== undefined,
  });
}
