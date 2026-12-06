/**
 * The panel host's read of one conversation's workflow runs: the contract it
 * needs, and the sender that lets the shared read run over this host's command
 * route.
 *
 * ## Why the reading types are declared here
 *
 * The shared read lives in `packages/core` and returns the engine's whole answer:
 * the run, its phases, the log tail and the execution paths. The page draws the
 * status, the description, the start time and the counters, so this shell's
 * crossing carries exactly those. Declaring the contract structurally keeps the
 * projection's shape in one place and lets a core reading with more members
 * satisfy it without a second definition.
 *
 * ## Why the sender is a module of its own
 *
 * The shared read sends through a port that answers the engine client's result;
 * the panel's command route answers the command layer's reply. The sender is the
 * seam between the two, and it is the only place in this shell that knows the
 * difference. It never names the capability: the shared read builds the request,
 * and forwarding the name it chose keeps the capability vocabulary in the package
 * that owns the table.
 *
 * ## What a failure keeps
 *
 * The command layer's five codes are classified into the engine client's seven,
 * keeping the layer's own sentence as `detail` and the engine's words beside it.
 * An `accepted` completion where the read owed a correlated answer is a contract
 * violation: nothing arrived that the decoder could read, so it is reported as
 * `MALFORMED_RESPONSE`.
 */

import type { CommandCall, CommandReply, CommandRequest, CommandResult } from "@haruyuki/core";
import type { EngineClientError } from "@haruyuki/core";

/** The pair one read is scoped by: the host's confirmed agent and conversation. */
export interface WorkflowRunsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The run members this shell forwards.
 *
 * Declared structurally rather than imported from the core package: the shared
 * reading carries more, and a definition here states exactly what crosses into
 * the panel.
 */
export interface WorkflowRunReadingLike {
  readonly taskId: string;
  readonly name: string;
  readonly description: string;
  readonly status: string;
  readonly startedAtMs: number;
  readonly finishedAtMs: number | null;
  readonly durationMs: number;
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  readonly totalTokens: number;
  readonly error: string | null;
}

/** The reading a successful core read settles to, structurally. */
export interface WorkflowExecutionsReadingLike {
  readonly runs: readonly WorkflowRunReadingLike[];
  readonly retentionMs: number;
  readonly empty: boolean;
}

/** One failure a core read settles to, structurally. */
export interface WorkflowExecutionsFailureLike {
  readonly code: string;
  readonly message: string;
  readonly engineText: string | null;
}

/** What one core read answers. */
export type WorkflowExecutionsOutcomeLike =
  | { readonly ok: true; readonly value: WorkflowExecutionsReadingLike }
  | { readonly ok: false; readonly failure: WorkflowExecutionsFailureLike };

/** The read the panel channel calls; the core reader satisfies it. */
export interface WorkflowRunsReadPort {
  read(scope: WorkflowRunsScope): Promise<WorkflowExecutionsOutcomeLike>;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Classify one failed command reply for the shared read's port.
 *
 * @param reply the failed command reply
 * @returns the engine-client failure the read sees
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
        reply.detail ?? "the command layer does not know the workflow run list",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText(
        "REJECTED",
        reply.detail ?? "the command layer refused the workflow run list",
      );
    default:
      // Every remaining code is an engine client code: the command layer carries
      // those unchanged, so the read's classification sees the real one.
      return withText(
        reply.code,
        reply.detail ?? "the command layer refused the workflow run list",
      );
  }
}

/**
 * Build the shared read's sender over this host's command route.
 *
 * One attempt, no retry: a read that timed out is a question the engine did not
 * answer, and asking again would be a second read nobody requested.
 *
 * @param invoke the command route to the child
 * @returns the port the shared read sends through
 */
export function createWorkflowExecutionsSend(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (request: CommandRequest) => Promise<CommandResult> {
  return async (request) => {
    const call: CommandCall = {
      capability: request.capability,
      // The capability's input is empty, and a body is still required: the
      // command layer reads a plain object, not `undefined`.
      body: isRecord(request.body) ? request.body : {},
      ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    };

    let reply: CommandReply;

    try {
      reply = await invoke(call);
    } catch {
      return {
        ok: false,
        error: { code: "SEND_FAILED", detail: "the command path threw instead of answering" },
      };
    }

    if (reply.ok) {
      return reply.completion === "answered"
        ? { ok: true, data: reply.data, raw: reply.data }
        : {
            ok: false,
            error: {
              code: "MALFORMED_RESPONSE",
              detail: "the workflow read reported acceptance where an answer was owed",
            },
          };
    }

    return { ok: false, error: engineFailureOf(reply) };
  };
}
