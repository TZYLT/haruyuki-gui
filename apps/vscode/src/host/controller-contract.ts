/**
 * The shape of the assembly: what the entry hands in, and what it gets back.
 *
 * Declarations only. The composition root in `./controller.ts` builds the
 * handle; the start leg in `./controller-start.ts` reads the options. Keeping
 * the two types here keeps either implementation free to import them without
 * pulling in the other.
 */

import type {
  CommandCall,
  CommandReply,
  ConversationListPage,
  ScheduleTaskView,
} from "@haruyuki/core";
import type { HomeDiscovery, HomeRefusal } from "@haruyuki/core/engine";
import type { DreamStatusView, PageId } from "@haruyuki/ui";

import type { CoreHost, FrameListener } from "./core-host.js";
import type { EngineResolution } from "./engine-source.js";
import type { HomeSettingsPort } from "./home-settings.js";
import type { ShellLog } from "./log.js";
import type { PanelHost, PanelLinkFactory } from "./panel.js";
import type { PanelPrefsStore } from "./prefs.js";
import type { StatusBar, StatusState } from "./status.js";
import type { HomeTakeoverFlow, TakenOverPrompt } from "./takeover-home.js";
import type { SettingsNativeSettingKey } from "../shared/settings-panel.js";
import type { PanelCommandDispatch } from "../shared/panel-command-messages.js";

/** One resolved engine, as the success arm of the resolver reports it. */
export type FoundEngine = Extract<EngineResolution, { ok: true }>;

/**
 * The editor surfaces a panel action can ask for.
 *
 * Injected because the composition root deliberately binds no editor API: the
 * entry owns `vscode.window.showOpenDialog`, `workbench.action.openSettings` and
 * `vscode.openFolder`, and a copy bound here would be a second composition root.
 * Every member is optional, so a test -- and a build that has no editor -- can
 * leave the whole seam out and the actions simply report themselves unanswered.
 */
export interface ControllerEditor {
  /**
   * Ask the user for an engine directory.
   *
   * @returns the absolute directory, or `undefined` when the dialog was dismissed
   */
  pickEngineDirectory?(): Promise<string | undefined>;
  /** Open the editor's settings page on the engine setting. */
  openSettings?(): void;
  /** Ask the editor to open a folder, so the run has a working directory. */
  openFolder?(): void;
  /**
   * Ask the user for an engine home directory.
   *
   * The editor's native folder picker; `undefined` means the dialog was
   * dismissed and nothing changed. Bound here rather than in the controller
   * because only the entry may call `showOpenDialog`.
   */
  pickHomeDirectory?(): Promise<string | undefined>;
  /**
   * Ask the user to confirm changing the engine home.
   *
   * A modal question owned by the entry: the path it names is a directory whose
   * sessions replace the current ones on screen. A `false` answer is a refusal,
   * not an error, and no home action may proceed without a `true`.
   */
  confirmHome?(home: string): Promise<boolean>;
  /**
   * Ask the user to confirm opening another agent's search result.
   *
   * A modal question owned by the entry. The text already names the target agent,
   * the conversation and the message; the answer decides whether this window opens
   * a conversation that is not the one it is bound to. A `false` answer is a
   * refusal, not an error, and nothing is opened without a `true`.
   */
  confirmSearchHit?(text: string): Promise<boolean>;
  /**
   * Ask the user to confirm widening one search to more agents.
   *
   * A modal question owned by the entry. The text already names every agent the
   * proposed scope would cover and the one it replaces; the answer decides whether
   * the search runs over agents that are not the panel's own. A `false` answer is a
   * refusal, not an error, and nothing widens without a `true`.
   */
  confirmSearchScope?(text: string): Promise<boolean>;
  /**
   * Open the editor's own settings UI on one static extension setting.
   *
   * The key is the closed union the settings wire accepts, so the entry can only
   * ever be asked for a setting this page owns; it still checks the value before
   * building the command.
   */
  openNativeSetting?(key: SettingsNativeSettingKey): void;
}

/** Everything the assembly needs, all of it injected. */
export interface ControllerOptions {
  /** The installed extension's root; the core child ships under it. */
  readonly extensionPath: string;
  /** `vscode.SecretStorage`, handed through to the port's own store. */
  readonly secrets: {
    get(key: string): PromiseLike<string | undefined>;
    store(key: string, value: string): PromiseLike<void>;
    delete(key: string): PromiseLike<void>;
  };
  /** `context.globalStorageUri.fsPath`: the parent of the four roots. */
  readonly storageRoot: string;
  /**
   * Create one directory and its parents.
   *
   * The four roots hang off `storageRoot` and exist nowhere until something
   * makes them. Injected rather than reached for, so this file keeps no
   * filesystem import and its assembly stays testable without one.
   */
  readonly ensureDirectory: (absPath: string) => void;
  /** `vscode.Uri.file`, injected so this file needs no editor import. */
  readonly toFileUri: (absPath: string) => { toString(): string };
  /** `vscode.env.language`, written onto the document by the panel host. */
  readonly locale: string;
  /**
   * The window's folder list, read at every start.
   *
   * A function rather than the array itself: `workspaceFolders` is a snapshot,
   * and the activation happens on the first view or command, which can easily
   * precede the user opening a folder. Capturing it once meant a window that
   * opened a folder afterwards still reported "no folder is open" -- and offered
   * to write the engine's files into the home directory.
   */
  readonly folders:
    | (() => readonly { readonly uri: { readonly fsPath: string } }[] | undefined)
    | readonly { readonly uri: { readonly fsPath: string } }[]
    | undefined;
  /** `os.homedir()`, offered as the no-workspace degradation and as the standard home's parent. */
  readonly homeDir?: string;
  /**
   * The persisted engine home choice, when this build offers one.
   *
   * Optional so a test or a simpler build can run with the shell default only;
   * without it the read-only inspection still works and `selectHome` reports
   * `not-configured` rather than starting a child it could not remember.
   */
  readonly homeSettings?: HomeSettingsPort;
  /**
   * The environment the user's terminal runtime would see.
   *
   * Defaults to `process.env`. Injected so a test can describe a standard TUI
   * home without changing the runner's own environment, and so the shell never
   * feeds back the `HARUYUKI_HOME` it writes into its child.
   */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** The engine setting, bound to `vscode.workspace.getConfiguration` by the entry. */
  readonly settings: {
    read(): Promise<string | undefined>;
    write(dir: string): Promise<void>;
  };
  /** `process.env.PATH`, for the second rung of the engine search. */
  readonly pathEnv?: string;
  /** The diagnostic sink; every step below reports itself here. */
  readonly log: ShellLog;
  /** The status bar the core's phases drive, and the source of the phase word. */
  readonly status: Pick<StatusBar, "set" | "apply" | "state">;
  /**
   * Builds the panel host, handing it the two directions this file composes.
   *
   * Injected rather than constructed here because the panel host needs the
   * editor's `Uri`, and this file deliberately binds no editor API.
   */
  readonly createPanel: (link: PanelLinkFactory) => PanelHost;
  /**
   * Receives the child this assembly started and the directory its capability
   * token went into.
   *
   * The entry keeps both so a deactivation can stop the child and remove the
   * token file without reaching into this module's state, and the directory is
   * passed rather than recomputed because only the code that started the child
   * knows where its token went.
   */
  readonly onStarted?: (host: CoreHost, tokenDir: string) => void;
  /**
   * The editor surfaces the panel's actions reach, all optional.
   *
   * A member that is absent is an action this build cannot answer; it reports
   * itself unanswered instead of pretending to have opened something.
   */
  readonly editor?: ControllerEditor;
  /**
   * Handles the panel actions this file does not own at all.
   *
   * Kept as a last resort rather than the main path: every action the error
   * surface offers is answered here, because a button that reaches a logger is
   * a button that does nothing.
   */
  readonly onAction?: (action: string) => void;
  readonly conversationCommands?: () => PanelCommandDispatch | undefined;
  /**
   * The notification half's pull-only feeds, when this build raises notices.
   *
   * The schedule page reads its listing and the dream page reads its status when
   * their own directions are asked for, and nothing polls either. Those reads are
   * the only place a failed run or a finished dream is proved, so the pages hand
   * them to whatever the composition root binds here -- without knowing it is the
   * notification wiring rather than a test double.
   */
  readonly notificationFeeds?: {
    readonly schedule?: (tasks: readonly ScheduleTaskView[]) => void;
    readonly dream?: (
      status: DreamStatusView | null,
      scope: { readonly agentId: string | null; readonly conversationId: string | null },
      visible: boolean,
    ) => void;
  };
  /**
   * The takeover question and the stop behind it, when this build has dialogs.
   *
   * Built by the entry rather than here, because the two questions are modals and
   * the composition root binds no editor API. Absent means this build cannot
   * offer a takeover: the conflict question is never asked, and the home cursor
   * answers `not-configured` rather than reaching for another process.
   */
  readonly homeTakeover?: HomeTakeoverFlow;
  /**
   * Tell the reader that another shell took this window's home.
   *
   * A notice, not a question: the engine is already gone and the panel is already
   * drawing the disconnected state. The entry owns it because it is the editor's
   * own message box; absent means the takeover is only recorded in the log.
   */
  readonly notifyHomeTakenOver?: (prompt: TakenOverPrompt) => void;
  /** Test seam: the pipe to the child. Defaults to the real forked child. */
  readonly core?: CoreHost;
}

/**
 * Why a confirmed home did not become the active one.
 *
 * The first five are the shared discovery's refusals; the last four belong to
 * this shell's start path. Kept together so an entry point can branch on one
 * value instead of translating two vocabularies itself.
 */
export type HomeSelectionRefusal =
  HomeRefusal | "closed" | "cancelled" | "not-configured" | "start-failed" | "save-failed" | "busy";

/** What one explicit home selection did. */
export type HomeSelectionOutcome =
  | { readonly kind: "adopted"; readonly home: string }
  | {
      readonly kind: "kept";
      readonly reason: HomeSelectionRefusal;
      /** The home still active after the attempt. */
      readonly home: string;
      /** The child's sentence when the reason is `start-failed`. */
      readonly detail?: string;
    };

/** Why a confirmed takeover of a held home did not end in a started child. */
export type HomeTakeoverRefusal =
  | "closed"
  | "busy"
  | "not-configured"
  | "not-current"
  | "cancelled"
  | "choose-directory"
  | "no-holder"
  | "refused"
  | "kill-failed"
  | "start-failed";

/** What confirming a takeover of a held home did. */
export type HomeTakeoverResult =
  | {
      readonly kind: "started";
      /** The home the new child serves: the one the takeover freed. */
      readonly home: string;
      /** The engine process the takeover stopped, when it named one. */
      readonly enginePid: number | null;
      /** Whether the claim read before the takeover was stale. */
      readonly staleRecovery: boolean;
    }
  | {
      readonly kind: "kept";
      readonly reason: HomeTakeoverRefusal;
      /** The home still active after the attempt. */
      readonly home: string;
      /** The refusal sentence from the takeover flow or the start path. */
      readonly detail?: string;
      /** The takeover flow's stable refusal code, when it produced one. */
      readonly code?: string;
    };

/**
 * The handle the entry keeps.
 *
 * It opens the panel, owns the display preferences, exposes the two read-only
 * home queries an entry point needs before it offers a choice, and tears the
 * assembly down. The home methods are narrow host actions, not UI: registering
 * the command, drawing the picker and deciding when to ask belong to the entry
 * that binds them.
 */
export interface WorkspaceConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: StatusState;
  readonly detail?: string;
}

/** The existing child and its adopted home, for extension-owned workspace surfaces. */
export interface WorkspaceRuntime {
  connection(): WorkspaceConnection;
  connect(retry?: boolean): Promise<WorkspaceConnection>;
  invoke(home: string, call: CommandCall): Promise<CommandReply>;
  sessionRequest(home: string, payload: string): boolean;
  onConnectionChanged(listener: () => void): () => void;
  onAgentCreated(listener: (agentId: string) => void): () => void;
  onFrame(
    listener: (frame: Parameters<FrameListener>[0], connection: WorkspaceConnection) => void,
  ): () => void;
}

export interface WorkspaceController extends Controller {
  readonly workspace: WorkspaceRuntime;
  loadedHomePath(): Promise<string>;
  /**
   * Confirm and perform a takeover of the home another process holds, then start
   * there.
   *
   * The question, the second confirmation and the evidence-gated stop belong to
   * the takeover flow the entry built; this is only the verb an entry point calls
   * once the reader asked for one. Only the home this window would serve next is
   * a candidate: freeing any other directory would stop a process for a home this
   * window is not about to use, and that is refused as `not-current`.
   *
   * @param home the absolute home the reader wants to use
   * @returns whether a child started there, and why it did not
   */
  takeOverHome(home: string): Promise<HomeTakeoverResult>;
  panelHost(): PanelHost;
  openConversationSettings(home: string, agentId: string, conversationId: string): void;
}

export interface Controller {
  /**
   * The panel's preferences, by key.
   *
   * Exposed because the panel's display choices are read here and written from
   * here, and because it is created and closed with the rest of the assembly:
   * a consumer must not build a second store over the same file. Read it after
   * `prefs.ready` when the value was persisted by an earlier activation.
   */
  readonly prefs: PanelPrefsStore;
  /**
   * Open one page's panel, starting the child the first time.
   *
   * Idempotent per instance: a second call naming the same instance only reveals
   * the tab that instance already has, and a call naming another page -- or
   * another instance of one page -- opens a second tab without disturbing the
   * first.
   *
   * @param pageId which page to show; the conversation page unless told otherwise
   * @param params the instance the caller means; empty means the page's own
   *   default one. They are handed to the panel host untouched, because the host
   *   is the only place that turns params into "which document" and a second
   *   reading of that rule here would be a second answer to the same question.
   */
  open(pageId?: PageId, params?: Readonly<Record<string, unknown>>, column?: number): void;
  /** The selected conversation in the front panel, when there is one. */
  activeConversation(): Readonly<Record<string, unknown>> | undefined;
  /** Start on demand and load the current agent's conversations for the sidebar. */
  listConversations(after: string | null, retry?: boolean): Promise<ConversationListPage>;
  /** Refresh an empty sidebar after the first send creates the primary conversation. */
  onConversationChanged(listener: () => void): () => void;
  /**
   * The engine home the running child uses, or the one the next start would use.
   *
   * Before the first start this is synchronous and may still answer the default:
   * the persisted choice is read asynchronously, and {@link inspectHomes} is the
   * call that waits for it.
   */
  homePath(): string;
  /**
   * Observe the active home, the terminal runtime's standard home and an
   * optional directory the user just picked.
   *
   * Read-only on purpose: no child is started and no setting is written. Calling
   * this repeatedly is how a page re-reads a candidate whose directory changed
   * under it, and it is also what makes "browsing is not adoption" true rather
   * than a promise.
   *
   * @param pickedHome the absolute directory the native picker returned
   * @returns the discovery the entry renders
   */
  inspectHomes(pickedHome?: string): Promise<HomeDiscovery>;
  /**
   * Try one explicitly confirmed home, and persist it only after the child that
   * started in it reached `ready`.
   *
   * An already running child is stopped first. A refused candidate, a failed
   * start or a failed write restores the previous home (and, when there was a
   * running child, restarts it there); a successful write leaves the new home
   * active. Cancelling is the caller simply not calling this method.
   *
   * @param home the absolute candidate path the user confirmed
   * @returns which home is active and why a candidate was not adopted
   */
  selectHome(home: string): Promise<HomeSelectionOutcome>;
  /** Release the panel and both directions through it. Idempotent. */
  close(): Promise<void>;
}
