/**
 * The maintenance command dispatcher: the panel's canonical paths for doctor,
 * reflect, `/memory init` and recompile, plus the two host-side record paths,
 * bound to the extension host's live connection and to the shared maintenance
 * verbs.
 *
 * Why the dispatch is one place
 *   The panel's command line, a palette entry and a future session menu all name
 *   the same paths, and each of them needs the same four facts: which home
 *   and generation is live, which agent and conversation the host trusted, what
 *   the reader typed after the path, and — for a recompile — whether a person
 *   said yes to the cache and cost warning. Assembling that here is what keeps a
 *   second surface from deciding a different target for the same line.
 *
 * Why the verbs are not re-implemented
 *   The gates (busy, waiting approval, stale connection), the command
 *   advertisement reading, the single-flight rule and the settlement of each
 *   answer already live in the shared maintenance module. This file chooses a
 *   path, stamps the live scope and maps the shared outcome into the panel's
 *   reply vocabulary; it owns no decision of its own, so there is no second
 *   opinion about whether a doctor run "completed".
 *
 * Why the declaration is injected instead of read here
 *   The runtime's `supported_commands` list belongs to the connection that sent
 *   it, not to a conversation row, and the store projects it under the agent
 *   scope the device frame was filed under. The host passes the reading in; this
 *   dispatcher never invents a list, never parses a device frame, and never
 *   sends on "the runtime did not say this time" — the shared module refuses
 *   that as an unreadable declaration.
 *
 * Why the target is stamped here and not carried in the message
 *   A page names the pair it shows; it cannot name a home or a generation. The
 *   panel channel already checked the pair against the document's own binding
 *   before this dispatcher is reached, so the pair is trustworthy, and the two
 *   remaining facts are the host's: they are read at the moment of the run.
 *   Nothing below ever takes a home from the page.
 *
 * Why a recompile ends in a native confirmation
 *   A recompile clears the conversation's cache and can cost another model call.
 *   The shared verb's `confirm` flag is an API precondition, not a person's
 *   agreement: only the host can ask one. This dispatcher asks its injected
 *   native confirmation first, and a cancel or a missing confirmation surface
 *   answers a refusal with nothing sent.
 *
 * Why the doctor answer is not a reply body
 *   Doctor injects a diagnosis prompt as an ordinary user turn; its answer is the
 *   turn the conversation stream draws, and the receipt only says the engine
 *   answered the request. This dispatcher never writes a diagnosis summary into
 *   the receipt, and it does not read the transcript. A completed run again ends
 *   in the engine's answer to that injected turn, which is why the shell's own
 *   conversation feed is the only evidence of what doctor said.
 *
 * Why an unknown outcome is not a refusal
 *   A timeout, a link that closed in flight, an answer that decodes into nothing
 *   attributable: the shared module reports them as `unknown`, and this file
 *   carries that arm as a "re-read" reply. Calling it a refusal would invite a
 *   retry that could run the command twice; calling it completed would claim an
 *   effect nothing measured.
 */

import {
  createMaintenanceCommandActions,
  type CommandCall,
  type CommandErrorCode,
  type CommandReply,
  type MaintenanceCommandActions,
  type MaintenanceCommandId,
  type MaintenanceConversationState,
  type MaintenanceFailureCode,
  type MaintenanceRecompileOutcome,
  type MaintenanceSlashOutcome,
  type MaintenanceTarget,
} from "@haruyuki/core";

import {
  PANEL_COMMAND_ARGS_LIMIT,
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  MAINTENANCE_RECORDS_PATHS,
  runMaintenanceRecordsCommand,
  type MaintenanceRecordsHostPorts,
  type MaintenanceRecordsName,
  type MaintenanceRecordsPorts,
} from "./maintenance-records-command.js";
import {
  MAINTENANCE_WORKFLOWS_PATH,
  runMaintenanceWorkflowsCommand,
  type MaintenanceWorkflowsPorts,
} from "./maintenance-command-workflows.js";

/** Every canonical tree path this dispatcher carries, by verb. */
export const MAINTENANCE_COMMAND_PATHS = Object.freeze({
  doctor: "doctor",
  reflect: "reflect",
  // The tree's word is `/memory init`; the engine's own command is `init`. It is
  // the only memory word with a slash arm, so the other memory paths are absent.
  init: "memory init",
  recompile: "recompile",
  bg: MAINTENANCE_RECORDS_PATHS.bg,
  sessions: MAINTENANCE_RECORDS_PATHS.sessions,
  workflows: MAINTENANCE_WORKFLOWS_PATH,
} as const);

/** One verb this dispatcher carries. */
export type MaintenanceCommandName = keyof typeof MAINTENANCE_COMMAND_PATHS;

/**
 * One verb the shared maintenance module runs.
 *
 * The record paths and the workflow receipt are the host's own: they read a
 * device frame, open a page this shell draws, or print the shared workflow
 * reading, and none of them is an engine slash command with a shared verb.
 */
export type SharedMaintenanceCommandName = Exclude<
  MaintenanceCommandName,
  MaintenanceRecordsName | "workflows"
>;

/** The ports the workflow receipt needs, minus the target the dispatcher stamps. */
export type MaintenanceWorkflowsHostPorts = Omit<
  MaintenanceWorkflowsPorts,
  "agentId" | "conversationId" | "generation"
>;

/** The path-to-verb lookup, built once because every run checks it once. */
const MAINTENANCE_COMMANDS_BY_PATH: ReadonlyMap<string, MaintenanceCommandName> = new Map(
  (Object.entries(MAINTENANCE_COMMAND_PATHS) as readonly [MaintenanceCommandName, string][]).map(
    ([name, path]) => [path, name],
  ),
);

/**
 * @param path a canonical tree path
 * @returns the verb this dispatcher carries for it, or `null` for any other path
 */
export function maintenanceCommandOfPath(path: string): MaintenanceCommandName | null {
  return MAINTENANCE_COMMANDS_BY_PATH.get(path) ?? null;
}

/**
 * The paths the panel's action whitelist must carry for these commands to reach
 * this dispatcher.
 *
 * Read by the composition that owns the whitelist instead of being spelled
 * again, so the list the page advertises and the list the transport accepts
 * cannot drift.
 */
export const MAINTENANCE_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(MAINTENANCE_COMMAND_PATHS),
);

/** What the host's native confirmation is asked to approve. */
export interface MaintenanceCommandConfirmation {
  /** A recompile clears the conversation's cache and may cost a model call. */
  readonly kind: "recompile";
  /** The agent whose conversation would be recompiled. */
  readonly agentId: string;
  /** The conversation that would be recompiled. */
  readonly conversationId: string;
  /** The engine home token, as the host published it. */
  readonly home: string;
  /** The connection generation the command would run under. */
  readonly generation: number;
}

/** The host's native confirmation; resolves `false` when the reader cancels. */
export type MaintenanceNativeConfirm = (
  request: MaintenanceCommandConfirmation,
) => Promise<boolean>;

/** Everything the dispatcher needs from the extension host. */
export interface MaintenanceCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /**
   * The runtime's advertised remote command ids for one agent, or `null`.
   *
   * The host reads this from the connection-scoped `supported_commands`
   * advertisement — the reload contact's own `commandsOf` — and `null` means
   * "not stated on this link", which the shared module refuses rather than
   * treating as an empty advertisement. The ids are the engine's raw spelling;
   * this dispatcher matches them exactly and never normalizes case or aliases.
   */
  readonly commandsOf: (agentId: string) => readonly string[] | null;
  /**
   * The busy and waiting-approval facts for one conversation, or `null`.
   *
   * Per conversation rather than per device: an approval answered in one
   * conversation never blocks another, and a turn writing in one conversation is
   * not a fact about its sibling.
   */
  readonly conversation: (
    agentId: string,
    conversationId: string,
  ) => MaintenanceConversationState | null;
  /** Native confirmation for a recompile; absent means it cannot be offered. */
  readonly confirm?: MaintenanceNativeConfirm;
  /**
   * The record ports the two host-side paths need.
   *
   * The pair, the home and the generation are stamped by this dispatcher from
   * the host's own binding and connection, which is why the caller supplies
   * only the ports and not a target.
   */
  readonly records?: MaintenanceRecordsHostPorts | undefined;
  /**
   * The workflow receipt's ports.
   *
   * The shared workflow read is the one the conversation footer mounts; this
   * dispatcher stamps it with the pair and the generation it verified, so the
   * caller supplies only the read and its late-answer guard.
   */
  readonly workflows?: MaintenanceWorkflowsHostPorts | undefined;
  /**
   * Called after a command the engine answered, so a surface that draws the
   * conversation can re-read. It never fabricates a message: doctor's answer is
   * the injected turn the conversation feed already carries.
   */
  readonly refresh?: () => void;
  /** Diagnostic sink; codes and ids only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the maintenance commands. */
export interface MaintenanceCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/**
 * The panel reply code for every way the shared verbs can decline.
 *
 * A declaration that cannot be read and a command the runtime does not advertise
 * are the same panel answer: the affordance is unavailable on this link. A
 * request that may have landed is `TIMEOUT`, not a refusal, because the caller
 * must re-read rather than retry blindly.
 */
const MAINTENANCE_REPLY_CODES: Readonly<Record<MaintenanceFailureCode, CommandErrorCode>> =
  Object.freeze({
    INVALID_TARGET: "COMMAND_BAD_PAYLOAD",
    UNSUPPORTED_COMMAND: "COMMAND_BAD_PAYLOAD",
    STALE_CONNECTION: "REJECTED",
    DECLARATION_UNREADABLE: "COMMAND_CAPABILITY_UNAVAILABLE",
    UNDECLARED: "COMMAND_CAPABILITY_UNAVAILABLE",
    GUARD_UNREADABLE: "REJECTED",
    BUSY: "REJECTED",
    APPROVAL_PENDING: "REJECTED",
    ALREADY_IN_FLIGHT: "REJECTED",
    UNCONFIRMED: "REJECTED",
    CAPABILITY_UNAVAILABLE: "COMMAND_CAPABILITY_UNAVAILABLE",
    REQUEST_REFUSED: "COMMAND_BAD_PAYLOAD",
    CHANNEL_UNAVAILABLE: "COMMAND_CHANNEL_UNAVAILABLE",
    ENGINE_REFUSED: "REJECTED",
    NO_RECEIPT: "TIMEOUT",
    MALFORMED_RESPONSE: "MALFORMED_RESPONSE",
    RECONNECTED: "TIMEOUT",
    SEND_THREW: "SEND_FAILED",
  });

/** @param data the answered payload @returns one answered reply */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** @param code the closed reply code @param detail the English diagnostic @returns one refusal */
function refused(code: CommandErrorCode, detail: string): CommandReply {
  return { ok: false, code, detail };
}

/** @param detail the English diagnostic @returns the bad-request refusal */
function badPayload(detail: string): CommandReply {
  return refused("COMMAND_BAD_PAYLOAD", detail);
}

/** @param detail the English diagnostic @returns the unavailable refusal */
function unavailable(detail: string): CommandReply {
  return refused("COMMAND_CAPABILITY_UNAVAILABLE", detail);
}

/**
 * @param thrown whatever a collaborator threw
 * @returns one English ASCII sentence for a log or a refusal
 */
function describeError(thrown: unknown): string {
  return thrown instanceof Error && thrown.message !== ""
    ? thrown.message
    : "the maintenance command failed without a message";
}

/**
 * Carry one unknown outcome into the panel's vocabulary.
 *
 * The engine's own words, when something readable arrived, are quoted verbatim;
 * they are never parsed for control flow.
 *
 * @param outcome the shared unknown arm
 * @returns the reply a page must read as "re-read, do not retry"
 */
function unknownReply(outcome: {
  readonly code: MaintenanceFailureCode;
  readonly detail: string;
  readonly engineText?: string;
}): CommandReply {
  const base = MAINTENANCE_REPLY_CODES[outcome.code];

  return {
    ok: false,
    code: base === "REJECTED" ? "TIMEOUT" : base,
    detail: outcome.detail,
    ...(outcome.engineText === undefined ? {} : { engineText: outcome.engineText }),
  };
}

/** One shared outcome projected into the panel's reply. */
function failureReply(outcome: {
  readonly state: "refused" | "unknown";
  readonly code: MaintenanceFailureCode;
  readonly detail: string;
  readonly engineText?: string;
}): CommandReply {
  if (outcome.state === "unknown") return unknownReply(outcome);

  return {
    ok: false,
    code: MAINTENANCE_REPLY_CODES[outcome.code],
    detail: outcome.detail,
    ...(outcome.engineText === undefined ? {} : { engineText: outcome.engineText }),
  };
}

/**
 * Build the dispatcher over the shared verbs and the host's native ports.
 *
 * @param deps the live connection, the declaration and guard readings, the
 *   native confirmation and the refresh sink
 * @returns the dispatcher the panel channel calls, with a path guard
 */
export function createMaintenanceCommandDispatch(
  deps: MaintenanceCommandDispatchDeps,
): MaintenanceCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  // Built once so the shared module's single-flight table covers every run of
  // this dispatcher. The getters inside read the live connection at each fence,
  // so one handle still observes a home switch or a child restart.
  const actions: MaintenanceCommandActions = createMaintenanceCommandActions({
    // The home is read at call time, not captured when the verb started: the
    // runtime refuses a call for a home it no longer serves.
    invoke: (call: CommandCall) => deps.source.invoke(deps.source.connection().home, call),
    connection: () => {
      const connection = deps.source.connection();

      return { home: connection.home, generation: connection.generation };
    },
    supportedCommands: (agentId: string) => deps.commandsOf(agentId),
    conversation: (agentId: string, conversationId: string) =>
      deps.conversation(agentId, conversationId),
  });

  /**
   * @param code the diagnostic code @param detail optional structured fields
   * @returns nothing; a broken sink never fails a command
   */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /** The live connection, or `null` when the runtime cannot state one. */
  function liveConnection(): { readonly home: string; readonly generation: number } | null {
    try {
      const connection = deps.source.connection();

      if (
        typeof connection.home !== "string" ||
        connection.home === "" ||
        !Number.isSafeInteger(connection.generation) ||
        connection.generation < 1
      ) {
        return null;
      }

      return { home: connection.home, generation: connection.generation };
    } catch {
      return null;
    }
  }

  /** Tell the conversation surface that an answered command may have moved it. */
  function announce(): void {
    if (deps.refresh === undefined) return;

    try {
      deps.refresh();
    } catch (thrown: unknown) {
      report("MAINTENANCE_COMMAND_REFRESH_FAILED", { detail: describeError(thrown) });
    }
  }

  /**
   * Ask the host's native confirmation for a recompile.
   *
   * @param request what the reader is being asked to approve
   * @returns `null` when accepted, or the reply that stops the command
   */
  async function confirmRecompile(
    request: MaintenanceCommandConfirmation,
  ): Promise<CommandReply | null> {
    if (deps.confirm === undefined) {
      return unavailable(
        "this shell has no native confirmation, so the recompile was not started.",
      );
    }

    let accepted: boolean;

    try {
      accepted = await deps.confirm(request);
    } catch (thrown: unknown) {
      return refused("REJECTED", describeError(thrown));
    }

    return accepted
      ? null
      : refused("REJECTED", "the reader cancelled before the recompile was sent.");
  }

  /**
   * Run one verb for one checked binding.
   *
   * @param name the verb @param scope the pair the host verified
   * @param args the raw arguments after the path
   * @returns the engine's answer, or a mapped refusal
   */
  async function runVerb(
    name: MaintenanceCommandName,
    scope: PanelCommandScope,
    args: string,
  ): Promise<CommandReply> {
    const live = liveConnection();

    if (live === null) {
      return refused(
        "NOT_CONNECTED",
        "the maintenance command was not run because no current connection could be named.",
      );
    }

    if (typeof scope.agentId !== "string" || scope.agentId.trim() === "") {
      return badPayload("the command named no agent.");
    }

    if (typeof scope.conversationId !== "string" || scope.conversationId.trim() === "") {
      return badPayload("the command named no conversation.");
    }

    const target: MaintenanceTarget = {
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      scope: live,
    };

    try {
      // The two record paths are the host's own: the shared module runs engine
      // slash commands, while a device-status reading and a page entry belong to
      // this shell. They are given the pair and connection this run stamped.
      if (name === "bg" || name === "sessions") {
        const records = deps.records;

        if (records === undefined) {
          return unavailable(
            "this shell has no records route, so the maintenance records command was not run.",
          );
        }

        const ports: MaintenanceRecordsPorts = {
          ...records,
          agentId: target.agentId,
          conversationId: target.conversationId,
          generation: live.generation,
        };

        return await runMaintenanceRecordsCommand(name, ports, args);
      }

      // The workflow view is the host's too, and it is a read: the shared read
      // answers the engine's retained runs for the pair this run stamped. It adds
      // no verb the engine does not implement, and it offers no word that would
      // start, stop or delete a run.
      if (name === "workflows") {
        const workflows = deps.workflows;

        if (workflows === undefined) {
          return unavailable(
            "this shell has no workflow read, so the workflow runs were not read.",
          );
        }

        const ports: MaintenanceWorkflowsPorts = {
          ...workflows,
          agentId: target.agentId,
          conversationId: target.conversationId,
          generation: live.generation,
        };

        return await runMaintenanceWorkflowsCommand(ports, args);
      }

      if (name === "recompile") {
        if (args.trim() !== "") {
          return badPayload("the recompile command takes no arguments.");
        }

        const gate = await confirmRecompile({
          kind: "recompile",
          agentId: target.agentId,
          conversationId: target.conversationId,
          home: live.home,
          generation: live.generation,
        });

        if (gate !== null) return gate;

        const outcome: MaintenanceRecompileOutcome = await actions.recompile(target, {
          // The native confirmation above is the person's agreement; the shared
          // verb's flag is the API precondition that the caller obtained one.
          confirm: true,
        });

        if (outcome.state === "completed") {
          announce();

          return answered({
            commandId: outcome.commandId,
            conversationId: outcome.conversationId,
            result: outcome.result,
            settlement: outcome.settlement,
          });
        }

        return failureReply(outcome);
      }

      const text = args.trim();
      const outcome: MaintenanceSlashOutcome = await actions.runSlash(
        target,
        name,
        text === "" ? undefined : text,
      );

      if (outcome.state === "completed") {
        announce();

        return answered({
          commandId: outcome.commandId,
          output: outcome.output,
          settlement: outcome.settlement,
        });
      }

      return failureReply(outcome);
    } catch (thrown: unknown) {
      report("MAINTENANCE_COMMAND_DISPATCH_FAILED", {
        commandId: name,
        detail: describeError(thrown),
      });

      return refused("REJECTED", describeError(thrown));
    }
  }

  return {
    handles(path) {
      return maintenanceCommandOfPath(path) !== null;
    },

    async run(scope, path, args) {
      const name = maintenanceCommandOfPath(path);

      if (name === null) {
        return refused(
          "COMMAND_UNKNOWN_CAPABILITY",
          "this path is not carried by the maintenance command dispatcher.",
        );
      }

      if (typeof args !== "string" || args.length > PANEL_COMMAND_ARGS_LIMIT) {
        return badPayload("the command carried unreadable arguments.");
      }

      return runVerb(name, scope, args);
    },
  };
}

/** The command id a shared slash path names, for a surface that logs one. */
export function maintenanceCommandIdOf(name: SharedMaintenanceCommandName): MaintenanceCommandId {
  return name;
}
