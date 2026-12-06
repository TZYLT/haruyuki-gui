/**
 * The `/config` domain's two panel command owners, built in one place.
 *
 * Why the pair is composed here
 *   The activation is a composition root with a line budget, and both owners are
 *   `/config` words with the same shape: an owner id the action table's rows name
 *   and a dispatcher read at routing time. Building them in one module keeps the
 *   activation's owner list one line longer than it was rather than one block,
 *   which is what keeps the file inside the repository's size rule.
 *
 * Why the settings owner's teardown travels in the context's subscriptions
 *   The MCP and hooks owner holds a frame subscription and a set of in-flight
 *   requests. The extension context disposes its subscriptions when the editor
 *   shuts the extension down, so registering the owner there gives it a teardown
 *   without a second module-level handle for the activation to remember and
 *   clear. Nothing it holds outlives that disposal into a reactivated window: a
 *   new activation builds a new owner.
 *
 * Why the workspace is passed whole
 *   The owner needs the live connection and the two child paths the settings page
 *   already uses. Handing it the runtime slice is the same seam the agent and
 *   maintenance owners take, so this module holds no second opinion about how a
 *   request reaches the child.
 */

import type { PanelCommandChainOwner } from "./panel-command-chain.js";
import type {
  AgentCommandConnection,
  AgentCommandConnectionSource,
  AgentCommandFrame,
  AgentCommandLog,
} from "./agent-command-wire.js";
import type { HooksSaveConfirmer } from "./settings-hooks-confirm.js";
import type { SettingsCommandCaller } from "./settings-command-client.js";
import {
  createSettingsMcpHooksCommandOwner,
  type SettingsMcpHooksCommandOwner,
} from "./settings-mcp-hooks-command.js";
import {
  createSystemReminderCommandOwner,
  type SystemReminderCommandOwner,
} from "./system-reminder-command.js";
import type { MementoLike } from "./system-reminder-preference.js";

/** The runtime slice a `/config` owner reads from the extension host. */
export interface ConfigCommandWorkspace extends AgentCommandConnectionSource {
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Observe the child's frames with the connection they arrived under. */
  readonly onFrame: (
    listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void,
  ) => () => void;
}

/** The extension context facts the `/config` owners need. */
export interface ConfigCommandContext {
  /** The extension's subscription list; disposed when the editor shuts down. */
  readonly subscriptions: { push(...items: { dispose(): void }[]): unknown };
  /** The stored preference memento the reminder word reads and writes. */
  readonly globalState: MementoLike;
}

/** The optional seams a test supplies in place of the editor's own. */
export interface ConfigCommandSeams {
  /** The native hooks confirmation, or `undefined` for the editor's modal. */
  readonly confirm?: HooksSaveConfirmer;
  /** The settings caller, when a test drives the words directly. */
  readonly call?: SettingsCommandCaller;
}

/**
 * Build the `/config` owners the panel command chain registers.
 *
 * @param context the extension context, for the memento and the teardown list
 * @param workspace the live runtime slice
 * @param log the diagnostic sink, when the activation has one
 * @param seams the optional confirmation and caller a test injects
 * @returns the two owner entries, the reminder first
 */
export function createConfigCommandOwners(
  context: ConfigCommandContext,
  workspace: ConfigCommandWorkspace,
  log?: AgentCommandLog,
  seams: ConfigCommandSeams = {},
): readonly PanelCommandChainOwner[] {
  const settings: SettingsMcpHooksCommandOwner = createSettingsMcpHooksCommandOwner({
    source: workspace,
    sessionRequest: workspace.sessionRequest,
    onFrame: (listener) => workspace.onFrame((frame) => listener(frame)),
    ...(log === undefined ? {} : { log }),
    ...(seams.confirm === undefined ? {} : { confirm: seams.confirm }),
    ...(seams.call === undefined ? {} : { call: seams.call }),
  });

  context.subscriptions.push(settings);

  const reminders: SystemReminderCommandOwner = createSystemReminderCommandOwner({
    state: context.globalState,
    ...(log === undefined ? {} : { log }),
  });

  return [reminders, settings];
}
