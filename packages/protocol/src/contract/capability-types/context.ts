/**
 * Capability IO for the `context` family.
 *
 * One capability. `context.pending` reads the prefix changes a conversation has
 * registered but not applied; it never writes, so the shape is a plain read and a
 * report.
 *
 * The report is not a discriminated union on `success`: the nine fields are the
 * shape of a report, and a refusal carries `report: null` plus `error`. The
 * engine's own handler is deliberate about that -- an unknown report is never
 * dressed up as a clean one -- and a union would tempt a client to read the empty
 * branch of a refusal as "nothing pending".
 *
 * `full` is optional on the wire and asks for the capped memory diff. The shell
 * this repository builds does not ask for it, so the field is declared to keep
 * the row faithful to the wire and left unset.
 */

/** The memory half: what is committed but not yet applied. */
export interface ContextPendingMemory {
  /** Revision the frozen prefix was compiled at. */
  readonly applied_revision?: string;
  /** Current `HEAD` of the memory repository. */
  readonly committed_revision?: string;
  /**
   * Whether the committed revision could be read at all. `false` means the delta
   * is UNKNOWN (missing or unreadable repository), not empty; absent means memory
   * is not in play.
   */
  readonly reachable?: boolean;
  /** `git log --oneline <applied>..<committed>`, newest first. */
  readonly unapplied_commits: readonly string[];
  /** `git diff --stat` over the same range. */
  readonly diff_stat: string;
  /** Full `git diff` over the range; only on `full: true`, and capped. */
  readonly full_diff?: string;
  /** `true` when `full_diff` was cut at the cap. */
  readonly full_diff_truncated?: boolean;
  /** Untruncated byte length of the diff; present only when truncated. */
  readonly full_diff_bytes?: number;
}

/** The tool-declaration half. */
export interface ContextPendingTools {
  /** Canonical JSON of the frozen declaration set, when one was frozen. */
  readonly applied?: string;
  /** Canonical JSON of the live declaration set observed at the last turn. */
  readonly observed?: string;
  /** Names only in the live set. */
  readonly added: readonly string[];
  /** Names only in the frozen set. */
  readonly removed: readonly string[];
  /** Whether the two declaration sets differ. */
  readonly changed: boolean;
}

/** The model half: a switch inside a frozen conversation is only registered. */
export interface ContextPendingModel {
  /** Model the frozen prefix was compiled with; absent before the first freeze. */
  readonly applied?: string;
  /** Model the agent is set to now; absent when the agent record has none. */
  readonly live?: string;
  /** `applied !== live`, both known. */
  readonly changed: boolean;
}

/** The whole report, as the engine sends it. */
export interface ContextPendingReport {
  /** Whether this conversation has a frozen prefix snapshot at all. */
  readonly has_snapshot: boolean;
  readonly memory: ContextPendingMemory;
  /** `agent.system` differs from the frozen template hash. */
  readonly system_changed: boolean;
  /** The skills block differs from the frozen one. */
  readonly skills_changed: boolean;
  readonly tools: ContextPendingTools;
  readonly model: ContextPendingModel;
  /** Sampling/model settings differ from the frozen canonical JSON. */
  readonly model_settings_changed: boolean;
  /** Uncommitted memory working-tree changes (not applied until committed). */
  readonly dirty: boolean;
  /** Any of the six registered changes above is pending. */
  readonly has_pending: boolean;
}

export interface ContextPendingInput {
  readonly conversation_id: string;
  /**
   * The agent that owns the conversation.
   *
   * Required in practice, not merely on the wire: the report reads that agent's
   * memory repository, and the implicit `default` conversation is keyed per agent,
   * so a request that omitted it would report on whichever agent the engine
   * resolved instead of failing.
   */
  readonly agent_id: string;
  /** Ask for the capped full memory diff. */
  readonly full?: boolean;
}

export interface ContextPendingOutput {
  readonly success: boolean;
  /** `null` whenever `success` is false: an unknown report is never "clean". */
  readonly report: ContextPendingReport | null;
  /** Present only on a refusal. */
  readonly error?: string;
}

export interface ContextIo {
  readonly "context.pending": {
    readonly input: ContextPendingInput;
    readonly output: ContextPendingOutput;
  };
}
