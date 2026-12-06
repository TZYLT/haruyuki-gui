/**
 * The panel's `/schedule autostart` words: the login item the settings link's
 * autostart switch drives, reached through the port that switch installed.
 *
 * ## Why the port is the settings link's
 *
 * The composition root builds one autostart port at activation
 * (`installVSCodeAutostart`) and installs it for the settings link; the settings
 * message family runs an action against that same object. This dispatcher reads
 * the installed port at run time for the same reason: a panel command must report
 * the state the settings page would report, for the home the controller has
 * loaded, through the one confirmation the host already asks. It adds no second
 * host, no second reading and no second wording of a refusal.
 *
 * ## Why the word needs no engine connection
 *
 * A login item is a property of this machine, not of one engine lifetime: it can
 * be read before the first child starts and it survives a restart. The schedule
 * words that do reach the engine refuse when the connection is not ready; this
 * one would be wrong to, so it is registered as its own owner rather than as a
 * branch of that dispatcher.
 *
 * ## Why a write can answer unknown
 *
 * The answer is the state the machine holds, never what was asked for, so a
 * receipt can only claim the change when the read-back proves it. A failed
 * `schtasks` invocation, a refused confirmation and a task this shell cannot
 * prove it wrote all come back as the host's own sentence and the state the
 * machine still holds.
 */

import type { CommandReply } from "@haruyuki/core";
import {
  autostartStatusOutcome,
  autostartWriteOutcome,
  readScheduleAutostartPlan,
  SCHEDULE_AUTOSTART_PATH,
  type AutostartActions,
  type ScheduleAutostartOutcome,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import { autostartActions, AUTOSTART_UNAVAILABLE_SENTENCE } from "./autostart-actions.js";
import type { PanelCommandChainDispatch, PanelCommandChainOwner } from "./panel-command-chain.js";

/** The canonical paths, in the spellings the command tree declares. */
export const AUTOSTART_COMMAND_PATHS = Object.freeze({ autostart: SCHEDULE_AUTOSTART_PATH });

/** The panel's owner id for these rows. */
export const AUTOSTART_COMMAND_OWNER = "autostart" as const;

/** What the dispatcher reads. */
export interface AutostartCommandDispatchDeps {
  /**
   * The installed port, read at run time so a late install is still honoured.
   *
   * Defaults to the seam the settings link installed. A test supplies its own so
   * it can drive a real host over a fake `schtasks` runner.
   */
  readonly port?: () => AutostartActions | null;
}

/** Human-readable text for a caught value, without rewriting it. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** @param detail the English diagnostic @returns the refusal that keeps the line */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** @param output one receipt for the input area @returns the completed answer */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/** @param outcome the shared vocabulary's receipt @returns the panel's answer */
function replyOf(outcome: ScheduleAutostartOutcome): CommandReply {
  return outcome.kind === "answered" ? completed(outcome.text) : refused(outcome.reason);
}

/**
 * Build the dispatcher one panel command channel asks for these rows.
 *
 * @param deps the installed port, when the caller supplies one
 * @returns the dispatcher
 */
export function createAutostartCommandDispatch(
  deps: AutostartCommandDispatchDeps = {},
): PanelCommandChainDispatch {
  const port = deps.port ?? autostartActions;

  return {
    handles(path: string): boolean {
      return path === SCHEDULE_AUTOSTART_PATH;
    },

    async run(_scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (path !== SCHEDULE_AUTOSTART_PATH) {
        return refused("this dispatcher does not carry that autostart word");
      }

      const actions = port();

      // A build without the port has no route at all: the same sentence the
      // settings link answers with, not an invented reading.
      if (actions === null) return refused(AUTOSTART_UNAVAILABLE_SENTENCE);

      const plan = readScheduleAutostartPlan(args);

      if (!plan.ok) return refused(plan.reason);

      try {
        if (plan.word === "status") {
          return replyOf(autostartStatusOutcome(await actions.readAutostartState()));
        }

        const asked = plan.word === "on";

        return replyOf(autostartWriteOutcome(asked, await actions.setAutostart(asked)));
      } catch (error) {
        // The port answers machine states rather than throwing; a throw is a
        // wiring defect that happened before any state could change, so the
        // refusal keeps the reader's line instead of claiming an unknown write.
        return refused(messageOf(error));
      }
    },
  };
}

/**
 * Build the owner entry the panel command chain registers.
 *
 * @param deps the installed port, when the caller supplies one
 * @returns the owner entry
 */
export function createAutostartCommandOwner(
  deps: AutostartCommandDispatchDeps = {},
): PanelCommandChainOwner {
  const dispatch = createAutostartCommandDispatch(deps);

  return { owner: AUTOSTART_COMMAND_OWNER, current: () => dispatch };
}

/** The panel dispatch type this module's `run` answers, named for readers. */
export type AutostartCommandDispatch = PanelCommandDispatch;
