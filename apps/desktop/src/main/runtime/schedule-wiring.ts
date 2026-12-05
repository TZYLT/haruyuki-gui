/**
 * The desktop's composition of the shared scheduled-task data plane.
 *
 * ## Why this module exists
 *
 * `registerScheduleIpc` owns attribution: it re-resolves the pane claim, builds
 * the agent scope from it, proves a task's owner before a write leaves, and
 * classifies the answer. What it deliberately does not own is the command
 * client, and a capability literal written in a shell file is the wiring smell
 * the capability gate refuses. This module is the seam between the two: it
 * composes the shared schedule action over the lifecycle's command invoker and
 * registers the route, so `main/services.ts` names one function.
 *
 * ## Why the capability name is looked up rather than written
 *
 * The schedule action's port is the one place an action becomes a command, so
 * the family's capability names have to be resolved here. They are read from the
 * protocol table by family and operation (`schedule.` + action) and validated by
 * `isCapabilityName`, rather than copied as literals: the capability gate exists
 * so that adding a capability does not require a shell edit, and a literal here
 * would be exactly the copy it refuses. An operation the installed build does
 * not register is answered as `UNKNOWN_COMMAND`, which the data plane reports as
 * `unsupported`, instead of sending a command nobody declared.
 *
 * ## What a failure keeps
 *
 * The schedule action's port takes the engine client's failure shape, while the
 * command layer can fail with its own five codes. Each command-layer code is
 * mapped to the client code that names the same fact and the command layer's own
 * sentence is kept as `detail`; every remaining code is already the engine
 * client's and travels unchanged, including a timeout and a missing link, so the
 * action's classification sees the real one. The engine's own words
 * (`engineText`) travel beside the code untouched and are never parsed.
 *
 * ## Why `deleteAll` is composed here
 *
 * The shared data plane has no clear action yet: its receipt names the agent and
 * the deleted count, and the wire requires the agent id in the body. The route
 * hands this module the verified agent; nothing else can widen the clear.
 */

import {
  createScheduleActions,
  isCapabilityName,
  type CommandCall,
  type CommandReply,
  type CommandResult,
  type EngineClientError,
  type ScheduleAction,
  type ScheduleActions,
  type ScheduleCommandPort,
} from "@haruyuki/core";

import type { ScheduleActionFailure, ScheduleDeleteAllReading } from "./schedule-ipc.js";
import {
  registerScheduleIpc,
  type ScheduleClaimRegistry,
  type ScheduleIpcMain,
  type ScheduleSenderLedger,
} from "./schedule-ipc.js";

/** The optional diagnostic sink; absent means silent. */
export interface ScheduleWiringOptions {
  /** Diagnostic sink; codes only, never a task id, a body or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The capability family the schedule actions are registered under. */
const SCHEDULE_FAMILY = "schedule";

/** The refusal for an operation this build does not register. */
const UNKNOWN_OPERATION_TEXT = "this build registers no command for that schedule operation";

/**
 * Resolve one schedule operation to the capability the protocol declares.
 *
 * The name is composed from the family and the operation and then checked
 * against the installed table: a build that registers the family without this
 * operation answers `null`, so the sender refuses instead of sending a command
 * no capability declared. The family prefix itself is not a capability name, so
 * the capability gate sees no copied name here.
 *
 * @param operation the action the data plane asked for
 * @returns the capability name, or `null` when this build does not register it
 */
function scheduleCapabilityOf(operation: string): string | null {
  const candidate = `${SCHEDULE_FAMILY}.${operation}`;

  return isCapabilityName(candidate) ? candidate : null;
}

/**
 * Read the engine's own message out of a failed command reply.
 *
 * @param reply the failed command reply
 * @returns an engine-client failure carrying the real classification
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the schedule command",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the schedule command");
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the action's classification sees the real one.
      return withText(reply.code, reply.detail ?? "the command layer refused the schedule command");
  }
}

/**
 * Send one command through the lifecycle and fold its reply into the action's
 * transport shape.
 *
 * The schedule commands are request/response capabilities; an `accepted`
 * completion carries no correlated answer, so it is a contract violation rather
 * than a result. One attempt, no retry: a retried trigger is a second run.
 *
 * @param command the command invoker the lifecycle hosts
 * @param call the capability and body to send
 * @returns the decoded answer, or the classified failure
 */
async function dispatched(
  command: { invoke(call: CommandCall): Promise<CommandReply> },
  call: CommandCall,
): Promise<CommandResult> {
  let reply: CommandReply;

  try {
    reply = await command.invoke(call);
  } catch {
    return {
      ok: false,
      error: {
        code: "SEND_FAILED",
        detail: "the command path threw instead of answering; whether the request left is unknown.",
      },
    };
  }

  if (reply.ok) {
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : {
          ok: false,
          error: {
            code: "MALFORMED_RESPONSE",
            detail: "the schedule command reported acceptance where an answer was owed",
          },
        };
  }

  return { ok: false, error: engineFailureOf(reply) };
}

/**
 * Build the action port the route drives.
 *
 * @param command the command invoker the lifecycle hosts
 * @returns the port the shared schedule action sends through
 */
function schedulePortOf(command: {
  invoke(call: CommandCall): Promise<CommandReply>;
}): ScheduleCommandPort {
  return async (request) => {
    const capability = scheduleCapabilityOf(request.action);

    if (capability === null) {
      return {
        ok: false,
        error: { code: "UNKNOWN_COMMAND", detail: UNKNOWN_OPERATION_TEXT },
      };
    }

    return dispatched(command, {
      capability,
      body: request.body as unknown as Record<string, unknown>,
    });
  };
}

/**
 * Map one transport failure onto the action's failure vocabulary.
 *
 * @param error the engine client's failure
 * @returns the action failure the route classifies
 */
function scheduleFailureOf(error: EngineClientError): ScheduleActionFailure {
  switch (error.code) {
    case "REJECTED":
      return {
        code: "refused",
        message: "the engine refused the schedule command",
        engineText: error.engineText ?? null,
        clientCode: error.code,
      };
    case "UNKNOWN_COMMAND":
      return {
        code: "unsupported",
        message: "the engine does not implement this schedule command",
        engineText: error.engineText ?? null,
        clientCode: error.code,
      };
    case "TIMEOUT":
      return { code: "timeout", message: "the schedule command timed out", clientCode: error.code };
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return {
        code: "unavailable",
        message: "the schedule command could not be delivered",
        clientCode: error.code,
      };
    case "MALFORMED_RESPONSE":
      return {
        code: "malformed-reply",
        message: "the engine frame could not be read",
        clientCode: error.code,
      };
  }
}

/**
 * Build the clear port over the verified agent.
 *
 * @param command the command invoker the lifecycle hosts
 * @returns the port the route calls to clear an agent's store
 */
function deleteAllPortOf(command: {
  invoke(call: CommandCall): Promise<CommandReply>;
}): (
  agentId: string,
) => Promise<
  | { readonly ok: true; readonly value: ScheduleDeleteAllReading }
  | { readonly ok: false; readonly error: ScheduleActionFailure }
> {
  return async (agentId) => {
    const capability = scheduleCapabilityOf("deleteAll");

    if (capability === null) {
      return { ok: false, error: { code: "unsupported", message: UNKNOWN_OPERATION_TEXT } };
    }

    const result = await dispatched(command, { capability, body: { agent_id: agentId } });

    if (!result.ok) return { ok: false, error: scheduleFailureOf(result.error) };

    const payload =
      typeof result.data === "object" && result.data !== null && !Array.isArray(result.data)
        ? (result.data as Record<string, unknown>)
        : null;
    const deleted = payload?.["deleted"];
    const echoedAgent = payload?.["agent_id"];

    if (typeof deleted !== "number" || typeof echoedAgent !== "string") {
      return {
        ok: false,
        error: { code: "malformed-reply", message: "the clear receipt could not be read" },
      };
    }

    return { ok: true, value: { agentId: echoedAgent, deleted } };
  };
}

/**
 * Compose the shared action and register the renderer route.
 *
 * The four required facts are positional rather than one object so the
 * composition root can name them in one line beside its other registrars; the
 * optional sink stays in an object because absent is the normal case.
 *
 * @param ipc the process's `ipcMain`
 * @param command the command invoker the lifecycle hosts
 * @param bindings the pane claims this process has verified
 * @param ledger the sender identity and document generation a claim is re-read through
 * @param options the diagnostic sink
 * @returns the channel's disposer; a second call removes nothing
 */
export function registerScheduleWiring(
  ipc: ScheduleIpcMain,
  command: { invoke(call: CommandCall): Promise<CommandReply> },
  bindings: ScheduleClaimRegistry,
  ledger: ScheduleSenderLedger,
  options: ScheduleWiringOptions = {},
): () => void {
  const actions: ScheduleActions = createScheduleActions(schedulePortOf(command));

  return registerScheduleIpc({
    ipc,
    bindings,
    ledger,
    schedule: {
      list: actions.list,
      get: actions.get,
      runs: actions.runs,
      add: actions.add,
      update: actions.update,
      trigger: actions.trigger,
      pause: actions.pause,
      resume: actions.resume,
      delete: actions.delete,
      deleteAll: deleteAllPortOf(command),
    },
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}

/** The action names the shared data plane builds, kept for the wiring test. */
export const SCHEDULE_WIRED_ACTIONS = [
  "list",
  "get",
  "runs",
  "add",
  "update",
  "trigger",
  "pause",
  "resume",
  "delete",
] as const satisfies readonly ScheduleAction[];
