/**
 * Capability IO for the `queue` family.
 *
 * `queue.stopMonitor` is runtime-scoped: its reply echoes the process it
 * stopped, which is the only confirmation that the monitor is gone.
 *
 * The four `dream_note_*` rows are the dream note queue's app-server entrance.
 * They are queued notes, not queue items: a note waits for the agent's next
 * dream run, and that run answers it in its own report. All four are addressed
 * by an agent runtime scope, and removing one that is no longer queued answers
 * `deleted: false` - "already gone" is a reply, not an error. The clear row
 * empties the whole queue in one atomic rewrite, so a partial clear cannot be
 * observed and a concurrent writer cannot leave the file half-rewritten; the
 * run that consumes the queue is a settings-surface action, not a queue one.
 */

export interface QueueRemoveInput {
  readonly item_id: string;
}

export type QueueResumeInput = Record<never, never>;

export interface QueueStopMonitorInput {
  readonly process_id: string;
}

export interface QueueRemoveOutput {
  readonly item_id: string;
}

export interface QueueResumeOutput {
  /** Number of queue items released by this command. */
  readonly resumed: number;
}

export interface QueueStopMonitorOutput {
  readonly process_id: string;
  readonly stopped: boolean;
}

/* Dream notes -------------------------------------------------------------- */

/** Who left the note. `dream` is a run leaving a note for its next self. */
export type DreamNoteAuthor = "user" | "agent" | "dream";

/**
 * How a run answered a note in its report.
 *
 * `applied` consumes the note; the other two keep it for a later run and record
 * the attempt, so a note that keeps coming back is visible instead of silently
 * ignored.
 */
export type DreamNoteOutcome = "applied" | "not-applicable" | "needs-authorization";

/** Where a note came from. The desktop path always fills the conversation id. */
export interface DreamNoteSource {
  readonly conversationId?: string;
}

/** One queued note, as the wire stores and answers it. */
export interface DreamNote {
  readonly version: 1;
  readonly id: string;
  /** Epoch milliseconds. */
  readonly createdAt: number;
  readonly author: DreamNoteAuthor;
  readonly text: string;
  readonly source: DreamNoteSource;
  /** The run that has read the note into its seed (not a consumption). */
  readonly claimedByRunId?: string;
  readonly claimedAt?: number;
  /** The last run that answered the note and kept it. */
  readonly lastAttemptRunId?: string;
  readonly lastOutcome?: DreamNoteOutcome;
}

/**
 * `dream_note_append`: the user's own entrance to the queue.
 *
 * The text is 1-2000 characters after trimming. An over-long or empty note is
 * refused with a reason and never truncated, so the reply's `note` is `null` on
 * a refusal rather than a shortened value.
 */
export interface QueueDreamNoteAppendInput {
  readonly text: string;
}

/** The queue read sends nothing but the runtime scope (envelope). */
export type QueueDreamNotesListInput = Record<never, never>;

export interface QueueDreamNoteRemoveInput {
  readonly note_id: string;
}

/** The atomic clear sends nothing but the runtime scope (envelope). */
export type QueueDreamNotesClearInput = Record<never, never>;

export interface QueueDreamNoteAppendOutput {
  readonly success: boolean;
  /** The queued note; `null` when the queue refused it (see `error`). */
  readonly note: DreamNote | null;
  readonly error?: string;
}

export interface QueueDreamNotesListOutput {
  readonly success: boolean;
  /** Oldest first; empty when the queue is empty. */
  readonly notes: readonly DreamNote[];
  readonly error?: string;
}

export interface QueueDreamNoteRemoveOutput {
  readonly success: boolean;
  /** `false` when no queued note held the id - already gone, not an error. */
  readonly deleted: boolean;
  readonly error?: string;
}

export interface QueueDreamNotesClearOutput {
  readonly success: boolean;
  /**
   * Notes removed by this clear; `0` with `success: true` means the queue was
   * already empty. A failed rewrite is `success: false` with the engine's error
   * instead - never a silent zero.
   */
  readonly cleared: number;
  readonly error?: string;
}

export interface QueueIo {
  readonly "queue.dreamNoteAppend": {
    readonly input: QueueDreamNoteAppendInput;
    readonly output: QueueDreamNoteAppendOutput;
  };
  readonly "queue.dreamNoteRemove": {
    readonly input: QueueDreamNoteRemoveInput;
    readonly output: QueueDreamNoteRemoveOutput;
  };
  readonly "queue.dreamNotesClear": {
    readonly input: QueueDreamNotesClearInput;
    readonly output: QueueDreamNotesClearOutput;
  };
  readonly "queue.dreamNotesList": {
    readonly input: QueueDreamNotesListInput;
    readonly output: QueueDreamNotesListOutput;
  };
  readonly "queue.remove": { readonly input: QueueRemoveInput; readonly output: QueueRemoveOutput };
  readonly "queue.resume": { readonly input: QueueResumeInput; readonly output: QueueResumeOutput };
  readonly "queue.stopMonitor": {
    readonly input: QueueStopMonitorInput;
    readonly output: QueueStopMonitorOutput;
  };
}
