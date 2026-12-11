/**
 * The handles one activation owns, kept where every reader can ask for them.
 *
 * `activate` and `deactivate` are calls the editor makes, but the objects they
 * build outlive the call: the panel channel reads the session dispatcher lazily,
 * a status-bar click reads the installed opener, and teardown must release what
 * activation started. This module is that registry -- one cell per handle,
 * written once by the entry and read through a getter.
 *
 * Every getter answers `undefined` before activation and after teardown. A
 * reader that arrives early stays silent rather than guessing, which is the rule
 * each seam documents.
 */

import type { AgentCommandAssembly } from "./agent-command-assembly.js";
import type { LifecycleCoreHost } from "./lifecycle.js";
import type { ShellLog } from "./log.js";
import type { MaintenanceCommandWiring } from "./maintenance-command-wiring.js";
import type { PanelCommandChainDispatch } from "./panel-command-chain.js";
import type { RecallCommandDispatch } from "./recall-command-dispatch.js";
import type { StatusBar } from "./status.js";
import type {
  SessionPanelDispatch,
  WorkspaceSessionDispatcher,
} from "./workspace-session-command-wiring.js";

/** The log the entry writes to; retained so `deactivate` can report itself. */
let shellLog: ShellLog | undefined;

/** The status bar, retained so `deactivate` can return it to idle. */
let statusBar: StatusBar | undefined;

/**
 * The core child this activation started, and where its token went.
 *
 * Both are `undefined` until something opens the panel: activation itself starts
 * nothing. The opener that does start the child hands it over through
 * {@link setCoreHost}, so teardown never has to guess a path or reach into
 * another module's state.
 */
let coreHost: LifecycleCoreHost | undefined;
let tokenDir: string | undefined;

/**
 * The one session-command dispatcher this activation built, if it got that far.
 *
 * Kept here rather than inside the workspace feature because the palette's
 * commands are registered from the entry, and a second instance built for the
 * panel would be a second answer to "which conversation is the window on". The
 * panel's command channel reads it through {@link currentSessionPanelCommands};
 * a surface that has not been given it stays silent rather than guessing.
 */
let sessionDispatcher: WorkspaceSessionDispatcher | undefined;

/** The panel channel's view of {@link sessionDispatcher}, kept beside it. */
let sessionPanelDispatch: SessionPanelDispatch | undefined;

/**
 * The one agent command assembly this activation built, if it got that far.
 *
 * Kept here for the same reason as the session dispatcher: the panel channel
 * reads the composed dispatcher lazily, and `deactivate` must release the frame
 * subscription and any pending engine read this assembly owns.
 */
let agentCommandAssembly: AgentCommandAssembly | undefined;

/**
 * The one maintenance command wiring this activation built, if it got that far.
 *
 * Kept here for the same reason as the agent assembly: the panel channel reads
 * it lazily through {@link currentMaintenancePanelCommands}, and `deactivate`
 * must release the frame subscription it holds and fail every reading still
 * waiting on the child.
 */
let maintenanceCommandWiring: MaintenanceCommandWiring | undefined;

/**
 * The panel channel's dispatcher: the agent paths first, then the session paths,
 * then the maintenance paths.
 *
 * A single composed object rather than three installs, because the controller's
 * option is one function and a path must resolve to exactly one dispatcher. It
 * is read lazily, so a panel opened before activation finished still reaches the
 * dispatcher built moments later; the session and maintenance owners are read
 * the same way, from this module's own handles.
 */
let panelCommandDispatch: PanelCommandChainDispatch | undefined;

/**
 * The recall commands this activation built, if it got that far.
 *
 * Registered as a domain owner rather than joined by name, because the chain's
 * three named owners are historical: a domain that arrives later declares its
 * rows and its owner, and the chain resolves the id the rows name. It holds no
 * subscription, so teardown only forgets the handle.
 */
let recallCommandDispatch: RecallCommandDispatch | undefined;

/** Record the log `deactivate` reports through. */
export function setShellLog(log: ShellLog | undefined): void {
  shellLog = log;
}

/** @returns the log this activation writes to, if activation got that far */
export function currentShellLog(): ShellLog | undefined {
  return shellLog;
}

/** Record the status bar `deactivate` returns to idle. */
export function setStatusBar(status: StatusBar | undefined): void {
  statusBar = status;
}

/** @returns the status bar this activation drew, if activation got that far */
export function currentStatusBar(): StatusBar | undefined {
  return statusBar;
}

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

/** Take the child and its token directory out of the registry, clearing both. */
export function takeCoreHost(): {
  host: LifecycleCoreHost | undefined;
  dir: string | undefined;
} {
  const taken = { host: coreHost, dir: tokenDir };

  coreHost = undefined;
  tokenDir = undefined;

  return taken;
}

/** Record the session-command dispatcher this activation built. */
export function setSessionDispatcher(dispatcher: WorkspaceSessionDispatcher | undefined): void {
  sessionDispatcher = dispatcher;
}

/** @returns the session dispatcher, or `undefined` before activation or after teardown */
export function currentSessionDispatcher(): WorkspaceSessionDispatcher | undefined {
  return sessionDispatcher;
}

/** Record the panel channel's view of the session dispatcher. */
export function setSessionPanelCommands(dispatch: SessionPanelDispatch | undefined): void {
  sessionPanelDispatch = dispatch;
}

/** @returns the panel channel's session paths, if activation built them */
export function currentSessionPanelCommands(): SessionPanelDispatch | undefined {
  return sessionPanelDispatch;
}

/** Record the agent command assembly this activation built. */
export function setAgentCommandAssembly(assembly: AgentCommandAssembly | undefined): void {
  agentCommandAssembly = assembly;
}

/** Record the maintenance command wiring this activation built. */
export function setMaintenancePanelCommands(wiring: MaintenanceCommandWiring | undefined): void {
  maintenanceCommandWiring = wiring;
}

/**
 * The panel channel's dispatcher for the maintenance paths.
 *
 * Exported for the same reason as {@link currentSessionPanelCommands}: the
 * composed channel is assembled in the entry, and a surface or a test that needs
 * to know which maintenance paths this activation carries reads it here instead
 * of rebuilding the wiring over a second set of seams.
 *
 * @returns the dispatcher, or `undefined` before activation or after teardown
 */
export function currentMaintenancePanelCommands(): MaintenanceCommandWiring | undefined {
  return maintenanceCommandWiring;
}

/** Record the one composed panel command chain this activation built. */
export function setPanelCommandDispatch(dispatch: PanelCommandChainDispatch | undefined): void {
  panelCommandDispatch = dispatch;
}

/** @returns the composed panel command chain, if activation built it */
export function currentPanelCommandDispatch(): PanelCommandChainDispatch | undefined {
  return panelCommandDispatch;
}

/** Record the recall command dispatcher this activation built. */
export function setRecallCommandDispatch(dispatch: RecallCommandDispatch | undefined): void {
  recallCommandDispatch = dispatch;
}

/** @returns the recall dispatcher, if activation built it */
export function currentRecallCommandDispatch(): RecallCommandDispatch | undefined {
  return recallCommandDispatch;
}

/**
 * Forget every handle teardown owns, releasing the two subscriptions first.
 *
 * The log, the status bar and the core child are deliberately left to the
 * caller: teardown reads the first two after this call and takes the child with
 * {@link takeCoreHost}, so clearing them here would erase facts it still needs.
 */
export function forgetActivationHandles(): void {
  sessionDispatcher = undefined;
  sessionPanelDispatch = undefined;
  agentCommandAssembly?.dispose();
  agentCommandAssembly = undefined;
  maintenanceCommandWiring?.dispose();
  maintenanceCommandWiring = undefined;
  recallCommandDispatch = undefined;
  panelCommandDispatch = undefined;
}
