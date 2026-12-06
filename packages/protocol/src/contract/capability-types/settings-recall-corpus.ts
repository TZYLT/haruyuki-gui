/**
 * Lexical recall corpus build: the pass summary and the one capability row.
 *
 * Split out of `settings.ts` so both modules stay inside the source-size limit;
 * the settings family still owns the row, and `SettingsCoreRows` keeps it next to
 * the vector-index rows. The build rewrites the transcript sidecars the passive
 * search reads, which is why its counters are stricter than a vector build's: a
 * failed directory is not a skipped one.
 */

/** One conversation whose transcript sidecar could not be written. */
export interface RecallBuildFailure {
  /** The conversation directory name, which is its store key. */
  readonly conversationKey: string;
  /** The reason the sidecar could not be written. */
  readonly reason: string;
}

/**
 * The counters one lexical corpus build reports back.
 *
 * A failed directory is not a skipped one: `skipped` means there was no
 * transcript to index, `failures` means there was one and it could not be
 * indexed. Only the second is a defect a client should surface as such.
 */
export interface RecallBuildSummary {
  /** Conversations with a transcript in scope. */
  readonly conversations: number;
  /** Sidecars written or rewritten. */
  readonly indexed: number;
  /** Index records written across those sidecars. */
  readonly records: number;
  /** Conversations skipped because they have no transcript to index. */
  readonly skipped: number;
  /** Conversations whose sidecar could not be written. */
  readonly failures: readonly RecallBuildFailure[];
  /** Wall-clock duration of the pass. */
  readonly elapsedMs: number;
  /**
   * The budget ran out before every directory in scope was visited, so the
   * counters describe the visited slice only. The build is not rolled back and
   * calling it again re-ingests every conversation.
   */
  readonly timedOut: boolean;
}

export interface SettingsBuildRecallCorpusInput {
  /**
   * Wall-clock budget for the whole pass, in ms. `0` or omitted means no budget;
   * the budget stops between conversations, so a timed-out pass has always
   * finished the conversation it was on.
   */
  readonly timeout_ms?: number;
}

export interface SettingsBuildRecallCorpusOutput {
  readonly success: boolean;
  /**
   * `null` only when the engine has no local store or the read threw. A pass
   * that indexed nothing still answers a summary, because "nothing to index yet"
   * is a result rather than an error.
   */
  readonly summary: RecallBuildSummary | null;
  readonly error?: string;
}
