/**
 * The `/config` domain's two panel command owners, built in one place.
 *
 * Why the pair is composed here
 *   The activation is a composition root with a line budget, and all three
 *   `/config` words have the same shape: an owner id the action table's rows name
 *   and a dispatcher read at routing time. Building them in one module keeps the
 *   activation's owner list one line longer than it was rather than one block,
 *   which is what keeps the file inside the repository's size rule.
 *
 * Why the two display switches are one owner entry
 *   The chain keys its owners by the id a row declares, so two entries named
 *   `config` would let the second replace the first and leave one word routed to
 *   nobody. The two words are therefore joined into one dispatcher here: each
 *   still answers only its own path, and the chain asks the one owner the table
 *   named.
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

import type { PanelCommandChainDispatch, PanelCommandChainOwner } from "./panel-command-chain.js";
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
import {
  createRenderMathCommandOwner,
  type RenderMathCommandOwner,
} from "./render-math-command.js";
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
 * @returns the two owner entries, the display switches first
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

  const renderMath: RenderMathCommandOwner = createRenderMathCommandOwner({
    state: context.globalState,
    ...(log === undefined ? {} : { log }),
  });

  // One entry for the domain, because the chain keys its owners by the id a row
  // declares: a second `config` entry would replace the first and leave one of the
  // two words routed to nobody.
  return [{ owner: "config", current: () => joinDispatches([reminders, renderMath]) }, settings];
}

/**
 * Join several dispatchers that share one owner id into the one the chain reads.
 *
 * Each keeps its own path: this only asks them in order and refuses a path none
 * of them carries with the shared composer's own sentence, exactly as a single
 * owner would have.
 *
 * @param entries the owner entries to join
 * @returns the dispatcher the chain routes the domain's rows to
 */
function joinDispatches(
  entries: readonly { readonly current: () => PanelCommandChainDispatch }[],
): PanelCommandChainDispatch {
  const current = entries.map((entry) => entry.current());

  return {
    handles(path: string): boolean {
      return current.some((dispatch) => dispatch.handles(path));
    },

    run(scope, path, args) {
      const dispatch = current.find((candidate) => candidate.handles(path));

      if (dispatch === undefined) {
        return Promise.resolve({
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "no command dispatcher in this shell carries that path",
        });
      }

      return dispatch.run(scope, path, args);
    },
  };
}
