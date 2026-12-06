/**
 * `/maintenance workflows`: the panel's read-only receipt of one conversation's
 * retained workflow runs.
 *
 * Why this module is its own file
 *   The path is neither an engine slash command nor one of the two record paths.
 *   It asks the shared workflow read -- the one the conversation footer already
 *   mounts -- for the runs the engine keeps for the conversation the panel
 *   confirmed, and it prints them. Keeping it beside the dispatcher instead would
 *   bury a second read inside a file whose doc is about engine slash verbs.
 *
 * Why it adds no read of its own
 *   `@haruyuki/core` owns what a workflow read is: the capability, the request
 *   shape, the strict decoding and the sentences a refusal, an empty window and
 *   the retention window are reported with. This module is handed that read over
 *   the host's command route and prints what it answered. It names no capability,
 *   builds no request and decides no scope.
 *
 * Why an empty list is stated with its window
 *   The engine drops a finished run a fixed time after it finished and reports
 *   that window on every answer. "No runs" is therefore a window, not a history:
 *   a run the reader watched leave the list is explained by the window, and a
 *   conversation that never ran anything here shares the same sentence because
 *   the reading cannot tell the two apart. The sentence comes from the shared
 *   read, so the footer and this receipt cannot describe the window differently.
 *
 * Why a failure is never printed as an empty list
 *   A refused read says nothing about the runs, and the engine's own sentence is
 *   what the reader needs. Printing a blank would read as "nothing ran here" and
 *   turn a refusal into a false fact.
 *
 * Why the connection is checked after the read
 *   A home move or a child restart replaces the engine while a read is in flight.
 *   The runs that arrived describe the engine before the move, so a changed
 *   generation is reported as a re-read rather than drawn as the current list.
 *
 * What this module deliberately does not do
 *   It starts nothing, stops nothing and deletes nothing: the engine's workflow
 *   family has no such command, and this build offers no word that suggests one.
 *   It holds no list between runs, writes no file and reads no transcript.
 */

import {
  describeWorkflowExecutionsEmpty,
  workflowRetentionSentence,
  type CommandErrorCode,
  type CommandReply,
} from "@haruyuki/core";

import type { WorkflowRunReadingLike } from "./workflow-runs-read.js";

/** The canonical tree path this module carries. */
export const MAINTENANCE_WORKFLOWS_PATH = "maintenance workflows";

/** The path-to-verb lookup this module answers, built once because a run asks once. */
const WORKFLOWS_BY_PATH: ReadonlyMap<string, "workflows"> = new Map([
  [MAINTENANCE_WORKFLOWS_PATH, "workflows"],
]);

/**
 * @param path a canonical tree path
 * @returns the verb this module carries, or `null` for any other path
 */
export function maintenanceWorkflowsCommandOfPath(path: string): "workflows" | null {
  return WORKFLOWS_BY_PATH.get(path) ?? null;
}

/**
 * The usage line an argument is refused with.
 *
 * Spelled out because the refusal is drawn where the reader typed the line, and
 * a bare "invalid" would not say that this view takes no words at all.
 */
const USAGE = "usage: /maintenance workflows";

/** The sentence a pane whose pairing moved is told instead of the runs. */
const CONNECTION_MOVED_TEXT =
  "the connection moved while the workflow runs were being read, so those runs belong to the engine before it. Run /maintenance workflows again.";

/** The sentence a read that never produced an answer is reported with. */
const READ_NOT_SENT_TEXT = "the workflow run list could not be requested.";

/** One agent a phase reported, as the receipt summarises it. */
export interface WorkflowPhaseAgentLike {
  /** The agent's own label, as the engine reported it. */
  readonly label: string;
  /** The agent's status word, drawn from the engine's own vocabulary. */
  readonly status: string;
}

/** One pipeline phase and the agents that reported it. */
export interface WorkflowPhaseLike {
  readonly title: string;
  readonly agents: readonly WorkflowPhaseAgentLike[];
}

/**
 * One run, as this receipt reads it.
 *
 * The host's reading carries the engine's whole run, phases included; the
 * members named here are the ones a receipt line prints. Declaring the extra
 * member structurally is what keeps a reading with more members usable without a
 * second definition.
 */
export interface WorkflowCommandRunReading extends WorkflowRunReadingLike {
  /** The phases the engine grouped agents under, in the order it reported them. */
  readonly phases: readonly WorkflowPhaseLike[];
}

/** One successful answer: the runs and the window a finished one stays listed. */
export interface WorkflowRunsReadingLike {
  readonly runs: readonly WorkflowCommandRunReading[];
  /** How long a finished run stays listed, in ms, as the engine reported it. */
  readonly retentionMs: number;
}

/** One failure the read settled to. */
export interface WorkflowRunsFailureLike {
  readonly code: string;
  readonly message: string;
  readonly engineText: string | null;
}

/** What the shared read answers. */
export type WorkflowRunsOutcomeLike =
  | { readonly ok: true; readonly value: WorkflowRunsReadingLike }
  | { readonly ok: false; readonly failure: WorkflowRunsFailureLike };

/** The pair a read is scoped by: the pair the panel channel verified. */
export interface WorkflowRunsScopeLike {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The read this module calls; the shared reader over the host route satisfies it. */
export interface WorkflowRunsReadPort {
  read(scope: WorkflowRunsScopeLike): Promise<WorkflowRunsOutcomeLike>;
}

/** What one receipt run needs from the extension host. */
export interface MaintenanceWorkflowsPorts {
  /** The agent the panel channel verified. */
  readonly agentId: string;
  /** The conversation the same channel verified. */
  readonly conversationId: string;
  /** The connection generation this run is stamped with. */
  readonly generation: number;
  /** The shared workflow read, composed over the host's command route. */
  readonly read: WorkflowRunsReadPort;
  /** The host's current generation, read after a read wants to be drawn. */
  readonly currentGeneration?: (() => number) | undefined;
  /** Diagnostic sink; codes and ids only, never a run's text. */
  readonly log?: ((code: string, detail?: Record<string, unknown>) => void) | undefined;
}

/** One refusal in the panel's vocabulary. */
type WorkflowsRefusal = Extract<CommandReply, { readonly ok: false }>;

/**
 * The panel reply code for every way the shared read can decline.
 *
 * The mapping keeps the distinction a reader can act on: an engine that does not
 * implement the command, a channel that is gone, a request that may have landed,
 * and an answer this build cannot read are four different answers. A code this
 * build does not know stays `REJECTED`, because saying "refused" is honest even
 * when the classification is coarse.
 */
const FAILURE_REPLY_CODES: Readonly<Record<string, CommandErrorCode>> = Object.freeze({
  "invalid-request": "COMMAND_BAD_PAYLOAD",
  "unreadable-answer": "MALFORMED_RESPONSE",
  refused: "REJECTED",
  REJECTED: "REJECTED",
  TIMEOUT: "TIMEOUT",
  UNKNOWN_COMMAND: "COMMAND_CAPABILITY_UNAVAILABLE",
  MALFORMED_RESPONSE: "MALFORMED_RESPONSE",
  NOT_CONNECTED: "COMMAND_CHANNEL_UNAVAILABLE",
  SEND_FAILED: "SEND_FAILED",
  AUTH_FAILED: "COMMAND_CHANNEL_UNAVAILABLE",
});

/** @param output the receipt a completed run prints @returns one answered reply */
function answered(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/** @param code the closed reply code @param detail the English diagnostic @returns one refusal */
function refused(code: CommandErrorCode, detail: string): WorkflowsRefusal {
  return { ok: false, code, detail };
}

/**
 * One failure the shared read stated, as a panel refusal.
 *
 * The engine's own sentence travels as the detail and, unchanged, as
 * `engineText`; nothing here parses it.
 *
 * @param failure the read's failure arm
 * @returns the refusal the page draws
 */
function failureReply(failure: WorkflowRunsFailureLike): WorkflowsRefusal {
  const code = FAILURE_REPLY_CODES[failure.code] ?? "REJECTED";

  return {
    ok: false,
    code,
    detail: failure.message,
    ...(failure.engineText === null ? {} : { engineText: failure.engineText }),
  };
}

/**
 * One run as one receipt line.
 *
 * The fields are the engine's own: its status word drawn verbatim, the name it
 * gave the run, the two times it reported and the token total it counted. A run
 * that has not finished yet is stated as still running rather than given a finish
 * time it never reported.
 *
 * @param run one run of the reading
 * @returns one English ASCII line
 */
function runLine(run: WorkflowCommandRunReading): string {
  const started = isoOf(run.startedAtMs);
  const ending =
    run.finishedAtMs === null ? "still running" : `finished ${isoOf(run.finishedAtMs)}`;

  return `- [${run.status}] ${run.name}: started ${started}, ${ending}, ${String(run.totalTokens)} tokens`;
}

/**
 * The phases of one run, as one indented summary line.
 *
 * A phase line names the phase and how many of its agents finished, which is the
 * one fact the engine's own tree prints per phase. A run whose phases the engine
 * grouped none of says so instead of showing an empty summary.
 *
 * @param run one run of the reading
 * @returns one English ASCII line
 */
function phaseLine(run: WorkflowCommandRunReading): string {
  if (run.phases.length === 0) return "  phases: none reported";

  const phases = run.phases.map((phase) => {
    const done = phase.agents.filter((agent) => agent.status === "done").length;

    return `${phase.title} (${String(done)}/${String(phase.agents.length)})`;
  });

  return `  phases: ${phases.join(", ")}`;
}

/**
 * One timestamp as the engine's own ISO-8601 spelling.
 *
 * @param ms the epoch milliseconds the reading reported
 * @returns the ISO string, or a sentence for a value that is not a time
 */
function isoOf(ms: number): string {
  if (!Number.isFinite(ms)) return "an unreported time";

  return new Date(ms).toISOString();
}

/**
 * The receipt one successful reading prints.
 *
 * @param reading the runs and their window
 * @param scopeLabel the pair the runs belong to
 * @returns the receipt lines
 */
function receipt(reading: WorkflowRunsReadingLike, scopeLabel: string): string {
  const count = reading.runs.length;
  const lines = [
    `${String(count)} ${count === 1 ? "workflow run" : "workflow runs"} for ${scopeLabel}`,
  ];

  for (const run of reading.runs) {
    lines.push(runLine(run));
    lines.push(phaseLine(run));

    if (run.error !== null) lines.push(`  error: ${run.error}`);
  }

  // The window is stated on a listed receipt too: where a reader can see a run
  // today and miss it tomorrow, the sentence that explains the disappearance
  // belongs beside the list, not only beside the empty answer.
  lines.push(workflowRetentionSentence(reading.retentionMs));

  return lines.join("\n");
}

/**
 * Run `/maintenance workflows` for one checked binding.
 *
 * @param ports the shared read and the verified pair, stamped by the dispatcher
 * @param args what the reader typed after the path
 * @returns the receipt, or one refusal
 */
export async function runMaintenanceWorkflowsCommand(
  ports: MaintenanceWorkflowsPorts,
  args: string,
): Promise<CommandReply> {
  const report = (code: string, detail?: Record<string, unknown>): void => {
    try {
      ports.log?.(code, detail);
    } catch {
      // A diagnostic sink must never fail a command.
    }
  };

  if (args.trim() !== "") return refused("COMMAND_BAD_PAYLOAD", USAGE);

  let outcome: WorkflowRunsOutcomeLike;

  try {
    outcome = await ports.read.read({
      agentId: ports.agentId,
      conversationId: ports.conversationId,
    });
  } catch {
    // The shared read promises a value rather than a throw; a port that breaks
    // that promise still answers, so the page is not left waiting.
    report("MAINTENANCE_WORKFLOWS_READ_THREW");

    return refused("SEND_FAILED", READ_NOT_SENT_TEXT);
  }

  if (ports.currentGeneration !== undefined) {
    let live: number;

    try {
      live = ports.currentGeneration();
    } catch {
      live = -1;
    }

    if (live !== ports.generation) {
      report("MAINTENANCE_WORKFLOWS_CONNECTION_MOVED");

      return refused("TIMEOUT", CONNECTION_MOVED_TEXT);
    }
  }

  if (!outcome.ok) {
    report("MAINTENANCE_WORKFLOWS_READ_FAILED", { code: outcome.failure.code });

    return failureReply(outcome.failure);
  }

  const scopeLabel = `${ports.agentId}/${ports.conversationId}`;

  if (outcome.value.runs.length === 0) {
    report("MAINTENANCE_WORKFLOWS_EMPTY");

    return answered(describeWorkflowExecutionsEmpty(outcome.value.retentionMs));
  }

  report("MAINTENANCE_WORKFLOWS_READ", { runs: outcome.value.runs.length });

  return answered(receipt(outcome.value, scopeLabel));
}
