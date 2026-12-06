/**
 * The VS Code shell's maintenance-command composition: the panel's canonical
 * paths for doctor, reflect and recompile, bound to the extension host's live
 * connection, its child's session answers and the editor's native question.
 *
 * Why the composition lives here
 *   The dispatcher carries the paths and maps the shared outcomes into the
 *   panel's reply vocabulary, but it is handed four readings it must not invent:
 *   the live home and generation, the runtime's advertised command ids, the
 *   conversation's busy and approval facts, and the native confirmation. This
 *   module reads the first three from the child and leaves the fourth to the
 *   composition root, so one file owns the seam and the extension entry only
 *   supplies the editor surface.
 *
 * Why the readings are asked for at run time, not cached at activation
 *   The advertisement belongs to the connection that stated it, and the guard
 *   facts belong to one conversation at one moment. A cache filled once would
 *   keep offering a command after a reload withdrew it, and would keep blocking a
 *   conversation that has since gone idle. Each run therefore asks the child for
 *   the two values it is about to use, on the connection that is live at that
 *   moment, and the getters handed to the dispatcher answer from that answer
 *   only while its connection and pair still match the run's.
 *
 * Why a missing answer is `null`
 *   A select that times out, a child that has no store, an answer that is not the
 *   documented shape: none of those proves a declaration or a guard reading. The
 *   shared module treats `null` as "not stated" and refuses with a visible
 *   reason, which is the honest answer; an empty array or a zeroed guard would
 *   claim a fact nobody measured.
 *
 * Why the question is composed here but asked outside
 *   A recompile clears a cached prompt and can cost another model call, so a
 *   person must agree before it runs. This module never imports `vscode`: the
 *   wording lives here as {@link maintenanceRecompileQuestion}, and the
 *   composition root binds it to the editor's modal message. A build that wires
 *   no confirmation leaves the dispatcher's own refusal in place, which sends
 *   nothing.
 *
 * What this module deliberately does not do
 *   It writes no whitelist (the panel's action list and the child's command table
 *   are their owners'), starts no child, reads no transcript and re-sends no
 *   unknown outcome. Doctor's answer is the injected turn the conversation feed
 *   already draws; this file only carries the receipt.
 */

import type {
  BackgroundChangeStream,
  BackgroundProcessStopConfirmation,
  BackgroundProcessTimers,
  CommandCall,
  CommandReply,
  MaintenanceConversationState,
} from "@haruyuki/core";
import { createWorkflowExecutionsReader } from "@haruyuki/core";

import {
  createMaintenanceCommandDispatch,
  MAINTENANCE_COMMAND_ACTION_PATHS,
  type MaintenanceCommandConfirmation,
  type MaintenanceCommandDispatch,
  type MaintenanceNativeConfirm,
  type MaintenanceWorkflowsHostPorts,
} from "./maintenance-command-dispatch.js";
import { maintenanceWorkflowsCommandOfPath } from "./maintenance-command-workflows.js";
import { createWorkflowExecutionsSend } from "./workflow-runs-read.js";
import {
  describeEnding,
  maintenanceRecordsCommandOfPath,
  type MaintenanceRecordsHostPorts,
} from "./maintenance-records-command.js";
import { createDeviceProcessesStream } from "./maintenance-device-stream.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import {
  DEFAULT_TIMERS,
  countOf,
  liveConnectionOf,
  messageOf,
  recordOf,
  textOf,
  type AgentCommandConnection,
  type AgentCommandFrame,
  type AgentCommandLog,
  type AgentCommandTimers,
} from "./agent-command-wire.js";
import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";

/** The selector that states one agent's advertised remote command ids. */
const SUPPORTED_COMMANDS_SELECTOR = "view.supportedCommands";

/** The selector that answers one conversation row, including its guard facts. */
const CONVERSATION_ROW_SELECTOR = "view.conversationRow";

/** How long one reading may stay unanswered before it is treated as unstated. */
const DEFAULT_READ_TIMEOUT_MS = 3_000;

/** The sentence a person is asked to approve before a recompile runs. */
export interface MaintenanceRecompileQuestion {
  /** The one-line question. */
  readonly message: string;
  /** The detail that says what a recompile does and may cost. */
  readonly detail: string;
  /** The label of the button that agrees. */
  readonly accept: string;
  /** The label that cancels; any other answer is a cancel too. */
  readonly cancel: string;
}

/**
 * Compose the native question for one recompile.
 *
 * The target is named so the approval and the run are about the same
 * conversation. Cancelling is stated as the second button and is also what a
 * dismissed modal answers.
 *
 * @param request the target the host is about to recompile
 * @returns the wording the editor's modal shows
 */
export function maintenanceRecompileQuestion(
  request: MaintenanceCommandConfirmation,
): MaintenanceRecompileQuestion {
  return {
    message: `Recompile the conversation in ${request.agentId}?`,
    detail: [
      `Conversation: ${request.conversationId}`,
      "",
      "Recompiling clears this conversation's cached prompt and may cost another model call.",
    ].join("\n"),
    accept: "Recompile",
    cancel: "Cancel",
  };
}

/** The sentence a person is asked to approve before a managed process is stopped. */
export interface MaintenanceStopQuestion {
  /** The one-line question. */
  readonly message: string;
  /** The detail that says what the process is and what stopping it ends. */
  readonly detail: string;
  /** The label of the button that agrees. */
  readonly accept: string;
  /** The label that cancels; any other answer is a cancel too. */
  readonly cancel: string;
}

/**
 * Compose the native question for one background-process stop.
 *
 * The question names the engine's own process id and the detail says what the
 * process is, in the terms the row reported, so what a person approves is the
 * row the engine reported rather than a value a page remembered.
 *
 * @param request the row the host is about to stop
 * @returns the wording the editor's modal shows
 */
export function maintenanceStopQuestion(
  request: BackgroundProcessStopConfirmation,
): MaintenanceStopQuestion {
  return {
    message: `Stop background process ${request.processId}?`,
    detail: [
      `Agent ${request.agentId}, conversation ${request.conversationId}.`,
      `The process is ${describeEnding(request.ending)}. Stopping it ends that process.`,
    ].join(" "),
    accept: "Stop",
    cancel: "Cancel",
  };
}

/** What one maintenance run is about: the pair the panel verified. */
interface ReadingScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The one answer a run's readings are taken from. */
interface ReadingSnapshot {
  readonly home: string;
  readonly generation: number;
  readonly scope: ReadingScope;
  readonly commands: readonly string[] | null;
  readonly conversation: MaintenanceConversationState | null;
}

/** One select in flight, and the timer that ends its wait. */
interface PendingRead {
  readonly home: string;
  readonly generation: number;
  readonly settle: (value: unknown) => void;
  readonly timer: unknown;
}

/** The sync readers the dispatcher is handed. */
export interface MaintenanceCommandReadings {
  /**
   * The advertised command ids for one agent, or `null`.
   *
   * Answers only from the snapshot the current run just took for the same
   * connection and agent; anything else is "not stated", never a remembered
   * list.
   */
  commandsOf(agentId: string): readonly string[] | null;
  /** The busy and approval facts for one conversation, or `null`. */
  conversation(agentId: string, conversationId: string): MaintenanceConversationState | null;
}

/** Everything the wiring needs from the extension host. */
export interface MaintenanceCommandWiringDeps {
  /** The workspace runtime's live connection and validated command port. */
  readonly source: AgentCommandSource;
  /** Carry one session request to the child serving a home. */
  readonly sessionRequest: (home: string, payload: string) => boolean;
  /** Observe the child's control frames, with the connection they arrived on. */
  readonly onFrame: (
    listener: (frame: AgentCommandFrame, connection: AgentCommandConnection) => void,
  ) => () => void;
  /**
   * The editor's native recompile confirmation.
   *
   * Absent means this build cannot ask a person, and a recompile is refused with
   * a visible sentence instead of being sent without consent.
   */
  readonly confirm?: MaintenanceNativeConfirm;
  /**
   * An override for the device-state change stream.
   *
   * Normally absent: this wiring builds the stream from the child's control
   * frames ({@link createDeviceProcessesStream}), which is where the device
   * update is folded. A caller that already holds a stream — a test, or a shell
   * that folds frames itself — passes it here instead.
   */
  readonly changes?: BackgroundChangeStream | undefined;
  /**
   * The editor's native stop confirmation.
   *
   * Absent means this build cannot ask a person, and a stop is refused with a
   * visible sentence instead of being sent without consent.
   */
  readonly confirmStop?: ((request: BackgroundProcessStopConfirmation) => Promise<boolean>) | null;
  /**
   * Open the settings page at its read-only record list for one agent.
   *
   * Absent means this build cannot open that page, which the entry answers with
   * its own sentence rather than claiming the records were opened.
   */
  readonly openRecords?: ((agentId: string, conversationId: string) => boolean) | undefined;
  /** Timers the forced replay's settle window uses; defaults to the environment's. */
  readonly recordsTimers?: BackgroundProcessTimers | undefined;
  /** Called after the engine answered, so a surface holding the feed re-reads. */
  readonly refresh?: () => void;
  /** Diagnostic sink; codes and ids only, never the engine's text. */
  readonly log?: AgentCommandLog;
  /** Timer seam; defaults to the environment's own. */
  readonly timers?: AgentCommandTimers;
  /** Budget for one reading; defaults to {@link DEFAULT_READ_TIMEOUT_MS}. */
  readonly readTimeoutMs?: number;
}

/** The panel channel's half of the maintenance commands, plus its teardown. */
export interface MaintenanceCommandWiring extends PanelCommandDispatch {
  /** @param path a canonical tree path @returns whether this wiring carries it */
  handles(path: string): boolean;
  /** The sync readers, exposed for a test or a second surface that logs them. */
  readonly readings: MaintenanceCommandReadings;
  /** Release the frame subscription and fail every reading still waiting. */
  dispose(): void;
}

/** @param value any value @returns whether it is a list of non-empty strings */
function commandListOf(value: unknown): readonly string[] | null {
  if (value === null) return null;
  if (!Array.isArray(value)) return null;

  const commands: string[] = [];

  for (const entry of value) {
    if (typeof entry !== "string" || entry === "") return null;

    commands.push(entry);
  }

  return commands;
}

/**
 * Read one conversation-row value as the guard facts.
 *
 * The row states `streaming` as a boolean and `approvals` as a count; both are
 * required, because half a reading would let the guard pass on a fact nobody
 * measured. A conversation with no row yet answers `null`, which the shared
 * module refuses rather than treating as idle.
 *
 * @param value the answered value
 * @returns the guard facts, or `null`
 */
function conversationStateOf(value: unknown): MaintenanceConversationState | null {
  const row = recordOf(value);

  if (row === null) return null;

  const streaming = row["streaming"];
  const approvals = countOf(row["approvals"]);

  if (typeof streaming !== "boolean" || approvals === null) return null;

  return { streaming, pendingApprovals: approvals };
}

/** @param connection the frame's connection @returns whether it names a usable link */
function isUsableConnection(
  connection: AgentCommandConnection,
): connection is AgentCommandConnection & { readonly generation: number } {
  return (
    typeof connection.home === "string" &&
    connection.home !== "" &&
    Number.isSafeInteger(connection.generation) &&
    connection.generation >= 1
  );
}

/**
 * Build the readings, the dispatcher and the panel-facing run over them.
 *
 * @param deps the runtime source, the child's session port, the confirmation and
 *   the refresh sink
 * @returns the panel dispatcher for these three paths, with its teardown
 */
export function createMaintenanceCommandWiring(
  deps: MaintenanceCommandWiringDeps,
): MaintenanceCommandWiring {
  const timers = deps.timers ?? DEFAULT_TIMERS;
  const budget = deps.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;
  const report = (code: string, detail?: Record<string, unknown>): void => {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a command.
    }
  };

  const pending = new Map<string, PendingRead>();
  let sequence = 0;
  let snapshot: ReadingSnapshot | null = null;
  let disposed = false;

  /**
   * Ask the child once for one selector value.
   *
   * The request is correlated on a name this module mints, so an answer for
   * another ask -- or for the same ask on a previous connection -- is dropped
   * rather than read as this one's.
   *
   * @param connection the connection the read is made under
   * @param selector the selector to run
   * @param params its parameters
   * @returns the answered value, or `null` when nothing usable came back
   */
  function read(
    connection: AgentCommandConnection & { readonly generation: number },
    selector: string,
    params: Readonly<Record<string, unknown>>,
  ): Promise<unknown> {
    sequence += 1;

    const reqId = `maintenance-read-${String(sequence)}`;

    return new Promise<unknown>((resolve) => {
      const timer = timers.setTimeout(() => {
        if (!pending.delete(reqId)) return;

        report("MAINTENANCE_READ_TIMEOUT", { selector });

        resolve(null);
      }, budget);

      pending.set(reqId, {
        home: connection.home,
        generation: connection.generation,
        timer,
        settle: (value) => {
          resolve(value);
        },
      });

      let sent = false;

      try {
        sent = deps.sessionRequest(
          connection.home,
          JSON.stringify({
            v: 1,
            ch: "control",
            seq: 0,
            t: "session.select",
            reqId,
            body: { instanceId: "", selector, params },
          }),
        );
      } catch {
        sent = false;
      }

      if (sent) return;

      // The child is gone. The reading is unstated, not empty: the commands it
      // did not answer stay refused rather than silently unavailable.
      if (!pending.delete(reqId)) return;

      timers.clearTimeout(timer);
      report("MAINTENANCE_READ_NOT_SENT", { selector });
      resolve(null);
    });
  }

  const stopFrames = deps.onFrame((frame, connection) => {
    if (disposed) return;

    const message = messageOf(frame);

    if (message === null) return;
    if (message["t"] !== "session.result") return;

    const reqId = textOf(message["reqId"]);
    const waiting = reqId === null ? undefined : pending.get(reqId);

    if (reqId === null || waiting === undefined) return;

    // An answer from another link is not this request's answer, even when it
    // carries the same name: the child that was replaced never saw this ask.
    if (
      !isUsableConnection(connection) ||
      connection.home !== waiting.home ||
      connection.generation !== waiting.generation
    ) {
      return;
    }

    const body = recordOf(message["body"]);

    if (body === null || body["ok"] !== true) {
      pending.delete(reqId);
      timers.clearTimeout(waiting.timer);
      waiting.settle(null);

      return;
    }

    pending.delete(reqId);
    timers.clearTimeout(waiting.timer);
    waiting.settle(body["value"]);
  });

  /**
   * Take the two readings one run is about to use.
   *
   * @param scope the pair the panel's binding verified
   * @returns nothing; the getters answer from the snapshot this fills
   */
  async function refresh(scope: ReadingScope): Promise<void> {
    snapshot = null;

    const connection = liveConnectionOf(deps.source);

    if (connection === null) return;

    const [commands, row] = await Promise.all([
      read(connection, SUPPORTED_COMMANDS_SELECTOR, { agentId: scope.agentId }),
      read(connection, CONVERSATION_ROW_SELECTOR, {
        conversationId: scope.conversationId,
        agentId: scope.agentId,
      }),
    ]);

    const after = liveConnectionOf(deps.source);

    // The link moved while the readings were in flight: neither answer belongs
    // to the connection the run would be fenced against, so neither is used.
    if (
      after === null ||
      after.home !== connection.home ||
      after.generation !== connection.generation
    ) {
      report("MAINTENANCE_READS_STALE", { agentId: scope.agentId });

      return;
    }

    snapshot = {
      home: connection.home,
      generation: connection.generation,
      scope,
      commands: commandListOf(commands),
      conversation: conversationStateOf(row),
    };
  }

  /** @param agentId the asked agent @returns the snapshot when it answers that agent */
  function snapshotFor(agentId: string): ReadingSnapshot | null {
    if (snapshot === null || snapshot.scope.agentId !== agentId) return null;

    const live = liveConnectionOf(deps.source);

    if (live === null || live.home !== snapshot.home || live.generation !== snapshot.generation) {
      return null;
    }

    return snapshot;
  }

  const readings: MaintenanceCommandReadings = {
    commandsOf(agentId) {
      const held = snapshotFor(agentId);

      return held === null ? null : held.commands;
    },
    conversation(agentId, conversationId) {
      const held = snapshotFor(agentId);

      if (held === null || held.scope.conversationId !== conversationId) return null;

      return held.conversation;
    },
  };

  // The device-state source. The child folds device updates, so the frame pipe is
  // where the maintenance projection's change stream comes from; a caller that
  // supplies one (a test, another folder) keeps it instead.
  const deviceStream =
    deps.changes === undefined
      ? createDeviceProcessesStream({
          onFrame: deps.onFrame,
          current: () => liveConnectionOf(deps.source),
          ...(deps.log === undefined ? {} : { log: deps.log }),
        })
      : null;

  // The record seams. The pair, the home and the generation are stamped per run
  // by the dispatcher from the host's own binding and connection, so only the
  // ports live here; the send is read at call time for the reason every other
  // call is -- the home a run was fenced against is the one it writes to.
  const records: MaintenanceRecordsHostPorts = {
    send: async (call: CommandCall): Promise<CommandReply> => {
      const connection = deps.source.connection();

      return deps.source.invoke(connection.home, call);
    },
    currentGeneration: () => {
      const live = liveConnectionOf(deps.source);

      return live === null ? -1 : live.generation;
    },
    ...(deviceStream === null && deps.changes !== undefined ? { changes: deps.changes } : {}),
    ...(deviceStream === null ? {} : { changes: deviceStream.changes }),
    ...(deps.recordsTimers === undefined ? {} : { timers: deps.recordsTimers }),
    ...(deps.confirmStop === undefined || deps.confirmStop === null
      ? {}
      : { confirmStop: deps.confirmStop }),
    ...(deps.openRecords === undefined ? {} : { openRecords: deps.openRecords }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  };

  // The workflow receipt reads the engine's retained runs through the same
  // shared read the conversation footer mounts, over this host's command route.
  // Nothing here names the capability or builds a request: the read does, and
  // this seam only hands it the live home at the moment it is asked. The
  // generation is read after the answer rather than captured now, so a home move
  // during the read is caught by the receipt instead of drawn as current.
  const workflows: MaintenanceWorkflowsHostPorts = {
    read: createWorkflowExecutionsReader({
      send: createWorkflowExecutionsSend((call) => {
        const connection = deps.source.connection();

        return deps.source.invoke(connection.home, call);
      }),
    }),
    currentGeneration: () => {
      const live = liveConnectionOf(deps.source);

      return live === null ? -1 : live.generation;
    },
    ...(deps.log === undefined ? {} : { log: deps.log }),
  };

  const dispatch: MaintenanceCommandDispatch = createMaintenanceCommandDispatch({
    source: deps.source,
    commandsOf: (agentId) => readings.commandsOf(agentId),
    conversation: (agentId, conversationId) => readings.conversation(agentId, conversationId),
    ...(deps.confirm === undefined ? {} : { confirm: deps.confirm }),
    records,
    workflows,
    ...(deps.refresh === undefined ? {} : { refresh: deps.refresh }),
    ...(deps.log === undefined ? {} : { log: deps.log }),
  });

  return {
    readings,

    handles(path: string): boolean {
      return dispatch.handles(path);
    },

    async run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      if (disposed) {
        return {
          ok: false,
          code: "COMMAND_CHANNEL_UNAVAILABLE",
          detail: "the maintenance command channel is closed in this window.",
        };
      }

      // A path this wiring does not carry is refused before any reading: there is
      // nothing to ask the child, and a read would make an unrelated click look
      // like interest in this conversation's runtime.
      if (!dispatch.handles(path)) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this path is not carried by the maintenance command dispatcher.",
        };
      }

      // The record and workflow paths read a device frame, open a page this
      // shell already draws, or print the shared workflow reading. The two
      // readings below are the engine slash commands' gates, and asking for them
      // here would only delay a command that never consults them.
      if (
        maintenanceRecordsCommandOfPath(path) === null &&
        maintenanceWorkflowsCommandOfPath(path) === null
      ) {
        try {
          await refresh({ agentId: scope.agentId, conversationId: scope.conversationId });
        } catch {
          // A reading that threw leaves both getters unstated; the dispatcher's
          // own refusals are the visible answer, so the command still runs through
          // the gates rather than failing here.
          report("MAINTENANCE_READS_FAILED", { path });
        }
      }

      return dispatch.run(scope, path, args);
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;
      stopFrames();
      deviceStream?.dispose();

      for (const waiting of pending.values()) {
        timers.clearTimeout(waiting.timer);
        waiting.settle(null);
      }

      pending.clear();
      snapshot = null;
    },
  };
}

/** Every path this wiring carries, for a composition that logs them. */
export const MAINTENANCE_COMMAND_WIRING_PATHS = MAINTENANCE_COMMAND_ACTION_PATHS;
