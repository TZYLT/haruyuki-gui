/**
 * Capability IO for the `workflow` family.
 *
 * A workflow run is spawned by the engine's Workflow tool and tracked in an
 * in-memory registry for the conversation that owns it. The one row here reads
 * that registry; there is no start, stop or delete form, and no durable run
 * history, so the whole family is one read.
 *
 * The rows carry no runtime field in their input: the sender attaches the
 * `runtime` object from the scope carrier, the same convention the other
 * runtime-scoped families use. The reply echoes `runtime` in the engine frame,
 * but the body a caller reads is the run list and the retention window.
 *
 * Retention is the registry's, not this row's: a finished run stays readable for
 * `retention_ms` after `finished_at_ms` and then disappears. The window rides on
 * every reply so a client can tell "never ran here" from "ran, finished, aged
 * out" instead of rendering the second case as an empty list.
 */

/** One spawned agent of a run, as the registry tracks it. */
export interface WorkflowAgent {
  /** Zero-based launch order; the list is sorted by it. */
  readonly call_index: number;
  readonly label: string;
  readonly phase: string | null;
  readonly status: "queued" | "running" | "done" | "error";
  readonly detail?: string;
  readonly duration_ms?: number;
  /** Cumulative for this agent, not for the run. */
  readonly total_tokens?: number;
}

/** One pipeline phase with the agents that reported it. */
export interface WorkflowPhase {
  readonly title: string;
  readonly agents: readonly WorkflowAgent[];
}

/**
 * One retained run.
 *
 * `task_id` is the id the Workflow tool returned, and the same id addresses the
 * run's background-process entry, so a client can open either surface from one
 * identifier.
 */
export interface WorkflowExecution {
  readonly task_id: string;
  readonly name: string;
  readonly description: string;
  /** `completed` and `failed` are terminal; only they carry `finished_at_ms`. */
  readonly status: "running" | "completed" | "failed";
  readonly started_at_ms: number;
  /** Epoch ms, or `null` while the run is still going. */
  readonly finished_at_ms: number | null;
  /** Elapsed so far (running) or total (finished). */
  readonly duration_ms: number;
  readonly agents_total: number;
  readonly agents_done: number;
  readonly agents_failed: number;
  readonly agents_running: number;
  /** Run total: decision tokens plus the sum of the agents' own usage. */
  readonly total_tokens: number;
  /** Where the script, journal and output file live. */
  readonly execution_dir: string;
  /** The run's progress log; readable through the file capabilities. */
  readonly output_file: string;
  readonly error: string | null;
  readonly phases: readonly WorkflowPhase[];
  /** The tail of the run's progress lines, oldest first. */
  readonly logs: readonly string[];
}

/** No field beyond the scope the sender attaches and the request id. */
export type WorkflowExecutionsListInput = Record<never, never>;

/**
 * The retained runs, or a refusal.
 *
 * `runs` is always present, so an empty window is `success: true, runs: []` and
 * never a missing field; a failure carries empty `runs` plus `error`.
 */
export interface WorkflowExecutionsListOutput {
  readonly success: boolean;
  /** Oldest first, matching the registry's own order. */
  readonly runs: readonly WorkflowExecution[];
  /**
   * How long a finished run stays in this list, in ms. Sent on every reply,
   * including failures, and it is the registry's constant rather than a per-run
   * value.
   */
  readonly retention_ms: number;
  readonly error?: string;
}

/** Every row of the `workflow` domain. */
export interface WorkflowIo {
  readonly "workflow.executionsList": {
    readonly input: WorkflowExecutionsListInput;
    readonly output: WorkflowExecutionsListOutput;
  };
}
