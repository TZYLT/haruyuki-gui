/**
 * The workflow execution list: the retained runs of one conversation.
 *
 * ## What the wire says
 *
 * `workflow.executionsList` reads the engine's in-memory workflow registry for
 * exactly one `(agent, conversation)` pair. It is the only workflow command:
 * there is no start, stop, delete or get-by-id form, and no durable history. The
 * reply carries `success`, the run list, `retention_ms` and, on a refusal, the
 * engine's own sentence.
 *
 * Four facts shape this module:
 *
 * 1. **Both ids are required, and the pair is the whole scope.** A run is filed
 *    under the agent and conversation that spawned it; a read that named only
 *    one would guess at the other. The caller supplies the pair it has already
 *    established, and this module refuses a read that names neither.
 * 2. **An empty list is a window, not an answer about history.** The registry
 *    drops a finished run `retention_ms` after it finished, and every reply
 *    carries that window so an aged-out run is told apart from one that never
 *    ran here. The reading therefore keeps `retentionMs` beside the runs, and
 *    the empty state ships the sentence that explains it.
 * 3. **A failure is never an empty list.** The engine answers `success: false`
 *    with `runs: []` and its error, so the flag decides the arm: a refusal keeps
 *    the engine's sentence, and it is never decoded into a reading that says
 *    nothing ran. A member that cannot be read is this module's own
 *    `unreadable-answer`, because an unreadable answer is not a fact.
 * 3b. **The flag is optional on the decoded body, and absent is not suspicious.**
 *    The production frame reader settles the verdict itself and strips
 *    `success` (and the correlation id and the type) from the payload it hands a
 *    decoder, because a frame the engine marks unsuccessful becomes a classified
 *    error before any decoder runs. So the body this module actually receives on
 *    a real answer is `{runs, retention_ms}` and an absent flag is the ordinary
 *    shape of that answer - requiring it declared every real reply unreadable.
 *    A flag that *is* present is still authoritative: `success: false` is a
 *    refusal, and a present non-boolean is an unreadable answer. This is a
 *    statement about this module only; other decoders in this directory decide
 *    the absent flag for themselves.
 * 3c. **A stated error and a reading are mutually exclusive.** The engine's own
 *    non-empty `error` sentence is a refusal on its own, even when `runs` and
 *    `retention_ms` are present and well formed: drawing the list beside the
 *    engine's stated failure would report a failure as a reading. So an answer
 *    with no flag and a non-empty `error` is refuse-decoded, never read.
 * 4. **Unknown members are ignored.** The engine may add a field before this
 *    build knows it; a decoder that refused one would turn a forward-compatible
 *    addition into a broken panel. A *known* member that cannot be read refuses
 *    the answer instead.
 *
 * ## What the reading carries
 *
 * Every field the wire reports, decoded to the shape a page draws: the run's
 * identity, status, times, agent counters, token total, its phases with the
 * agents each phase launched, and the tail of its progress log. Nothing is
 * summarised and nothing is invented: a member the engine omitted inside a
 * malformed element refuses the whole answer rather than being filled in.
 *
 * ## What this module deliberately does not do
 *
 * It names no wire id: the capability name is the only spelling used, and the
 * send path resolves the frame. It holds no state, so two reads are two
 * questions and an earlier answer cannot be reused. It starts nothing and stops
 * nothing: the only request shape it can build is the one read.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import type { EngineClientError, EngineClientErrorCode } from "./errors.js";
import { defaultTimeoutMs } from "./timeouts.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* The capability and its bounds                                             */
/* ------------------------------------------------------------------------- */

/** The one capability this module reads. */
const WORKFLOW_EXECUTIONS_LIST = "workflow.executionsList" satisfies CapabilityName;

/**
 * Longest agent id or conversation id this module forwards.
 *
 * Ids are opaque to this build; the bound exists so a truncated or hostile value
 * cannot ride along on a request, not because the engine publishes a length.
 */
export const WORKFLOW_EXECUTIONS_MAX_ID_CHARS = 512;

/**
 * Longest run name, description, execution directory, output path or error this
 * module accepts from a reply.
 *
 * A single progress line is bounded too: the engine's log tail is a handful of
 * short lines, and a reply that carried a megabyte in one line is not a reading a
 * page can draw.
 */
const MAX_TEXT_CHARS = 4096;

/** Longest one progress-log line this module accepts. */
const MAX_LOG_LINE_CHARS = 2048;

/** The most phases one run may report, and the most agents one phase may hold. */
const MAX_PHASES = 64;
const MAX_PHASE_AGENTS = 512;

/** The most runs one reply may carry before the answer is refused whole. */
export const WORKFLOW_EXECUTIONS_MAX_RUNS = 200;

/** The most log lines one run may carry; the engine sends a tail, not a file. */
const MAX_LOG_LINES = 200;

/** The run statuses the wire reports; terminal states are the last two. */
export const WORKFLOW_RUN_STATUSES = ["running", "completed", "failed"] as const;
export type WorkflowRunStatus = (typeof WORKFLOW_RUN_STATUSES)[number];

/** The per-agent statuses the wire reports. */
export const WORKFLOW_AGENT_STATUSES = ["queued", "running", "done", "error"] as const;
export type WorkflowAgentStatus = (typeof WORKFLOW_AGENT_STATUSES)[number];

/* ------------------------------------------------------------------------- */
/* The reading                                                               */
/* ------------------------------------------------------------------------- */

/** One spawned agent of a run, as the registry tracks it. */
export interface WorkflowRunAgentReading {
  /** Zero-based launch order; the engine sends the list sorted by it. */
  readonly callIndex: number;
  readonly label: string;
  /** The phase the agent reported, or `null` when it reported none. */
  readonly phase: string | null;
  readonly status: WorkflowAgentStatus;
  /** The one-line detail the agent reported, or `null` when it said nothing. */
  readonly detail: string | null;
  /** The agent's own duration in ms, or `null` when it has not reported one. */
  readonly durationMs: number | null;
  /** Cumulative tokens for this agent, or `null` when it reported none. */
  readonly totalTokens: number | null;
}

/** One pipeline phase with the agents that reported it. */
export interface WorkflowRunPhaseReading {
  readonly title: string;
  readonly agents: readonly WorkflowRunAgentReading[];
}

/**
 * One retained run.
 *
 * `taskId` is the id the Workflow tool returned, and the same id addresses the
 * run's background-process entry, so two surfaces name one run by one id.
 */
export interface WorkflowRunReading {
  readonly taskId: string;
  readonly name: string;
  readonly description: string;
  /** `completed` and `failed` are terminal; only they carry a finish time. */
  readonly status: WorkflowRunStatus;
  readonly startedAtMs: number;
  /** Epoch ms, or `null` while the run is still going. */
  readonly finishedAtMs: number | null;
  /** Elapsed so far (running) or total (finished). */
  readonly durationMs: number;
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  /** Run total: decision tokens plus the sum of the agents' own usage. */
  readonly totalTokens: number;
  /** Where the script, journal and output file live. */
  readonly executionDir: string;
  /** The run's progress log; readable through the file capabilities. */
  readonly outputFile: string;
  /** The engine's own failure sentence, or `null` when it reported none. */
  readonly error: string | null;
  readonly phases: readonly WorkflowRunPhaseReading[];
  /** The tail of the run's progress lines, oldest first. */
  readonly logs: readonly string[];
}

/**
 * One reading of the retained runs.
 *
 * `empty` is a successful answer with no run in the window, not a failure: the
 * registry has nothing to list for this pair right now. `retentionMs` is the
 * window a finished run stays listed, which is the fact that lets a reader tell
 * "never ran here" from "ran, finished, aged out".
 */
export interface WorkflowExecutionsReading {
  /** Oldest first, matching the registry's own order. */
  readonly runs: readonly WorkflowRunReading[];
  /** How long a finished run stays listed, in ms, as the engine reported it. */
  readonly retentionMs: number;
  /** `true` when the successful answer listed no run. */
  readonly empty: boolean;
}

/** One failure code: this module's own, or an engine client code unchanged. */
const WORKFLOW_EXECUTIONS_FAILURE_CODES = [
  /** The read named no usable agent and conversation pair. */
  "invalid-request",
  /** The answer arrived but this build could not read it. */
  "unreadable-answer",
  /** The engine answered `success: false`; its sentence is kept. */
  "refused",
] as const;

/** A failure code a caller branches on. */
export type WorkflowExecutionsFailureCode =
  (typeof WORKFLOW_EXECUTIONS_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed read.
 *
 * `code` is the branch key. `message` is a sentence for a reader: the engine's
 * own when it wrote one, this module's account otherwise. `engineText` keeps the
 * engine's words beside it, untouched and never parsed.
 */
export interface WorkflowExecutionsFailure {
  readonly code: WorkflowExecutionsFailureCode;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every read answers with this union; a failure is never a throw. */
export type WorkflowExecutionsSettled =
  | { readonly ok: true; readonly value: WorkflowExecutionsReading }
  | { readonly ok: false; readonly failure: WorkflowExecutionsFailure };

/** Why a reply could not be decoded. */
export type WorkflowExecutionsDecodeProblem = "payload" | "success" | "runs" | "retention" | "run";

/** A decode either produced a reading or names the member it could not read. */
export type WorkflowExecutionsDecoded =
  | { readonly ok: true; readonly value: WorkflowExecutionsReading }
  | { readonly ok: false; readonly problem: WorkflowExecutionsDecodeProblem }
  | { readonly ok: false; readonly refused: WorkflowExecutionsFailure };

/* ------------------------------------------------------------------------- */
/* The pair a read is scoped by                                             */
/* ------------------------------------------------------------------------- */

/** The confirmed agent and conversation a read names. */
export interface WorkflowExecutionsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The pair a request will carry, or `null` when the caller named no usable one.
 *
 * @param scope the caller's pair, unvalidated
 * @returns the pair, or `null`
 */
function readScope(scope: unknown): WorkflowExecutionsScope | null {
  const record = readRecord(scope);

  if (record === null) return null;

  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/* ------------------------------------------------------------------------- */
/* The request                                                               */
/* ------------------------------------------------------------------------- */

/**
 * The one request this module builds.
 *
 * The body is the capability's own empty input: the pair travels in the runtime
 * scope, which is the carrier the table declares for a conversation-scoped row.
 * The budget is the family's ceiling rather than the channel default.
 *
 * @param scope the confirmed pair
 * @returns the request to send
 */
function executionsRequest(scope: WorkflowExecutionsScope): CommandRequest {
  return {
    capability: WORKFLOW_EXECUTIONS_LIST,
    body: {} satisfies CapabilityInput<"workflow.executionsList">,
    runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
    timeoutMs: defaultTimeoutMs(WORKFLOW_EXECUTIONS_LIST),
  };
}

/* ------------------------------------------------------------------------- */
/* Ports and the action                                                      */
/* ------------------------------------------------------------------------- */

/**
 * What this module needs from its owner.
 *
 * Structural on purpose: the frozen `Channel`'s `send` satisfies it, and so does
 * a test double that records what it was asked. The pair travels in the request,
 * so there is no agent to bind at construction time.
 */
export interface WorkflowExecutionsPorts {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** The one action a workflow surface mounts. */
export interface WorkflowExecutionsReader {
  /** Read the retained runs of one confirmed pair. Never rejects. */
  readonly read: (scope: WorkflowExecutionsScope) => Promise<WorkflowExecutionsSettled>;
}

/* ------------------------------------------------------------------------- */
/* Reading a reply                                                           */
/* ------------------------------------------------------------------------- */

/**
 * A plain record, or `null`.
 *
 * A reply is untrusted data: an array, a primitive or an object whose members are
 * not there is one unreadable answer, never a crash in the caller.
 *
 * @param value the value to narrow
 * @returns the record, or `null`
 */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A non-blank string of at most `max` characters, or `null`.
 *
 * Whitespace-only values are refused: an empty label with a different spelling
 * is still no label.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * A bounded id, or `null`.
 *
 * @param value the value to read
 * @returns the id, or `null`
 */
function readId(value: unknown): string | null {
  return readText(value, WORKFLOW_EXECUTIONS_MAX_ID_CHARS);
}

/**
 * A string member that may be empty, or `null` when it is not a bounded string.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function readString(value: unknown, max: number): string | null {
  return typeof value === "string" && value.length <= max ? value : null;
}

/**
 * A reported number, or `null`.
 *
 * Finiteness and sign are the whole rule: `0` is a measurement and is kept,
 * while a string, a negative number or `NaN` cannot be shown as one.
 *
 * @param value the value to read
 * @returns the number, or `null`
 */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * A reported counter, or `null`; counters are non-negative integers.
 *
 * @param value the value to read
 * @returns the count, or `null`
 */
function readCount(value: unknown): number | null {
  const amount = readAmount(value);

  return amount !== null && Number.isSafeInteger(amount) ? amount : null;
}

/**
 * One member of a closed vocabulary, or `null`.
 *
 * @param value the value to read
 * @param vocabulary every accepted token
 * @returns the token, or `null`
 */
function readMember<T extends string>(value: unknown, vocabulary: readonly T[]): T | null {
  return typeof value === "string" && (vocabulary as readonly string[]).includes(value)
    ? (value as T)
    : null;
}

/**
 * One optional member: absent or `null` reads as `null`, anything else is read.
 *
 * This is how a member the engine may omit is kept distinct from a member that is
 * present and unreadable: a present value that fails its reader refuses the
 * answer, while an absent one is reported as the absence it is.
 *
 * @param value the raw member
 * @param reader the member's own reader
 * @returns the value, or `null` when it was absent or unreadable
 */
function readOptional<T>(value: unknown, reader: (raw: unknown) => T | null): T | null {
  return value === undefined || value === null ? null : reader(value);
}

/**
 * One spawned agent of a run.
 *
 * @param value the raw element
 * @returns the agent, or `null` when a member it reports cannot be read
 */
function readAgent(value: unknown): WorkflowRunAgentReading | null {
  const agent = readRecord(value);

  if (agent === null) return null;

  const callIndex = readCount(agent["call_index"]);
  const label = readText(agent["label"], MAX_TEXT_CHARS);
  const phase = readOptional(agent["phase"], (raw) => readString(raw, MAX_TEXT_CHARS));
  const status = readMember(agent["status"], WORKFLOW_AGENT_STATUSES);
  const detail = readOptional(agent["detail"], (raw) => readString(raw, MAX_TEXT_CHARS));
  const durationMs = readOptional(agent["duration_ms"], readAmount);
  const totalTokens = readOptional(agent["total_tokens"], readAmount);

  if (callIndex === null || label === null || status === null) return null;
  if (agent["phase"] !== undefined && agent["phase"] !== null && phase === null) return null;
  if (agent["detail"] !== undefined && agent["detail"] !== null && detail === null) return null;
  if (agent["duration_ms"] !== undefined && agent["duration_ms"] !== null && durationMs === null) {
    return null;
  }
  if (
    agent["total_tokens"] !== undefined &&
    agent["total_tokens"] !== null &&
    totalTokens === null
  ) {
    return null;
  }

  return { callIndex, label, phase, status, detail, durationMs, totalTokens };
}

/**
 * One phase of a run, with the agents that reported it.
 *
 * @param value the raw element
 * @returns the phase, or `null` when a member it reports cannot be read
 */
function readPhase(value: unknown): WorkflowRunPhaseReading | null {
  const phase = readRecord(value);

  if (phase === null) return null;

  const title = readText(phase["title"], MAX_TEXT_CHARS);
  const rawAgents = phase["agents"];

  if (title === null || !Array.isArray(rawAgents) || rawAgents.length > MAX_PHASE_AGENTS) {
    return null;
  }

  const agents: WorkflowRunAgentReading[] = [];

  for (const raw of rawAgents) {
    const agent = readAgent(raw);

    if (agent === null) return null;

    agents.push(agent);
  }

  return { title, agents };
}

/**
 * One retained run.
 *
 * Every member is checked as a whole: a run missing a counter would let a page
 * draw a total it cannot check, so the element refuses the answer instead of
 * being filled in.
 *
 * @param value the raw element
 * @returns the run, or `null` when a member cannot be read
 */
function readRun(value: unknown): WorkflowRunReading | null {
  const run = readRecord(value);

  if (run === null) return null;

  const taskId = readId(run["task_id"]);
  const name = readText(run["name"], MAX_TEXT_CHARS);
  const description = readString(run["description"], MAX_TEXT_CHARS);
  const status = readMember(run["status"], WORKFLOW_RUN_STATUSES);
  const startedAtMs = readAmount(run["started_at_ms"]);
  const durationMs = readAmount(run["duration_ms"]);
  const agentsTotal = readCount(run["agents_total"]);
  const agentsDone = readCount(run["agents_done"]);
  const agentsFailed = readCount(run["agents_failed"]);
  const agentsRunning = readCount(run["agents_running"]);
  const totalTokens = readAmount(run["total_tokens"]);
  const executionDir = readString(run["execution_dir"], MAX_TEXT_CHARS);
  const outputFile = readString(run["output_file"], MAX_TEXT_CHARS);
  const error = readOptional(run["error"], (raw) => readString(raw, MAX_TEXT_CHARS));
  const rawPhases = run["phases"];
  const rawLogs = run["logs"];

  // The finish time is the one nullable number: a running run reports `null`,
  // and a number is read only when it is a real one.
  const finishedAtMs = readOptional(run["finished_at_ms"], readAmount);

  if (
    taskId === null ||
    name === null ||
    description === null ||
    status === null ||
    startedAtMs === null ||
    durationMs === null ||
    agentsTotal === null ||
    agentsDone === null ||
    agentsFailed === null ||
    agentsRunning === null ||
    totalTokens === null ||
    executionDir === null ||
    outputFile === null ||
    !Array.isArray(rawPhases) ||
    rawPhases.length > MAX_PHASES ||
    !Array.isArray(rawLogs) ||
    rawLogs.length > MAX_LOG_LINES
  ) {
    return null;
  }

  if (run["error"] !== undefined && run["error"] !== null && error === null) return null;
  if (
    run["finished_at_ms"] !== undefined &&
    run["finished_at_ms"] !== null &&
    finishedAtMs === null
  ) {
    return null;
  }

  const phases: WorkflowRunPhaseReading[] = [];

  for (const raw of rawPhases) {
    const phase = readPhase(raw);

    if (phase === null) return null;

    phases.push(phase);
  }

  const logs: string[] = [];

  for (const raw of rawLogs) {
    const line = readString(raw, MAX_LOG_LINE_CHARS);

    if (line === null) return null;

    logs.push(line);
  }

  return {
    taskId,
    name,
    description,
    status,
    startedAtMs,
    finishedAtMs,
    durationMs,
    agentsTotal,
    agentsDone,
    agentsFailed,
    agentsRunning,
    totalTokens,
    executionDir,
    outputFile,
    error,
    phases,
    logs,
  };
}

/** The sentence a `success: false` reply without its own words is reported with. */
const REFUSAL_FALLBACK_TEXT = "the engine refused the workflow run list";

/** The sentence a reading with no run is explained with. */
const EMPTY_READING_TEXT = "the engine lists no runs for this conversation";

/**
 * The retention window as a sentence.
 *
 * Stated without a unit assumption: the engine's window arrives in
 * milliseconds and a caller reads it back as minutes or seconds, whichever the
 * value is. It is a description of the window, not a deadline for anything here.
 *
 * @param retentionMs the window the engine reported
 * @returns the sentence
 */
export function workflowRetentionSentence(retentionMs: number): string {
  const amount = Math.max(0, retentionMs);

  if (amount > 0 && amount % 60_000 === 0) {
    const minutes = amount / 60_000;

    return `finished runs are kept for ${String(minutes)} ${minutes === 1 ? "minute" : "minutes"} after they finish`;
  }

  const seconds = Math.round(amount / 1000);

  return `finished runs are kept for ${String(seconds)} ${seconds === 1 ? "second" : "seconds"} after they finish`;
}

/**
 * The sentence an empty reading is explained with.
 *
 * It states both halves a reader needs: the engine listed nothing now, and a
 * finished run leaves the list after the reported window. It never says a run
 * finished, because the empty window cannot tell that apart from never running.
 *
 * @param retentionMs the window the engine reported on that answer
 * @returns the sentence
 */
export function describeWorkflowExecutionsEmpty(retentionMs: number): string {
  return `${EMPTY_READING_TEXT}; ${workflowRetentionSentence(retentionMs)}`;
}

/**
 * Decode one response body.
 *
 * `data` is the payload the transport answered with. On the real path that is
 * the frame **minus** its envelope members, because the channel's frame reader
 * consumes the correlation id, the type and the verdict: `{ runs, retention_ms }`.
 * A caller that passes the whole frame still decodes, because a present `success`
 * is read and an absent one means "the reader already accepted this answer" - see
 * fact 3b in the module header.
 *
 * @param data the reply payload as sent
 * @returns the reading, the engine's refusal, or the member that could not be read
 */
export function decodeWorkflowExecutionsReply(data: unknown): WorkflowExecutionsDecoded {
  try {
    const payload = readRecord(data);

    if (payload === null) {
      return { ok: false, problem: "payload" };
    }

    const success = payload["success"];

    // The flag is optional because the frame reader strips it from a successful
    // reply. It is never ignored: an explicit `false` is the engine refusing, and
    // a present value that is not a boolean is not a verdict this build can read.
    if (success !== undefined && typeof success !== "boolean") {
      return { ok: false, problem: "success" };
    }

    const rawError = payload["error"];
    const engineText = typeof rawError === "string" && rawError.trim() !== "" ? rawError : null;

    // A refusal and a reading are mutually exclusive, and the engine's own error
    // sentence is a refusal whatever the flag says. Two shapes reach this point
    // with no `success` member -- the ordinary one the frame reader produces,
    // and an answer that carries the engine's failure sentence -- and they are
    // told apart by the sentence: an answer with a non-empty `error` is refused
    // even when `runs` and `retention_ms` are present and well formed, because
    // drawing a list beside the engine's stated failure would report the failure
    // as a reading. The flag is only read for the shape the reader did not settle
    // (a synthetic port forwarding a whole frame).
    if (success === false || (success === undefined && engineText !== null)) {
      const message = engineText ?? REFUSAL_FALLBACK_TEXT;

      return {
        ok: false,
        refused: { code: "refused", message, engineText },
      };
    }

    // `retention_ms` rides on every reply and is required by a successful one:
    // an empty list without it is not a reading this build can explain, so the
    // answer is refused instead of being drawn as "nothing ran".
    const retentionMs = readAmount(payload["retention_ms"]);

    if (retentionMs === null) {
      return { ok: false, problem: "retention" };
    }

    const rawRuns = payload["runs"];

    if (!Array.isArray(rawRuns) || rawRuns.length > WORKFLOW_EXECUTIONS_MAX_RUNS) {
      return { ok: false, problem: "runs" };
    }

    const runs: WorkflowRunReading[] = [];

    for (const raw of rawRuns) {
      const run = readRun(raw);

      if (run === null) {
        // One unreadable element refuses the answer: a list with a hole would
        // read as complete while being wrong for exactly the run that was lost.
        return { ok: false, problem: "run" };
      }

      runs.push(run);
    }

    return {
      ok: true,
      value: { runs, retentionMs, empty: runs.length === 0 },
    };
  } catch {
    // A member behind a throwing accessor is unreadable data, not a crash here.
    return { ok: false, problem: "payload" };
  }
}

/* ------------------------------------------------------------------------- */
/* Failure sentences                                                         */
/* ------------------------------------------------------------------------- */

/** A sentence for a read this module will not forward. */
const INVALID_REQUEST_TEXT = "The read needs an agent id and a conversation id.";

/** A sentence for an answer this build could not read. */
const UNREADABLE_ANSWER_TEXT = "The engine's workflow run list could not be read.";

/** A sentence for a sender that threw or answered something that is not an answer. */
const TRANSPORT_FAILED_TEXT = "The workflow run list could not be requested.";

/**
 * A classified failure for an engine client error: the engine's own words when
 * it wrote any, the client's detail otherwise.
 *
 * @param error the host's classified failure
 * @returns the failure this module reports
 */
function engineFailure(error: EngineClientError): WorkflowExecutionsFailure {
  return {
    code: error.code,
    message: error.engineText ?? error.detail,
    engineText: error.engineText ?? null,
  };
}

/**
 * Whether a value is a well-formed transport answer.
 *
 * The port is a boundary: an owner that answers `undefined`, or an object with no
 * readable `ok`, is a transport failure rather than an answer to decode.
 *
 * @param value the value to narrow
 * @returns `true` for an answer this module can act on
 */
function isCommandResult(value: unknown): value is CommandResult {
  const record = readRecord(value);

  if (record === null || typeof record["ok"] !== "boolean") {
    return false;
  }

  if (record["ok"]) {
    return true;
  }

  const error = readRecord(record["error"]);

  return error !== null && typeof error["code"] === "string" && typeof error["detail"] === "string";
}

/**
 * Build the one read action over a host's sender.
 *
 * The action keeps no state: the port is the only thing it captures, so a second
 * read is a second request and an earlier answer cannot be reused.
 *
 * @param ports the host's sender
 * @returns the one action a workflow surface mounts
 */
export function createWorkflowExecutionsReader(
  ports: WorkflowExecutionsPorts,
): WorkflowExecutionsReader {
  return {
    read: async (scope) => {
      const target = readScope(scope);

      if (target === null) {
        return {
          ok: false,
          failure: { code: "invalid-request", message: INVALID_REQUEST_TEXT, engineText: null },
        };
      }

      let answer: CommandResult;

      try {
        answer = await ports.send(executionsRequest(target));
      } catch {
        return {
          ok: false,
          failure: { code: "SEND_FAILED", message: TRANSPORT_FAILED_TEXT, engineText: null },
        };
      }

      if (!isCommandResult(answer)) {
        return {
          ok: false,
          failure: {
            code: "MALFORMED_RESPONSE",
            message: TRANSPORT_FAILED_TEXT,
            engineText: null,
          },
        };
      }

      if (!answer.ok) {
        return { ok: false, failure: engineFailure(answer.error) };
      }

      const decoded = decodeWorkflowExecutionsReply(answer.data);

      if (!decoded.ok) {
        return "refused" in decoded
          ? { ok: false, failure: decoded.refused }
          : {
              ok: false,
              failure: {
                code: "unreadable-answer",
                message: UNREADABLE_ANSWER_TEXT,
                engineText: null,
              },
            };
      }

      return { ok: true, value: decoded.value };
    },
  };
}
