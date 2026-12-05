/**
 * The desktop window's maintenance surfaces: the background-process list, its
 * stop, and the hidden-record panel that opens beside them.
 *
 * Why a typed domain section rather than one more transport
 *   The command table resolves `/maintenance bg` and `/maintenance sessions` to
 *   canonical paths; the page asks its command slot whether this pane can run one
 *   and draws the receipt from the answer. Neither of them knows which agent and
 *   conversation the pane shows, which home and connection the request belongs to,
 *   or where the hidden records live. This module is the adapter between the two:
 *   it declares the two actions a domain contributes, builds the section the slot
 *   composes, and turns one answer into the machine receipt the input area draws.
 *
 * Why the receipt is English machine text
 *   A receipt is not something the agent said, and the shared toolbar draws it
 *   verbatim: the route's own refusal sentences, the engine's words and these
 *   receipts all travel as English ASCII so a log and a page read the same text.
 *   A translated catalogue entry would be a second source of truth for the same
 *   sentence, and it would have to be kept equal to the text this side composes.
 *
 * Why the stop offers the list again
 *   A stop whose answer never arrived may have been applied: `unknown` is the only
 *   honest word for it, and the readback is the list itself. Every sentence that
 *   reports an unknown outcome therefore names `/maintenance bg` instead of
 *   suggesting a retry, because sending the same stop twice is not a recovery.
 *
 * Why the hidden records are opened, not drawn here
 *   They already have a read-only surface: the settings page's records section,
 *   fed by the two read verbs of the shared hidden-transcript reader, which has no
 *   send, approval, rename or unhide verb at all. Re-drawing that list in a
 *   receipt would be a second reader of the same records and a second place for
 *   the read-only promise to be broken. This module only navigates to it, and only
 *   for the agent that surface is bound to: switching scope must never carry one
 *   agent's records under another agent's heading.
 *
 * What this module deliberately does not do
 *   It names no channel of its own - the shared channel declaration owns the one
 *   string - and it reads no transcript, sends no message and writes nothing. The
 *   main process re-checks the claim, the connection and the confirmation behind
 *   every request this module builds.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";
import type { BackgroundProcessRow } from "@haruyuki/core";

import type { PaneCommandSection } from "./conversation-command-composition.js";
import { domainActionSection } from "./conversation-command-composition.js";
import {
  readMaintenanceRecordsNavigation,
  type MaintenanceRecordsNavigation,
} from "./maintenance-records-navigation-sink.js";
import {
  MAINTENANCE_RECORDS_CHANNEL,
  type BackgroundProcessesView,
  type BackgroundStopView,
  type MaintenanceRecordsRefusal,
  type MaintenanceRecordsReply,
  type MaintenanceRecordsTarget,
} from "../shared/channels/maintenance-records.js";
import { readWorkspaceSelection } from "./workspace-selection.js";

/** The two canonical paths this domain contributes. */
export const MAINTENANCE_RECORDS_PATHS = Object.freeze({
  bg: "maintenance bg",
  sessions: "maintenance sessions",
} as const);

/**
 * The actions this window declares.
 *
 * The background list is a reading; the hidden records are an open-page action,
 * because the surface that draws them is the settings page's own read-only
 * section and this command's whole job is to put it in front of the reader.
 */
export const DESKTOP_MAINTENANCE_ACTIONS: DomainActionGroup = {
  domain: "maintenance",
  actions: [
    { action: "bg", kind: "read", path: MAINTENANCE_RECORDS_PATHS.bg },
    {
      action: "sessions",
      kind: "open-page",
      path: MAINTENANCE_RECORDS_PATHS.sessions,
      page: "settings",
    },
  ],
};

/** The typed table built from {@link DESKTOP_MAINTENANCE_ACTIONS}. */
export const DESKTOP_MAINTENANCE_CATALOG: DomainActionCatalog = createDomainActionCatalog(
  DESKTOP_MAINTENANCE_ACTIONS,
);

/** The one member of the preload bridge this section uses. */
export interface MaintenanceRecordsBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface MaintenanceRecordsBinding {
  readonly agentId: string;
  readonly conversationId: string;
  /** The engine home token the runtime published. */
  readonly home: string;
  /** The activation of that home the window is serving. */
  readonly generation: number;
}

/** What the window supplies to build one pane's section. */
export interface MaintenanceRecordsSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: MaintenanceRecordsBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: MaintenanceRecordsBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /** The frame's navigation, read at press time; defaults to the sink. */
  readonly navigate?: MaintenanceRecordsNavigation;
  /** The selection the settings page is bound to; defaults to the window's. */
  readonly settingsSelection?: () => { readonly agentId: string | null };
}

/**
 * The usage line a malformed background command is refused with.
 *
 * The path is spelled out because the refusal is shown where the reader typed it,
 * and a bare "invalid" would not say which form is accepted.
 */
const BG_USAGE = "usage: /maintenance bg | /maintenance bg stop <process id>";

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * One request, with the claim left out until the press is handled.
 *
 * Written as its own union rather than `Omit<MaintenanceRecordsWireRequest,
 * "claim">`, because `Omit` over a union collapses the discriminator and would
 * drop the stop's own field.
 */
type RecordsRequest =
  | { readonly verb: "bgList"; readonly target: MaintenanceRecordsTarget }
  | {
      readonly verb: "bgStop";
      readonly target: MaintenanceRecordsTarget;
      readonly processId: string;
    };

/**
 * Describe one row as the receipt's own line.
 *
 * @param row one projected process
 * @returns one English line naming the process, its state and what it is
 */
function rowLine(row: BackgroundProcessRow): string {
  const since =
    row.startedAtMs === null ? "" : `, since ${new Date(row.startedAtMs).toISOString()}`;
  const ending = row.ending;

  if (ending.kind === "shell-command") {
    return `- ${row.processId} [shell command] ${row.status}${since}: ${ending.command}`;
  }

  if (ending.kind === "monitor") {
    const persistent = ending.persistent ? ", persistent" : "";

    return `- ${row.processId} [monitor] ${row.status}${since}: ${ending.description} (source ${ending.source}${persistent})`;
  }

  if (ending.kind === "workflow") {
    const progress =
      ending.progress === null
        ? ""
        : ` (${ending.progress.agentsDone}/${ending.progress.agentsTotal} agents done, ${ending.progress.totalTokens} tokens)`;

    return `- ${row.processId} [workflow] ${row.status}${since}: ${ending.description}${progress}`;
  }

  const subagent = ending.subagentId === null ? "" : ` (subagent ${ending.subagentId})`;
  const error = ending.error === null ? "" : `; reported: ${ending.error}`;

  return `- ${row.processId} [${ending.taskType} task] ${row.status}${since}: ${ending.description}${subagent}${error}`;
}

/**
 * Turn one reading into the receipt the input area draws.
 *
 * An empty list is stated as such rather than as a blank receipt: "nothing is
 * running" is an answer the engine gave, and a reader who saw nothing at all
 * could not tell it from a route that never answered.
 *
 * @param view the reading the main process answered with
 * @param agentId the agent the request named
 * @param conversationId the conversation the request named
 * @returns one receipt, one line per process
 */
export function backgroundProcessesReceipt(
  view: BackgroundProcessesView,
  agentId: string,
  conversationId: string,
): string {
  const scope = `${agentId}/${conversationId}`;

  if (view.rows.length === 0) {
    return `maintenance bg: no background processes are running for ${scope}`;
  }

  const header = `maintenance bg: ${view.rows.length} background process${
    view.rows.length === 1 ? "" : "es"
  } for ${scope}`;
  const lines = view.rows.map(rowLine);

  return `${header}\n${lines.join("\n")}\nStop one with: /maintenance bg stop <process id>`;
}

/**
 * Turn one stop answer into the receipt the input area draws.
 *
 * @param stop what the route answered
 * @param agentId the agent the request named
 * @param conversationId the conversation the request named
 * @returns the receipt; only the engine's own echo is reported as stopped
 */
export function backgroundStopReceipt(
  stop: BackgroundStopView,
  agentId: string,
  conversationId: string,
): string {
  const scope = `${agentId}/${conversationId}`;

  if (stop.state === "stopped") {
    return `stopped background process ${stop.processId} for ${scope}`;
  }

  if (stop.state === "not-stopped") {
    const reason = stop.engineText === null ? "" : `: ${stop.engineText}`;

    return `the engine did not stop background process ${stop.processId} for ${scope}${reason}\nRun /maintenance bg to see what is still running.`;
  }

  return `the stop of background process ${stop.processId} is unknown: its answer did not arrive, so it may or may not have been applied. Run /maintenance bg to read the processes that are still running.`;
}

/**
 * Turn one route refusal into the sentence the receipt draws.
 *
 * A refusal that may have sent something, or a read whose answer never arrived,
 * names the list as the readback; every other sentence is the route's own detail,
 * which already says what was refused and why.
 *
 * @param refusal the refusal the route answered with
 * @returns the sentence to draw
 */
export function maintenanceRecordsRefusalText(refusal: MaintenanceRecordsRefusal): string {
  const detail = isText(refusal.detail) ? refusal.detail : "the maintenance request was refused";

  if (refusal.code === "unknown") {
    return `${detail}\nRun /maintenance bg to read the processes that are still running.`;
  }

  if (refusal.code === "not-listed") {
    return `${detail}\nRun /maintenance bg to see what is running in this conversation.`;
  }

  if (refusal.code === "stale") {
    return `${detail}\nRun /maintenance bg again once the pane and the connection are settled.`;
  }

  if (refusal.engineText !== null) {
    return `${detail}\nThe engine said: ${refusal.engineText}`;
  }

  return detail;
}

/**
 * Read one route answer without trusting its shape.
 *
 * @param value whatever crossed the bridge
 * @returns the answer, or `null` when this window cannot read it
 */
function replyOf(value: unknown): MaintenanceRecordsReply | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === false) {
    const code = value["code"];
    const verb = value["verb"];
    const detail = value["detail"];

    if (!isText(code) || !isText(detail)) return null;

    return {
      ok: false,
      code: code as MaintenanceRecordsRefusal["code"],
      detail,
      verb: verb === "bgList" || verb === "bgStop" ? verb : null,
      sent: value["sent"] === true,
      engineText: isText(value["engineText"]) ? value["engineText"] : null,
      problem: isText(value["problem"])
        ? (value["problem"] as MaintenanceRecordsRefusal["problem"])
        : null,
    };
  }

  if (value["ok"] !== true) return null;

  if (value["verb"] === "bgList" && isRecord(value["reading"])) {
    const rows = value["reading"]["rows"];

    if (!Array.isArray(rows)) return null;

    return {
      ok: true,
      verb: "bgList",
      reading: {
        state: "read",
        generation:
          typeof value["reading"]["generation"] === "number" ? value["reading"]["generation"] : 0,
        rows: rows as BackgroundProcessesView["rows"],
      },
    };
  }

  if (value["verb"] === "bgStop" && isRecord(value["stop"])) {
    const stop = value["stop"];

    if (stop["state"] === "stopped" && isText(stop["processId"])) {
      return { ok: true, verb: "bgStop", stop: { state: "stopped", processId: stop["processId"] } };
    }

    if (stop["state"] === "not-stopped" && isText(stop["processId"])) {
      return {
        ok: true,
        verb: "bgStop",
        stop: {
          state: "not-stopped",
          processId: stop["processId"],
          engineText: isText(stop["engineText"]) ? stop["engineText"] : null,
        },
      };
    }

    if (stop["state"] === "unknown" && isText(stop["processId"])) {
      return { ok: true, verb: "bgStop", stop: { state: "unknown", processId: stop["processId"] } };
    }

    return null;
  }

  return null;
}

/**
 * Build the maintenance section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot run either path
 */
export function buildMaintenanceRecordsSection(
  input: MaintenanceRecordsSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const target: MaintenanceRecordsTarget = {
    agentId: binding.agentId,
    conversationId: binding.conversationId,
    scope: { home: binding.home, generation: binding.generation },
  };

  /**
   * Send one request, or the refusal that stands in for one.
   *
   * The claim is read here rather than captured when the section was built: a
   * re-bind replaces the token, and the token of the binding before the one on
   * screen would be refused by the route for exactly that reason.
   */
  const send = async (
    request: RecordsRequest,
  ): Promise<MaintenanceRecordsReply | ReloadCommandResult> => {
    const claim = input.claim();

    if (claim === null) {
      return {
        kind: "refused",
        reason: "this pane has no verified claim yet, so the maintenance request was not sent.",
      };
    }

    let answer: unknown;

    try {
      answer = await bridge.invoke(MAINTENANCE_RECORDS_CHANNEL, { ...request, claim });
    } catch (thrown: unknown) {
      return {
        kind: "refused",
        reason: thrown instanceof Error ? thrown.message : String(thrown),
      };
    }

    const reply = replyOf(answer);

    if (reply === null) {
      return {
        kind: "refused",
        reason: "the maintenance route answered with something this window cannot read",
      };
    }

    return reply;
  };

  /** The background list, or the stop of one process the list named. */
  const background = async (args: string): Promise<ReloadCommandResult> => {
    const words = args.trim() === "" ? [] : args.trim().split(/\s+/);

    if (words.length === 0) {
      const reply = await send({ verb: "bgList", target });

      if ("kind" in reply) return reply;
      if (!reply.ok) return { kind: "refused", reason: maintenanceRecordsRefusalText(reply) };
      if (reply.verb !== "bgList") {
        return { kind: "refused", reason: "the maintenance route answered another request" };
      }

      // The reading names the connection it belongs to. A receipt drawn from a
      // connection this pane is no longer on would describe an engine that is
      // gone, so the mismatch is reported instead of the rows.
      if (reply.reading.generation !== binding.generation) {
        return {
          kind: "refused",
          reason:
            "the connection moved while the processes were being read. Run /maintenance bg again once this pane is bound to the live connection.",
        };
      }

      return {
        kind: "completed",
        output: backgroundProcessesReceipt(reply.reading, target.agentId, target.conversationId),
      };
    }

    if (words[0] === "stop" && words.length === 2) {
      const processId = words[1] as string;
      const reply = await send({ verb: "bgStop", target, processId });

      if ("kind" in reply) return reply;
      if (!reply.ok) return { kind: "refused", reason: maintenanceRecordsRefusalText(reply) };
      if (reply.verb !== "bgStop") {
        return { kind: "refused", reason: "the maintenance route answered another request" };
      }

      return {
        kind: "completed",
        output: backgroundStopReceipt(reply.stop, target.agentId, target.conversationId),
      };
    }

    return { kind: "refused", reason: BG_USAGE };
  };

  /**
   * Open the settings page's read-only records for this pane's agent.
   *
   * The page is bound to the workspace selection, so a pane that shows another
   * agent cannot make it show this one's records: opening it then would put
   * another agent's records under this pane's heading, which is the cross-agent
   * leak the read surface exists to prevent.
   */
  const openRecords = (args: string): ReloadCommandResult => {
    if (args.trim() !== "") {
      return { kind: "refused", reason: "usage: /maintenance sessions" };
    }

    const navigate = input.navigate ?? readMaintenanceRecordsNavigation();

    if (navigate === null) {
      return {
        kind: "refused",
        reason: "this window cannot open the settings page, so the hidden records were not opened",
      };
    }

    const selection = (input.settingsSelection ?? readWorkspaceSelection)().agentId;

    if (selection !== target.agentId) {
      const shown = selection ?? "no agent";

      return {
        kind: "refused",
        reason: `the settings page shows ${shown}, not ${target.agentId}. Hidden records are read per agent, so nothing was opened.`,
      };
    }

    if (!navigate()) {
      return {
        kind: "refused",
        reason: "the settings page did not open at its hidden records",
      };
    }

    return {
      kind: "completed",
      output: `opened the read-only hidden records for ${target.agentId} in the settings page`,
    };
  };

  /**
   * Run one declared action for this pane.
   *
   * The paths are read off the typed action rather than the raw string, so a
   * declaration and its handler cannot disagree about which path was declared.
   */
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (action.path === MAINTENANCE_RECORDS_PATHS.bg) return background(args);
    if (action.path === MAINTENANCE_RECORDS_PATHS.sessions)
      return Promise.resolve(openRecords(args));

    return Promise.resolve({ kind: "refused", reason: null });
  };

  return domainActionSection({ catalog: DESKTOP_MAINTENANCE_CATALOG, run });
}
