/**
 * The renderer route over the conversation's retained workflow runs.
 *
 * ## Why the route is separate from the read
 *
 * The shared action in `packages/core` owns what a read is: the capability, the
 * request shape, the strict decoding of the answer and the sentence a refusal is
 * reported with. What it cannot own is the identity of the caller. A renderer can
 * send any object on any channel, so a request that named its own agent and
 * conversation could read another pane's runs. This module is the attribution:
 * the request presents the claim the pane's own bind issued, the claim is
 * re-resolved through the same ledger and pane registry every other route uses,
 * and the runtime scope handed to the read is built from that verified pair --
 * never from the page.
 *
 * ## Why the reading is stamped with the pair
 *
 * A read can outlive the claim that asked for it: the pane re-binds, the
 * renderer reloads, the reader switches conversation. The answer is still a true
 * answer about the pair it was asked for, so it is returned as such, stamped with
 * the pair the route verified. The renderer compares the stamp with the pair it
 * is drawing and drops a reading that is not its own; the section draws nothing
 * rather than another conversation's rows.
 *
 * ## What a failure is
 *
 * A read that failed is not an empty list, and this route never turns one into
 * the other. The engine's refusal sentence travels in `detail` and `engineText`;
 * a transport, timeout or unreadable answer is classified into the crossing's own
 * codes so the renderer can say what happened instead of showing "no runs".
 *
 * ## Why the face is injectable
 *
 * The route receives its IPC surface, claim registry, sender ledger and read port
 * as ports. The composition root passes the process's own `ipcMain`, the pane
 * registry and the core reader; a test drives all four without Electron, without
 * a socket and without an engine. The capability name never appears here: the
 * core action names it, and this module only calls the action.
 */

import {
  WORKFLOW_RUNS_CHANNEL,
  type WorkflowRunView,
  type WorkflowRunsFailureCode,
  type WorkflowRunsReply,
  type WorkflowRunsReadingView,
} from "../../shared/channels/workflow.js";

/**
 * The channel the route answers on.
 *
 * Re-exported from the shared declaration rather than spelled again here: the
 * preload allowlist and this registrar must name one string, and the channel
 * catalogue is the one place that string is written.
 */
export const WORKFLOW_RUNS_IPC_CHANNEL = WORKFLOW_RUNS_CHANNEL;

/** The slice of `ipcMain` this route needs. */
export interface WorkflowRunsIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The one claim lookup this route needs. */
export interface WorkflowRunsClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** The sender identity and document generation this route needs. */
export interface WorkflowRunsSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The pair one read is scoped by: the claim's verified agent and conversation. */
export interface WorkflowRunsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The run members this route forwards.
 *
 * Declared structurally rather than imported from the core package: the core
 * reading carries more (phases, log tail, execution paths) and the section draws
 * none of it, so this interface is the projection's contract. A core reading with
 * these members -- and any others -- satisfies it.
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

/**
 * The read this route calls.
 *
 * The core reader satisfies it; the only thing this module knows about the read
 * is that it takes a confirmed pair and answers a reading or a stated failure.
 */
export interface WorkflowRunsReadPort {
  read(scope: WorkflowRunsScope): Promise<WorkflowExecutionsOutcomeLike>;
}

/** Everything the route is handed by the process that owns it. */
export interface WorkflowRunsIpcDeps {
  readonly ipc: WorkflowRunsIpcMain;
  readonly bindings: WorkflowRunsClaimRegistry;
  readonly ledger: WorkflowRunsSenderLedger;
  /** The shared read action, composed over this process's command client. */
  readonly read: WorkflowRunsReadPort;
  /** Diagnostic sink; codes and counters only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the channel name; defaults to the shared declaration. */
  readonly channel?: string;
}

/** Longest claim token this route accepts. */
const MAX_CLAIM_CHARS = 512;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The claim a request presents, or `null` when it presents none it can use.
 *
 * @param raw the untrusted request body
 * @returns the token, or `null`
 */
function claimOf(raw: unknown): string | null {
  if (!isRecord(raw)) return null;

  const claim = raw["claim"];

  return typeof claim === "string" && claim !== "" && claim.length <= MAX_CLAIM_CHARS
    ? claim
    : null;
}

/** One refusal, in the shape the renderer's port branches on. */
function refusal(
  code: WorkflowRunsFailureCode,
  detail: string,
  engineText: string | null = null,
): WorkflowRunsReply {
  return { ok: false, code, detail, engineText };
}

/**
 * Classify one core failure into a code the crossing understands.
 *
 * The engine client's seven codes each name a different fact; the crossing keeps
 * that difference for the renderer. A code this build does not know is reported
 * as `unavailable`: the read did not produce a reading, and saying so is the
 * honest answer even when the classification is coarse.
 *
 * @param code the failure's branch key
 * @returns the crossing's code
 */
function failureCodeOf(code: string): WorkflowRunsFailureCode {
  switch (code) {
    case "invalid-request":
      return "invalid-request";
    case "unreadable-answer":
      return "unreadable-answer";
    case "refused":
    case "REJECTED":
      return "refused";
    case "TIMEOUT":
      return "timeout";
    case "UNKNOWN_COMMAND":
      return "unsupported";
    case "MALFORMED_RESPONSE":
      return "malformed-reply";
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "AUTH_FAILED":
      return "unavailable";
    default:
      return "unavailable";
  }
}

/**
 * One run, projected onto the members the section draws.
 *
 * @param run the decoded run
 * @returns the view, or `null` when a member is not one this crossing can carry
 */
function runViewOf(run: unknown): WorkflowRunView | null {
  if (!isRecord(run)) return null;

  const taskId = run["taskId"];
  const name = run["name"];
  const description = run["description"];
  const status = run["status"];
  const startedAtMs = run["startedAtMs"];
  const finishedAtMs = run["finishedAtMs"] ?? null;
  const durationMs = run["durationMs"];
  const agentsTotal = run["agentsTotal"];
  const agentsDone = run["agentsDone"];
  const agentsFailed = run["agentsFailed"];
  const agentsRunning = run["agentsRunning"];
  const totalTokens = run["totalTokens"];
  const error = run["error"] ?? null;

  const counters = [agentsTotal, agentsDone, agentsFailed, agentsRunning, totalTokens];
  const amounts = [startedAtMs, durationMs];

  if (typeof taskId !== "string" || taskId === "") return null;
  if (typeof name !== "string" || typeof description !== "string") return null;
  if (typeof status !== "string" || status === "") return null;
  if (amounts.some((amount) => typeof amount !== "number" || !Number.isFinite(amount))) {
    return null;
  }
  if (counters.some((count) => typeof count !== "number" || !Number.isFinite(count))) {
    return null;
  }
  if (
    finishedAtMs !== null &&
    (typeof finishedAtMs !== "number" || !Number.isFinite(finishedAtMs))
  ) {
    return null;
  }
  if (error !== null && typeof error !== "string") return null;

  return {
    taskId,
    name,
    description,
    status,
    startedAtMs: startedAtMs as number,
    finishedAtMs: finishedAtMs as number | null,
    durationMs: durationMs as number,
    agentsTotal: agentsTotal as number,
    agentsDone: agentsDone as number,
    agentsFailed: agentsFailed as number,
    agentsRunning: agentsRunning as number,
    totalTokens: totalTokens as number,
    error: error as string | null,
  };
}

/**
 * Project one reading onto the crossing's view, stamped with its pair.
 *
 * Every run is projected as a whole; one that cannot be carried refuses the
 * reading rather than being dropped, because a list with a hole would read as
 * complete while being wrong for exactly the run that was lost.
 *
 * @param pair the verified pair the read was scoped by
 * @param reading the core reading
 * @returns the view, or `null` when a run cannot be carried
 */
function readingViewOf(
  pair: WorkflowRunsScope,
  reading: WorkflowExecutionsReadingLike,
): WorkflowRunsReadingView | null {
  if (typeof reading.retentionMs !== "number" || !Number.isFinite(reading.retentionMs)) {
    return null;
  }

  if (!Array.isArray(reading.runs)) return null;

  const runs: WorkflowRunView[] = [];

  for (const run of reading.runs) {
    const view = runViewOf(run);

    if (view === null) return null;

    runs.push(view);
  }

  return {
    agentId: pair.agentId,
    conversationId: pair.conversationId,
    retentionMs: reading.retentionMs,
    empty: runs.length === 0,
    runs,
  };
}

/** The sentence a route that could not complete the read reports. */
const READ_FAILED_TEXT = "The workflow runs could not be read.";

/**
 * Register the route, at most once per `ipcMain`.
 *
 * @param deps the route's dependencies
 * @returns an idempotent unregister
 */
export function registerWorkflowRunsIpc(deps: WorkflowRunsIpcDeps): () => void {
  const channel = deps.channel ?? WORKFLOW_RUNS_IPC_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, raw): Promise<unknown> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("workflow.runs.sender-refused");

      return refusal("not-claimed", "the request did not come from a window this process tracks");
    }

    const claim = claimOf(raw);

    if (claim === null) {
      log("workflow.runs.invalid-request");

      return refusal("invalid-request", "the request presents no pane claim");
    }

    const generation = deps.ledger.generationOf(sender);
    const pair = deps.bindings.resolve(senderKey, generation, claim);

    if (pair === null) {
      log("workflow.runs.claim-refused");

      return refusal("not-claimed", "the pane claim is not current in this window");
    }

    let outcome: WorkflowExecutionsOutcomeLike;

    try {
      outcome = await deps.read.read({
        agentId: pair.agentId,
        conversationId: pair.conversationId,
      });
    } catch {
      // The shared read promises a value rather than a throw; a port that breaks
      // that promise still answers the page instead of leaving it waiting.
      log("workflow.runs.read-threw");

      return refusal("unavailable", READ_FAILED_TEXT);
    }

    if (!outcome.ok) {
      const code = failureCodeOf(outcome.failure.code);

      log("workflow.runs.read-failed", { code: outcome.failure.code });

      return refusal(code, outcome.failure.message, outcome.failure.engineText);
    }

    const reading = readingViewOf(pair, outcome.value);

    if (reading === null) {
      log("workflow.runs.unreadable-reading");

      return refusal("unreadable-answer", READ_FAILED_TEXT);
    }

    log("workflow.runs.read", {
      agentId: pair.agentId,
      runs: reading.runs.length,
      empty: reading.empty,
    });

    return { ok: true, reading } satisfies WorkflowRunsReply;
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
