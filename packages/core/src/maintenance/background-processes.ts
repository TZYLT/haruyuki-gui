/**
 * The engine's running background processes, read as rows a surface can name.
 *
 * ## Why this reader is separate from the session's device row
 *
 * The session contract projects the device payload onto eight facts under a
 * 512-byte ceiling (`session/device.ts`), and one of them is the *number* of
 * background processes. A page that has to show which processes are running,
 * what each one is, and what stopping it would end cannot draw from a count, and
 * the array itself is far too large for that row. This module is the separate,
 * larger, read-only projection. It changes nothing in the session projection and
 * no caller should feed one from the other.
 *
 * ## What a row states
 *
 * The engine reports four kinds of background process in one array: a shell
 * command it started, a background monitor, a workflow run, and a subagent task.
 * Each kind carries a different set of fields, so each row is projected onto an
 * {@link BackgroundProcessEnding}: the thing this process *is*, in the terms a
 * person needs in order to decide whether to stop it. The row's own identity is
 * the engine's `process_id` - the value the stop action sends back - and its
 * state is the engine's own status word plus, where the kind reports one, the
 * exit code or the workflow's progress counters.
 *
 * Nothing is invented. A status the engine did not state is a row this build
 * cannot read, not a row labelled `unknown`; an unreported progress block is
 * `null`, not zeroes; and a field this build cannot parse refuses the *row*,
 * which refuses the *list*. A half-read list is a list nobody asked for, and a
 * page that drew it would name processes it had not read.
 *
 * ## Scope comes from the frame, not from the merger's default
 *
 * `MergerChange.conversationId` is the merger's fallback: a frame that names no
 * conversation lands under the connection default. Matching on that would let a
 * status frame for another conversation answer a question about the selected
 * one. The `runtime` block inside the frame's own value is used instead, and a
 * frame that does not name both ids is refused rather than defaulted.
 *
 * ## Why the read waits for a replay
 *
 * A device status is a pushed state frame, not a reply, so there is no
 * request/response pairing to wait on. The one wire the engine offers for
 * "answer me now" is a scoped `conversation.sync` with `force_device_status`,
 * which replays that scope's status ahead of its own reply. This module
 * subscribes to the merged change stream, sends that one replay request through
 * an injected sender, and settles on the first frame that both matches the
 * scope and decodes. A frame that arrived before the request was sent belongs to
 * no request this read made and is dropped; a replay that does not arrive inside
 * {@link BACKGROUND_SETTLE_MS} is reported as unknown rather than as an empty
 * list.
 *
 * ## Why stopping is a second request and never an assumption
 *
 * `queue.stopMonitor` echoes the process it stopped, and that echo is the only
 * confirmation the engine gives. The reply's absence is not a success: a request
 * whose answer was lost may have been applied, so the outcome says `unknown` and
 * the caller re-reads the list. The engine's own sentence travels back on
 * `engineText` untouched; a refusal this layer or the command layer produced
 * before sending is distinguished by {@link BackgroundProcessStopOutcome}'s
 * `sent` flag, so a caller never retries a request that may already have landed.
 *
 * Everything here is pure over an injected change stream, sender and timers:
 * nothing reads a clock, a socket or a file, so a test is a value test.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { CommandCall, CommandErrorCode, CommandReply } from "../command/types.js";
import { COMMAND_LAYER_ERROR_CODES } from "../command/types.js";
import { PRE_READY_DETAIL } from "../engine/client/settings-status-read.js";
import type { RuntimeScope } from "../engine/client/types.js";
import { asRecord, readSeq, readString } from "../merge/envelope.js";
import type { MergerChange } from "../merge/types.js";

/* ------------------------------------------------------------------------- */
/* Bounds                                                                    */
/* ------------------------------------------------------------------------- */

/** Longest `process_id` this module forwards; ids are opaque and only bounded. */
export const BACKGROUND_MAX_ID_CHARS = 256;

/** Longest command, description or task text kept on one row. */
export const BACKGROUND_MAX_TEXT_CHARS = 400;

/** Longest monitor source kept on one row. */
export const BACKGROUND_MAX_SOURCE_CHARS = 64;

/** Longest engine status word kept on one row. */
export const BACKGROUND_MAX_STATUS_CHARS = 40;

/** Most rows one reading may carry; a longer answer is refused, not cut. */
export const BACKGROUND_MAX_ROWS = 200;

/**
 * How long a forced replay may take before the read reports it did not arrive.
 *
 * One second is the session settings read's own settle window; a replay is
 * emitted on the same socket the request was written to, so the two waits measure
 * the same thing.
 */
export const BACKGROUND_SETTLE_MS = 1_000;

/** The four kinds of process the engine reports in one array. */
export const BACKGROUND_PROCESS_KINDS = ["bash", "monitor", "workflow", "agent_task"] as const;

/** One kind of background process this build can read. */
export type BackgroundProcessKind = (typeof BACKGROUND_PROCESS_KINDS)[number];

/**
 * Why a payload produced no list.
 *
 * - `not-a-device-change` - the caller handed in another kind; a misuse.
 * - `invalid-query` - the query's own scope or generation was unusable.
 * - `no-payload` - the change's value, or its `device_status`, is not an object.
 * - `no-scope` - the frame named no `(agent, conversation)` pair.
 * - `scope-mismatch` - the frame is about another pair.
 * - `unreadable` - reading the payload itself failed.
 * - `missing-list` - the payload carried no `background_processes` field.
 * - `unreadable-list` - that field is not an array.
 * - `oversized-list` - the array carries more rows than one reading may hold.
 * - `unreadable-row` - one row is not a shape this build can read.
 * - `duplicate-process` - two rows name the same `process_id`.
 */
export const BACKGROUND_PROCESS_PROBLEMS = [
  "not-a-device-change",
  "invalid-query",
  "no-payload",
  "no-scope",
  "scope-mismatch",
  "unreadable",
  "missing-list",
  "unreadable-list",
  "oversized-list",
  "unreadable-row",
  "duplicate-process",
] as const;

/** One reason a payload produced no list. */
export type BackgroundProcessProblem = (typeof BACKGROUND_PROCESS_PROBLEMS)[number];

/* ------------------------------------------------------------------------- */
/* Rows                                                                      */
/* ------------------------------------------------------------------------- */

/** What one workflow row has reported about its agents so far. */
export interface BackgroundWorkflowProgress {
  /** Workers scheduled so far, not a fixed planned total. */
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  readonly totalTokens: number;
}

/**
 * What a stop would end, in the terms the engine reported.
 *
 * The union is deliberate: a page may draw the four kinds differently, and a
 * confirmation sentence that named a monitor's `command` would be describing a
 * field the engine does not report for it.
 */
export type BackgroundProcessEnding =
  | {
      /** A shell command the agent started. */
      readonly kind: "shell-command";
      readonly command: string;
      /** `null` while it is still running, or when the engine reported none. */
      readonly exitCode: number | null;
    }
  | {
      /** A background monitor watching something for the agent. */
      readonly kind: "monitor";
      readonly description: string;
      /** The engine's own source word: `command`, `websocket`, `script`, ... */
      readonly source: string;
      /** Whether the monitor outlives the turn that started it. */
      readonly persistent: boolean;
    }
  | {
      /** A workflow run, and however much of its progress it reported. */
      readonly kind: "workflow";
      readonly description: string;
      readonly progress: BackgroundWorkflowProgress | null;
    }
  | {
      /** A subagent task the agent is running in this conversation. */
      readonly kind: "agent-task";
      readonly taskType: string;
      readonly description: string;
      /** The subagent that owns the task, when the engine named one. */
      readonly subagentId: string | null;
      /** The task's own failure text, when it reported one. */
      readonly error: string | null;
    };

/** One background process, projected onto what a surface may draw. */
export interface BackgroundProcessRow {
  /** The engine's `process_id`; the value a stop sends back. */
  readonly processId: string;
  /** The engine's own status word for this process. */
  readonly status: string;
  /** When the process started, in epoch milliseconds, or `null` when unreported. */
  readonly startedAtMs: number | null;
  /** The process this row is, and therefore what stopping it would end. */
  readonly ending: BackgroundProcessEnding;
}

/** One reading: the rows, or the code that explains their absence. */
export type BackgroundProcessesReading =
  | {
      readonly outcome: "authoritative";
      /** The connection generation the caller stamped on the query. */
      readonly generation: number;
      /** The frame's `event_seq`, or `null` when the frame carried none. */
      readonly eventSeq: number | null;
      /** The exact scope the frame named, already known to match the query. */
      readonly scope: RuntimeScope;
      /** Engine order, as reported: a row is never re-sorted or merged here. */
      readonly rows: readonly BackgroundProcessRow[];
    }
  | {
      readonly outcome: "rejected";
      /** The query's generation when it was usable, otherwise `null`. */
      readonly generation: number | null;
      readonly problem: BackgroundProcessProblem;
      /** The scope the frame named, when it named a usable one. */
      readonly observedScope: RuntimeScope | null;
    };

/* ------------------------------------------------------------------------- */
/* Reading one payload                                                       */
/* ------------------------------------------------------------------------- */

/** A bounded non-empty string, or `null`. */
function boundedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/** A scope with both ids present, or `null`. Empty ids are absent, not defaults. */
function scopeOf(value: unknown): RuntimeScope | null {
  const record = asRecord(value);

  if (record === null) {
    return null;
  }

  const agentId = readString(record["agent_id"]);
  const conversationId = readString(record["conversation_id"]);

  if (agentId === null || conversationId === null) {
    return null;
  }

  return { agent_id: agentId, conversation_id: conversationId };
}

/** Exact scope equality; both fields are non-null after {@link scopeOf}. */
function sameScope(left: RuntimeScope, right: RuntimeScope): boolean {
  return left.agent_id === right.agent_id && left.conversation_id === right.conversation_id;
}

/** A non-negative integer, or `null`. */
function countOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** Epoch milliseconds, or `null` when the engine reported none. */
function startedAtOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * Read one workflow progress block.
 *
 * Absent is `null` - a workflow that reported no counters has not been read as
 * zero agents. Present but unreadable is `undefined`, which refuses the row.
 *
 * @param value the row's `progress` field
 * @returns the counters, `null` when absent, or `undefined` when unreadable
 */
function progressOf(value: unknown): BackgroundWorkflowProgress | null | undefined {
  if (value === undefined) {
    return null;
  }

  const record = asRecord(value);

  if (record === null) {
    return undefined;
  }

  const agentsTotal = countOf(record["agents_total"]);
  const agentsDone = countOf(record["agents_done"]);
  const agentsFailed = countOf(record["agents_failed"]);
  const agentsRunning = countOf(record["agents_running"]);
  const totalTokens = countOf(record["total_tokens"]);

  if (
    agentsTotal === null ||
    agentsDone === null ||
    agentsFailed === null ||
    agentsRunning === null ||
    totalTokens === null
  ) {
    return undefined;
  }

  return { agentsTotal, agentsDone, agentsFailed, agentsRunning, totalTokens };
}

/**
 * Read the ending one row reports for its own kind.
 *
 * @param kind the row's kind, already known to be one of the four
 * @param record the row
 * @returns the ending, or `null` when the row is not the shape this build reads
 */
function endingOf(
  kind: BackgroundProcessKind,
  record: Record<string, unknown>,
): BackgroundProcessEnding | null {
  if (kind === "bash") {
    const command = boundedText(record["command"], BACKGROUND_MAX_TEXT_CHARS);

    if (command === null) return null;

    const exitCode = record["exit_code"];

    return {
      kind: "shell-command",
      command,
      exitCode: typeof exitCode === "number" && Number.isSafeInteger(exitCode) ? exitCode : null,
    };
  }

  if (kind === "monitor") {
    const description = boundedText(record["description"], BACKGROUND_MAX_TEXT_CHARS);
    const source = boundedText(record["source"], BACKGROUND_MAX_SOURCE_CHARS);
    const persistent = record["persistent"];

    if (description === null || source === null || typeof persistent !== "boolean") return null;

    return { kind: "monitor", description, source, persistent };
  }

  if (kind === "workflow") {
    const description = boundedText(record["description"], BACKGROUND_MAX_TEXT_CHARS);

    if (description === null) return null;

    const progress = progressOf(record["progress"]);

    if (progress === undefined) return null;

    return { kind: "workflow", description, progress };
  }

  const taskType = boundedText(record["task_type"], BACKGROUND_MAX_TEXT_CHARS);
  const description = boundedText(record["description"], BACKGROUND_MAX_TEXT_CHARS);

  if (taskType === null || description === null) return null;

  const subagentId = record["subagent_id"];
  const error = boundedText(record["error"], BACKGROUND_MAX_TEXT_CHARS);

  return {
    kind: "agent-task",
    taskType,
    description,
    subagentId: typeof subagentId === "string" && subagentId !== "" ? subagentId : null,
    error,
  };
}

/**
 * Read one row of the engine's array.
 *
 * @param value one entry
 * @returns the row, or `null` when this build cannot read it
 */
function rowOf(value: unknown): BackgroundProcessRow | null {
  const record = asRecord(value);

  if (record === null) {
    return null;
  }

  const processId = boundedText(record["process_id"], BACKGROUND_MAX_ID_CHARS);
  const status = boundedText(record["status"], BACKGROUND_MAX_STATUS_CHARS);
  const kind = record["kind"];

  if (processId === null || status === null) {
    return null;
  }

  if (typeof kind !== "string" || !(BACKGROUND_PROCESS_KINDS as readonly string[]).includes(kind)) {
    return null;
  }

  const ending = endingOf(kind as BackgroundProcessKind, record);

  if (ending === null) {
    return null;
  }

  return { processId, status, startedAtMs: startedAtOf(record["started_at_ms"]), ending };
}

/** One rejection at the given generation and observed scope. */
function rejected(
  generation: number | null,
  problem: BackgroundProcessProblem,
  observedScope: RuntimeScope | null = null,
): BackgroundProcessesReading {
  return { outcome: "rejected", generation, problem, observedScope };
}

/** One query this module validates before it reads anything. */
export interface BackgroundProcessesQuery {
  /** The exact pair every answer must name. */
  readonly scope: RuntimeScope;
  /** The caller's connection generation, stamped onto every answer. */
  readonly generation: number;
}

/**
 * Read one device change as this build's list of background processes.
 *
 * @param change the change being read
 * @param query the pair and generation the caller asked about
 * @returns the reading, always an answer rather than a throw
 */
export function decodeBackgroundProcesses(
  change: MergerChange,
  query: BackgroundProcessesQuery,
): BackgroundProcessesReading {
  let generation: number | null = null;

  try {
    generation = readSeq(query.generation);

    if (change.kind !== "state.device") {
      return rejected(generation, "not-a-device-change");
    }

    const expected = scopeOf(query.scope);

    if (generation === null || expected === null) {
      return rejected(generation, "invalid-query");
    }

    const message = asRecord(change.value);

    if (message === null) {
      return rejected(generation, "no-payload");
    }

    // Scope first, before the payload is read: a frame about another
    // conversation (or about none) is not this caller's business at all.
    const observed = scopeOf(message["runtime"]);

    if (observed === null) {
      return rejected(generation, "no-scope");
    }

    if (!sameScope(observed, expected)) {
      return rejected(generation, "scope-mismatch", observed);
    }

    const payload = asRecord(message["device_status"]);

    if (payload === null) {
      return rejected(generation, "no-payload", observed);
    }

    const list = payload["background_processes"];

    if (list === undefined) {
      return rejected(generation, "missing-list", observed);
    }

    if (!Array.isArray(list)) {
      return rejected(generation, "unreadable-list", observed);
    }

    if (list.length > BACKGROUND_MAX_ROWS) {
      return rejected(generation, "oversized-list", observed);
    }

    const rows: BackgroundProcessRow[] = [];
    const seen = new Set<string>();

    for (const entry of list) {
      const row = rowOf(entry);

      if (row === null) {
        return rejected(generation, "unreadable-row", observed);
      }

      if (seen.has(row.processId)) {
        return rejected(generation, "duplicate-process", observed);
      }

      seen.add(row.processId);
      rows.push(row);
    }

    return {
      outcome: "authoritative",
      generation,
      eventSeq: readSeq(message["event_seq"]),
      scope: observed,
      rows,
    };
  } catch {
    // A hostile object can throw from a property access; a read path on a socket
    // callback must answer instead.
    return rejected(generation, "unreadable");
  }
}

/* ------------------------------------------------------------------------- */
/* Reading one scope                                                         */
/* ------------------------------------------------------------------------- */

/** The change stream one read subscribes to: one callback per merged change. */
export interface BackgroundChangeStream {
  subscribe(callback: (change: MergerChange) => void): () => void;
}

/** The timers a bounded wait needs; the host's own timers fit. */
export interface BackgroundProcessTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** What one read needs from the process that owns it. */
export interface BackgroundProcessReadPorts {
  /** The merged change stream, for the forced replay. */
  readonly changes: BackgroundChangeStream;
  /** Send the one scoped replay request. Called once. */
  readonly send: () => Promise<CommandReply>;
  /** Timers for the settle deadline. */
  readonly timers: BackgroundProcessTimers;
  /**
   * The host's current generation, when it can name one.
   *
   * Read before the request: a host that was replaced or rebound between the
   * caller's stamp and this call must not receive a request that belongs to the
   * previous connection. A throw is treated as moved, because an unreadable
   * generation is not evidence of the same one.
   */
  readonly currentGeneration?: () => number;
}

/**
 * What one read came to.
 *
 * - `read` - a scope-matched status frame arrived and decoded.
 * - `rejected` - a frame for this scope arrived but this build could not read it.
 * - `refused` - the replay request itself was refused; no frame was owed.
 * - `stale` - the connection moved before the request was sent.
 * - `unknown` - the request was accepted and no frame arrived in time.
 */
export type BackgroundProcessesReadOutcome =
  | {
      readonly kind: "read";
      readonly reading: Extract<BackgroundProcessesReading, { outcome: "authoritative" }>;
    }
  | {
      readonly kind: "rejected";
      readonly problem: BackgroundProcessProblem;
    }
  | {
      readonly kind: "refused";
      readonly code: CommandErrorCode;
      readonly detail: string | null;
      readonly engineText: string | null;
    }
  | { readonly kind: "stale" }
  | { readonly kind: "unknown" };

/**
 * Whether the host's generation is no longer the one a request was stamped for.
 *
 * @param currentGeneration the host's accessor, or `undefined` when it has none
 * @param generation the generation the request was stamped with
 * @returns whether the read must stop and trust no reading
 */
function generationMoved(
  currentGeneration: (() => number) | undefined,
  generation: number,
): boolean {
  if (currentGeneration === undefined) {
    return false;
  }

  try {
    return currentGeneration() !== generation;
  } catch {
    return true;
  }
}

/**
 * Read one scope's background processes by forcing a device status replay.
 *
 * The subscription opens before the request is written, so a replay cannot be
 * missed; eligibility opens at the same moment, so a frame that was already
 * travelling when this call began is not taken as this read's answer. The first
 * frame that decodes authoritatively settles the read; the deadline answers
 * `unknown` instead, because an empty list would be a fact the engine never
 * stated.
 *
 * @param ports the stream, the sender and the timers
 * @param query the pair and generation to read
 * @param settleMs how long to wait for the replay, defaulting to
 *   {@link BACKGROUND_SETTLE_MS}
 * @returns the read's outcome
 */
export async function readBackgroundProcesses(
  ports: BackgroundProcessReadPorts,
  query: BackgroundProcessesQuery,
  settleMs: number = BACKGROUND_SETTLE_MS,
): Promise<BackgroundProcessesReadOutcome> {
  if (generationMoved(ports.currentGeneration, query.generation)) {
    return { kind: "stale" };
  }

  let settle: ((outcome: BackgroundProcessesReadOutcome) => void) | null = null;
  let decided: BackgroundProcessesReadOutcome | null = null;
  let eligible = false;

  const decide = (outcome: BackgroundProcessesReadOutcome): void => {
    if (decided !== null) return;

    decided = outcome;

    const resolve = settle;

    settle = null;
    resolve?.(outcome);
  };

  const unsubscribe = ports.changes.subscribe((change) => {
    // A frame delivered before this read asked for a replay cannot answer it: it
    // may name the list for reasons that have nothing to do with this request.
    if (!eligible || decided !== null) return;

    const reading = decodeBackgroundProcesses(change, query);

    if (reading.outcome === "authoritative") {
      decide({ kind: "read", reading });

      return;
    }

    // A frame about another scope is not this read's answer; a frame about this
    // one that does not decode is, and it is reported rather than waited past.
    if (
      reading.observedScope !== null &&
      sameScope(reading.observedScope, query.scope) &&
      reading.problem !== "scope-mismatch"
    ) {
      decide({ kind: "rejected", problem: reading.problem });
    }
  });

  let handle: unknown = null;

  try {
    // The eligibility window opens at the moment the request is written, not when
    // its reply arrives: the engine emits a forced replay ahead of that reply, so
    // a window opened later would miss the frame this read is waiting for.
    eligible = true;

    const reply = await ports.send();

    // A replay can arrive before the sync reply does. When it already settled the
    // read, that frame is the answer and the reply has nothing left to say.
    if (decided !== null) return decided;

    if (!reply.ok) {
      const refusal: BackgroundProcessesReadOutcome = {
        kind: "refused",
        code: reply.code,
        detail: reply.detail ?? null,
        engineText: reply.engineText ?? null,
      };

      decide(refusal);

      return refusal;
    }

    return await new Promise<BackgroundProcessesReadOutcome>((resolve) => {
      if (decided !== null) {
        resolve(decided);

        return;
      }

      settle = (outcome) => {
        if (handle !== null) {
          ports.timers.clearTimeout(handle);
          handle = null;
        }

        resolve(outcome);
      };

      handle = ports.timers.setTimeout(() => {
        handle = null;
        decide({ kind: "unknown" });
      }, settleMs);
    });
  } finally {
    unsubscribe();
  }
}

/* ------------------------------------------------------------------------- */
/* Stopping one process                                                      */
/* ------------------------------------------------------------------------- */

/** The capability whose reply is the only confirmation a stop happened. */
export const BACKGROUND_PROCESS_STOP_CAPABILITY = "queue.stopMonitor" as const;

/**
 * The capability that makes the engine replay one scope's device status.
 *
 * A device status is a pushed frame, so the read has to ask for a replay; this is
 * the one wire the engine offers for "answer me now", and the switch below is the
 * only field this path needs.
 */
export const BACKGROUND_PROCESS_SYNC_CAPABILITY = "conversation.sync" as const;

/**
 * Build the one request a read sends.
 *
 * The scope is the call's `runtime`, never a body field: a body that could name
 * another agent or conversation would not be bound to the one that asked.
 *
 * @param scope the pair to replay
 * @returns the command call a host sends
 */
export function backgroundProcessSyncRequest(scope: RuntimeScope): CommandCall {
  return {
    capability: BACKGROUND_PROCESS_SYNC_CAPABILITY,
    body: { force_device_status: true },
    runtime: scope,
  };
}

/** What a host's native confirmation is asked to approve. */
export interface BackgroundProcessStopConfirmation {
  /** The agent whose conversation owns the process. */
  readonly agentId: string;
  /** The conversation that owns it. */
  readonly conversationId: string;
  /** The engine's `process_id`, as the list reported it. */
  readonly processId: string;
  /** The process the id names, and therefore what stopping it would end. */
  readonly ending: BackgroundProcessEnding;
}

/**
 * What one stop came to.
 *
 * `sent` is load-bearing: a `refused` outcome with `sent: false` proves nothing
 * left this process, while `unknown` means the request may have been applied and
 * only a fresh list can say what happened. Neither is ever reported as stopped.
 */
export type BackgroundProcessStopOutcome =
  | { readonly kind: "stopped"; readonly processId: string }
  | {
      readonly kind: "not-stopped";
      readonly processId: string;
      /** The engine's own sentence, when its reply carried one. */
      readonly engineText: string | null;
      readonly sent: true;
    }
  | { readonly kind: "unconfirmed" }
  | {
      readonly kind: "refused";
      readonly code: CommandErrorCode;
      readonly detail: string | null;
      readonly engineText: string | null;
      readonly sent: boolean;
    }
  | { readonly kind: "unknown"; readonly processId: string; readonly sent: true }
  | { readonly kind: "stale" };

/** What one stop needs from the process that owns it. */
export interface BackgroundProcessStopPorts {
  /** The live command dispatcher. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The host's native confirmation; resolves `false` when the reader cancels. */
  readonly confirm: (request: BackgroundProcessStopConfirmation) => Promise<boolean>;
  /** The host's current generation, read before the request is sent. */
  readonly currentGeneration?: () => number;
}

/**
 * Whether a refusal proves nothing was written.
 *
 * The command layer's own five codes are decided before a channel is reached, so
 * they prove it; the engine client's codes do not, with the single exception of
 * the bare pre-ready `NOT_CONNECTED`, whose exact wording is the one proof that
 * the frame was refused before it was written.
 *
 * @param code the reply's code
 * @param detail the reply's own detail, when it carried one
 * @returns whether nothing left this process
 */
function leftNothing(code: CommandErrorCode, detail: string | null): boolean {
  if ((COMMAND_LAYER_ERROR_CODES as readonly string[]).includes(code)) {
    return true;
  }

  return code === "NOT_CONNECTED" && detail === PRE_READY_DETAIL;
}

/** The stop request's body, typed against the capability row. */
type StopMonitorBody = CapabilityInput<"queue.stopMonitor">;

/**
 * Stop one background process, after the host's own confirmation.
 *
 * The confirmation is asked first and the request is built only from facts the
 * engine reported: the caller passes the row a fresh read produced, so the
 * sentence a person approves names the process and the conversation it belongs
 * to rather than whatever a page remembered.
 *
 * @param ports the dispatcher, the confirmation and the connection fence
 * @param request the row to stop and the generation the read was stamped with
 * @returns the stop's outcome
 */
export async function stopBackgroundProcess(
  ports: BackgroundProcessStopPorts,
  request: {
    readonly scope: RuntimeScope;
    readonly generation: number;
    readonly row: BackgroundProcessRow;
  },
): Promise<BackgroundProcessStopOutcome> {
  if (generationMoved(ports.currentGeneration, request.generation)) {
    return { kind: "stale" };
  }

  const agentId = request.scope.agent_id;

  // A stop is scoped to one agent's conversation. A scope that names no agent
  // cannot be confirmed for one, and the engine would refuse the request anyway.
  if (agentId === null) {
    return {
      kind: "refused",
      code: "COMMAND_SCOPE_REQUIRED",
      detail: "the stop carries no agent to scope it to",
      engineText: null,
      sent: false,
    };
  }

  let accepted: boolean;

  try {
    accepted = await ports.confirm({
      agentId,
      conversationId: request.scope.conversation_id,
      processId: request.row.processId,
      ending: request.row.ending,
    });
  } catch {
    return { kind: "unconfirmed" };
  }

  if (!accepted) {
    return { kind: "unconfirmed" };
  }

  const body: StopMonitorBody = { process_id: request.row.processId };

  let reply: CommandReply;

  try {
    reply = await ports.invoke({
      capability: BACKGROUND_PROCESS_STOP_CAPABILITY,
      body: { ...body },
      runtime: request.scope,
    });
  } catch {
    return { kind: "unknown", processId: request.row.processId, sent: true };
  }

  if (!reply.ok) {
    // The engine answered and said no: its sentence travels beside the code.
    if (reply.code === "REJECTED") {
      return {
        kind: "refused",
        code: reply.code,
        detail: reply.detail ?? null,
        engineText: reply.engineText ?? null,
        sent: true,
      };
    }

    const nothingSent = leftNothing(reply.code, reply.detail ?? null);

    return nothingSent
      ? {
          kind: "refused",
          code: reply.code,
          detail: reply.detail ?? null,
          engineText: reply.engineText ?? null,
          sent: false,
        }
      : { kind: "unknown", processId: request.row.processId, sent: true };
  }

  // A silent capability wrote the request and nothing more: it cannot prove an
  // effect, so it is not reported as one.
  if (reply.completion !== "answered") {
    return { kind: "unknown", processId: request.row.processId, sent: true };
  }

  let data: Record<string, unknown> | null = null;

  try {
    data = asRecord(reply.data);
  } catch {
    data = null;
  }

  const stopped: unknown = data === null ? undefined : data["stopped"];

  if (typeof stopped !== "boolean") {
    return { kind: "unknown", processId: request.row.processId, sent: true };
  }

  if (!stopped) {
    return {
      kind: "not-stopped",
      processId: request.row.processId,
      engineText: data === null ? null : readString(data["error"]),
      sent: true,
    };
  }

  const stoppedId = data === null ? null : readString(data["process_id"]);

  if (stoppedId !== null && stoppedId !== request.row.processId) {
    // The engine confirmed a different process: that is not this stop's receipt.
    return { kind: "unknown", processId: request.row.processId, sent: true };
  }

  return { kind: "stopped", processId: request.row.processId };
}
