/**
 * The panel's recall commands: the four words the engine backs, bound to the
 * extension host's live connection and to the shared recall actions.
 *
 * Why the verbs are not re-implemented
 *   The status decode, the argument validation and the shape of each answer
 *   already live in the shared recall action module, which the child's settings
 *   host mounts for the settings page. This module chooses a path, stamps the
 *   live scope and turns one answer into the panel's reply vocabulary; it owns no
 *   decision of its own, so a command and the settings page cannot disagree
 *   about what the engine reported.
 *
 * Why the target is read at run time
 *   A panel names the pair it shows, never a home or a generation: the panel
 *   channel already checked that pair against the document's own binding, and
 *   the activation is the host's fact. The home is therefore read when the
 *   request is composed, and a page stamped under an activation this host no
 *   longer serves is refused instead of written into the new one.
 *
 * Why every write ends in a read
 *   The engine's answer to a switch, a build or a cancel says what the request
 *   did, never what the index looks like afterwards, and a cancel is answered
 *   before the build stops. Each receipt therefore ends with a status read, and
 *   a failed read is reported as such. Nothing here says an index is ready or
 *   indexed: only the engine's status rows say that.
 *
 * Why an unknown answer is not a refusal
 *   A timeout, a link that closed in flight, an answer that decoded into
 *   nothing attributable: this side reports them as unknown, so the page keeps
 *   the reader's line and invites a status read rather than a blind retry.
 */

import {
  createRecallSettingsActions,
  type CommandReply,
  type CommandCall,
  type RecallCommandPort,
  type RecallIndexStatus,
  type RecallSettingsActions,
  type RecallSettingsFailure,
  type RecallSettingsResult,
} from "@haruyuki/core";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";

/** The canonical paths, in the spellings the command tree declares. */
export const RECALL_COMMAND_PATHS = Object.freeze({
  status: "recall status",
  on: "recall on",
  off: "recall off",
  build: "recall build",
  memoryStatus: "memory recall status",
  memoryOn: "memory recall on",
  memoryOff: "memory recall off",
  memoryBuild: "memory recall build",
} as const);

/** The one action each path carries. */
type RecallCommandVerb = "status" | "on" | "off" | "build";

/** Every canonical path this dispatcher carries, by verb. */
const VERB_BY_PATH: ReadonlyMap<string, RecallCommandVerb> = new Map(
  Object.entries(RECALL_COMMAND_PATHS).map(([key, path]) => [
    path,
    (key.startsWith("memory")
      ? key.slice("memory".length).toLowerCase()
      : key) as RecallCommandVerb,
  ]),
);

/** The paths the panel's whitelist must carry for these commands to arrive. */
export const RECALL_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(RECALL_COMMAND_PATHS),
);

/**
 * @param path a canonical tree path
 * @returns the verb this dispatcher carries for it, or `null` for any other path
 */
export function recallCommandVerbOf(path: string): RecallCommandVerb | null {
  return VERB_BY_PATH.get(path) ?? null;
}

/** What the dispatcher needs from the extension host. */
export interface RecallCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /** Diagnostic sink; codes only, never the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the recall commands. */
export interface RecallCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/**
 * The engine's own reading, in one line per fact it reported.
 *
 * @param status the decoded status the shared action returned
 * @returns the receipt body, always stating what the read found
 */
export function recallStatusLine(status: RecallIndexStatus): string {
  const lines = [
    `vector recall is ${status.enabled ? "on" : "off"}; ${
      status.ready ? "ready for queries" : "not ready for queries"
    }; backend ${status.backend}, model ${status.model}`,
  ];

  if (status.space === null) {
    lines.push("index space: none reported for this agent");
  } else {
    lines.push(
      `index space: ${status.space.model}, ${String(status.space.chunks)} chunks from ${String(
        status.space.conversations,
      )} conversations, coverage ${String(status.space.coverage)}, built ${
        status.space.builtAt ?? "at an unreported time"
      }`,
    );
  }

  if (status.build === null) {
    lines.push("build: none reported for this agent");
  } else {
    const failure = status.build.error === null ? "" : `: ${String(status.build.error)}`;

    lines.push(
      `build: ${status.build.state}, ${String(status.build.processedChunks)}/${String(
        status.build.totalChunks,
      )} chunks${failure}`,
    );
  }

  if (status.failure !== null) lines.push(`engine failure: ${status.failure}`);
  if (status.egress) lines.push("query text leaves this machine: the endpoint is not local");

  return lines.join("\n");
}

/**
 * The receipt for `/recall status`.
 *
 * @param status the decoded status
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt the input area draws
 */
export function recallStatusReceipt(status: RecallIndexStatus, scope: string): string {
  return `recall status for ${scope}\n${recallStatusLine(status)}`;
}

/** The status read that follows a write, or the sentence saying it failed. */
function afterWrite(reread: RecallSettingsResult<RecallIndexStatus>): string {
  return reread.ok
    ? `status after the write:\n${recallStatusLine(reread.value)}`
    : `the status could not be read back after the write: ${reread.error.message}\nRun /recall status to read it again.`;
}

/**
 * The receipt for an accepted switch.
 *
 * @param path the canonical path the reader typed
 * @param started whether the engine reported that a first build started
 * @param reason the engine's sentence when it did not
 * @param reread the status read after the write
 * @param scope the agent and conversation the write was filed under
 * @returns the receipt the input area draws
 */
export function recallSwitchReceipt(
  path: string,
  started: boolean | null,
  reason: string | null,
  reread: RecallSettingsResult<RecallIndexStatus>,
  scope: string,
): string {
  const firstBuild =
    started === true
      ? ", and the engine started a first build"
      : reason === null
        ? ""
        : `; no first build started: ${reason}`;

  return [
    `${path} for ${scope}: the engine accepted the switch${firstBuild}`,
    afterWrite(reread),
  ].join("\n");
}

/**
 * The receipt for an accepted build request.
 *
 * @param reread the status read after the request
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt the input area draws
 */
export function recallBuildReceipt(
  reread: RecallSettingsResult<RecallIndexStatus>,
  scope: string,
): string {
  return [
    `recall build for ${scope}: the engine accepted the request and started a build`,
    afterWrite(reread),
  ].join("\n");
}

/**
 * The receipt for an accepted cancel request.
 *
 * The answer deliberately reports no outcome: the engine answers before the
 * build stops, so the read is the only thing that may say whether one is live.
 *
 * @param reread the status read after the request
 * @param scope the agent and conversation the request was filed under
 * @returns the receipt the input area draws
 */
export function recallCancelReceipt(
  reread: RecallSettingsResult<RecallIndexStatus>,
  scope: string,
): string {
  const accepted = `recall build --cancel for ${scope}: the engine accepted the cancel request`;

  if (!reread.ok) {
    return `${accepted}\nthe status could not be read back afterwards: ${reread.error.message}\nRun /recall status to see whether a build is still running.`;
  }

  const build = reread.value.build;

  if (build === null) return `${accepted}\nstatus after the request: no build is reported now`;
  if (build.state === "running" || build.state === "cancelling") {
    return `${accepted}\nstatus after the request: the build is still running (${String(
      build.processedChunks,
    )}/${String(build.totalChunks)} chunks). Run /recall status to read it again.`;
  }

  return `${accepted}\nstatus after the request: the last build is ${build.state}`;
}

/** The engine-side codes the command layer adds, mapped onto the client's set. */
const ENGINE_CODE_OF: Readonly<Record<string, "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED">> = {
  COMMAND_UNKNOWN_CAPABILITY: "UNKNOWN_COMMAND",
  COMMAND_CAPABILITY_UNAVAILABLE: "UNKNOWN_COMMAND",
  COMMAND_SCOPE_REQUIRED: "REJECTED",
  COMMAND_BAD_PAYLOAD: "REJECTED",
  COMMAND_CHANNEL_UNAVAILABLE: "NOT_CONNECTED",
};

/** The engine-client codes this module passes through unchanged. */
const CLIENT_CODES: ReadonlySet<string> = new Set([
  "TIMEOUT",
  "UNKNOWN_COMMAND",
  "REJECTED",
  "NOT_CONNECTED",
  "SEND_FAILED",
  "MALFORMED_RESPONSE",
  "AUTH_FAILED",
]);

/**
 * Read one command-layer failure as the shared action's send answer.
 *
 * The shared module only branches on the code and on the engine's own sentence,
 * so a code it does not know is reported as a rejection rather than made up.
 *
 * @param reply the command layer's failure
 * @returns the send answer the shared action expects
 */
function sendFailure(reply: Extract<CommandReply, { readonly ok: false }>): {
  readonly ok: false;
  readonly error: {
    readonly code: "TIMEOUT" | "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED";
    readonly detail: string;
    readonly engineText?: string;
  };
} {
  const mapped = ENGINE_CODE_OF[reply.code];
  const code = CLIENT_CODES.has(reply.code)
    ? (reply.code as "TIMEOUT" | "UNKNOWN_COMMAND" | "REJECTED" | "NOT_CONNECTED")
    : (mapped ?? "REJECTED");

  return {
    ok: false,
    error: {
      code,
      detail: reply.detail ?? "the command layer refused the recall request",
      ...(reply.engineText === undefined ? {} : { engineText: reply.engineText }),
    },
  };
}

/**
 * Build the dispatcher over the workspace runtime.
 *
 * @param deps the live connection and the log sink
 * @returns the panel channel's half of the recall commands
 */
export function createRecallCommandDispatch(
  deps: RecallCommandDispatchDeps,
): RecallCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /** Read the status the last command left, and say what it proved. */
  type ReadAfterWrite = RecallSettingsResult<RecallIndexStatus>;

  /** One shared action instance for one agent, over the live child. */
  const actionsFor = (agentId: string): RecallSettingsActions => {
    const port: RecallCommandPort = {
      agentId,
      send: async (request) => {
        const live = deps.source.connection();
        const body = request.body;

        if (typeof body !== "object" || body === null || Array.isArray(body)) {
          return {
            ok: false,
            error: { code: "REJECTED", detail: "the recall request carried no body" },
          };
        }

        const call: CommandCall = {
          capability: request.capability,
          body: body as Record<string, unknown>,
          ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
        };
        const reply = await deps.source.invoke(live.home, call);

        if (reply.ok) {
          return reply.completion === "answered"
            ? { ok: true, data: reply.data, raw: reply }
            : {
                ok: false,
                error: {
                  code: "TIMEOUT",
                  detail: "the engine wrote the request but sent no answer",
                },
              };
        }

        return sendFailure(reply);
      },
    };

    return createRecallSettingsActions(port);
  };

  /** The sentence a page stamped under another activation is refused with. */
  const staleReason = (scope: PanelCommandScope): string | null => {
    const origin = scope.origin;

    if (origin === undefined) return null;

    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return "the engine is not connected, so the recall request was not sent";
    }

    if (origin.homeId !== live.home || origin.connectionGeneration !== String(live.generation)) {
      return "the connection moved since this page read it, so the recall request was not sent. Run the command again once the panel is bound to the live connection.";
    }

    return null;
  };

  /** One refusal that proves nothing was sent. */
  const refused = (detail: string): CommandReply => ({ ok: false, code: "REJECTED", detail });

  /** One receipt for the input area. */
  const completed = (output: string): CommandReply => ({
    ok: true,
    completion: "answered",
    data: { output },
  });

  /** Turn one failed action answer into the panel's reply. */
  const failureReply = (failure: RecallSettingsFailure): CommandReply => {
    // A failure classified by the engine client keeps its code: `REJECTED` is an
    // answer that proves nothing ran, while a timeout or a lost link may have
    // happened after the write left. The action's own reasons cover the cases
    // decided before anything was sent.
    const notSent =
      failure.reason === "refused" ||
      failure.reason === "invalid-input" ||
      failure.reason === "scope-mismatch" ||
      failure.reason === "runtime-unavailable" ||
      failure.clientCode === "REJECTED";

    return notSent
      ? {
          ok: false,
          code: "REJECTED",
          detail: failure.message,
          ...(failure.engineText === null ? {} : { engineText: failure.engineText }),
        }
      : {
          ok: false,
          code: "TIMEOUT",
          detail: failure.message,
          ...(failure.engineText === null ? {} : { engineText: failure.engineText }),
        };
  };

  return {
    handles(path: string): boolean {
      return recallCommandVerbOf(path) !== null;
    },

    async run(scope, path, args): Promise<CommandReply> {
      const verb = recallCommandVerbOf(path);

      if (verb === null) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher does not carry that path",
        };
      }

      const usage = verb === "build" ? `usage: /${path} [--cancel]` : `usage: /${path}`;
      const words = args.trim() === "" ? [] : args.trim().split(/\s+/);
      const cancel = verb === "build" && words.length === 1 && words[0] === "--cancel";

      if (
        verb === "build" ? words.length > 1 || (words.length === 1 && !cancel) : words.length > 0
      ) {
        return refused(usage);
      }

      const stale = staleReason(scope);

      if (stale !== null) return refused(stale);

      const target = { agentId: scope.agentId, conversationId: scope.conversationId };
      const scopeText = `${scope.agentId}/${scope.conversationId}`;
      const actions = actionsFor(scope.agentId);
      const readAfterWrite = (): Promise<ReadAfterWrite> => actions.readStatus(target);

      log("recall.command", { verb });

      if (verb === "status") {
        const reading = await actions.readStatus(target);

        return reading.ok
          ? completed(recallStatusReceipt(reading.value, scopeText))
          : failureReply(reading.error);
      }

      if (verb === "on" || verb === "off") {
        const ack = await actions.setEnabled(target, verb === "on");

        if (!ack.ok) return failureReply(ack.error);

        return completed(
          recallSwitchReceipt(
            path,
            ack.value.buildStarted,
            ack.value.reason,
            await readAfterWrite(),
            scopeText,
          ),
        );
      }

      if (cancel) {
        const ack = await actions.cancel(target);

        return ack.ok
          ? completed(recallCancelReceipt(await readAfterWrite(), scopeText))
          : failureReply(ack.error);
      }

      const ack = await actions.build(target, { full: false });

      if (!ack.ok) return failureReply(ack.error);

      if (!ack.value.started) {
        return refused(ack.value.reason ?? "the engine declined to start the recall build");
      }

      return completed(recallBuildReceipt(await readAfterWrite(), scopeText));
    },
  };
}
