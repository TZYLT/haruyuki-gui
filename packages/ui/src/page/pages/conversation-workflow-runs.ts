/**
 * The workflow runs one conversation is running, as this page may draw them.
 *
 * ## What the engine actually reports at this pin
 *
 * The frozen contract has no workflow wire command: the command list, the
 * capability table and the message list carry no workflow entry at all. A
 * workflow fact reaches a shell by exactly one route -- the device status
 * payload's `background_processes` array, whose rows name `kind: "workflow"`
 * and carry the engine's own progress counters. The engine builds that array
 * for one `(agent, conversation)` pair and filters the runs to that pair's own
 * `runtimeScope` before answering, so the attribution this page draws is the
 * engine's, not a guess over a merged stream.
 *
 * The row shape here mirrors the projection the core reader already makes
 * (`packages/core/src/maintenance/background-processes.ts`): a process id, the
 * engine's status word, the start time, the engine's description, and the
 * counters the engine reported. The per-phase breakdown the engine holds is
 * deliberately not part of the core row and is therefore not part of this one:
 * a page may draw what reaches it and nothing else.
 *
 * ## Why no terminal state is ever drawn here
 *
 * Only running processes appear in that array. A run that finished leaves it,
 * and the engine keeps the finished run's own record only briefly -- about five
 * minutes -- before dropping it. So this page can never show a terminal state,
 * and it must not invent one: the status drawn on a row is the engine's own
 * word, and a run that disappears is reported as disappeared, with the reason
 * the page cannot say which ending it had.
 *
 * ## Why the reading carries its own scope
 *
 * A reading that names another agent or another conversation is not this page's
 * answer, whatever it says. Two panes of one window, a tab that followed the
 * window into a new conversation, and a frame that arrived after the reader
 * switched all hand this page readings it must drop; dropping them is the
 * attribution rule, and it is enforced here rather than in the drawing code so
 * the rule has one home.
 *
 * ## Why nothing here acts
 *
 * Starting, stopping and deleting a run are not built, and the engine offers no
 * command for them on this side of the wire. This module therefore exports no
 * verb: it selects a view, remembers what was listed under one conversation, and
 * states what it cannot say. A control added later belongs to whoever owns the
 * engine capability, not to this reading.
 */

/**
 * How long the engine keeps a finished run's own record, in minutes.
 *
 * The engine's retention constant is five minutes for both the workflow
 * registry's finished entries and the background-process entries they share a
 * task id with. It is stated to the reader as the reason a finished run's
 * outcome cannot be read from this surface; it is not used to time anything
 * here.
 */
export const FINISHED_RUN_RETENTION_MINUTES = 5;

/** How many runs one reading may carry before it is refused as unusable. */
export const WORKFLOW_RUNS_MAX_ROWS = 200;

/** How many disappeared runs one notice may name; older ones are dropped. */
export const WORKFLOW_RUNS_MAX_VANISHED = 5;

/** What one run has reported about its agents so far. */
export interface WorkflowRunProgress {
  /** Workers scheduled so far, not a fixed planned total. */
  readonly agentsTotal: number;
  readonly agentsDone: number;
  readonly agentsFailed: number;
  readonly agentsRunning: number;
  readonly totalTokens: number;
}

/** One running workflow run, in the engine's own terms. */
export interface ConversationWorkflowRun {
  /** The engine's `process_id`; the run's identity in every other surface. */
  readonly processId: string;
  /** The engine's status word for this run, drawn verbatim and never mapped. */
  readonly status: string;
  /** The engine's description of what the run is doing. */
  readonly description: string;
  /** When the run started, or `null` when the engine reported no time. */
  readonly startedAtMs: number | null;
  /** The counters the engine reported, or `null` when it reported none. */
  readonly progress: WorkflowRunProgress | null;
}

/** The pair a reading was made for: the identity the engine verified. */
export interface WorkflowRunsScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * One reading of this conversation's running workflow runs.
 *
 * `home` and `generation` are provenance, not filters: they say which home and
 * which connection generation produced the reading, which is what a reader needs
 * to tell two homes apart after a reconnect. They are optional because a shell
 * that does not report them still makes a usable reading.
 */
export interface WorkflowRunsReading extends WorkflowRunsScope {
  readonly home?: string | null;
  readonly generation?: number | null;
  readonly runs: readonly ConversationWorkflowRun[];
}

/** One run as a reading named it: the identity, and the text that identifies it. */
export interface NamedWorkflowRun {
  readonly processId: string;
  readonly description: string;
}

/** Why a reading is not drawn: no answer yet, or an answer about another pair. */
export type ConversationWorkflowRunsView =
  | {
      /** The host has not been answered, or the answer cannot be attributed. */
      readonly kind: "not-reported";
    }
  | {
      /** The reading names another pair; it is dropped rather than redrawn. */
      readonly kind: "other-conversation";
      readonly reading: WorkflowRunsScope;
    }
  | {
      /** The reading is this conversation's own answer. */
      readonly kind: "listed";
      readonly reading: WorkflowRunsReading;
      readonly runs: readonly ConversationWorkflowRun[];
    };

/**
 * What the page remembers about one conversation's readings.
 *
 * `conversationKey` is the pair the memory belongs to, so a run that disappeared
 * under one conversation can never be reported under another. `listed` is the
 * previous reading, which is what makes a disappearance observable at all, and
 * `vanished` is what the notice draws. The description travels with the id in
 * both, because the text of a run the engine has stopped reporting is the only
 * handle a reader still has on it.
 */
export interface WorkflowRunsMemory {
  readonly conversationKey: string | null;
  readonly listed: readonly NamedWorkflowRun[];
  readonly vanished: readonly NamedWorkflowRun[];
}

/** The memory of a page that has read nothing yet. */
export const EMPTY_WORKFLOW_RUNS_MEMORY: WorkflowRunsMemory = Object.freeze({
  conversationKey: null,
  listed: [],
  vanished: [],
});

/**
 * Whether a value is a pair this module can attribute a reading to.
 *
 * @param scope the candidate scope
 * @returns whether both ids are non-empty strings
 */
function usableScope(scope: WorkflowRunsScope | null | undefined): scope is WorkflowRunsScope {
  return (
    scope !== null &&
    scope !== undefined &&
    typeof scope.agentId === "string" &&
    scope.agentId !== "" &&
    typeof scope.conversationId === "string" &&
    scope.conversationId !== ""
  );
}

/**
 * The stable key of one conversation.
 *
 * A separator that cannot occur in an engine id keeps two pairs from sharing a
 * key, so a switch between `("a", "b:c")` and `("a:b", "c")` is seen as a switch.
 *
 * @param scope the pair
 * @returns the key
 */
export function workflowRunsConversationKey(scope: WorkflowRunsScope): string {
  return `${scope.agentId}\u0000${scope.conversationId}`;
}

/** The counter fields a run reports, in drawing order. */
const PROGRESS_FIELDS = [
  "agentsTotal",
  "agentsDone",
  "agentsFailed",
  "agentsRunning",
  "totalTokens",
] as const;

/**
 * One run's counters, or `null` when they are not numbers this page may draw.
 *
 * A half-read progress block is refused whole rather than partially drawn: a row
 * that printed "done NaN" would be the page filling in a figure the engine did
 * not report, and the section's honest answer is the sentence that says no
 * progress was reported.
 *
 * @param progress the counters the reading carried
 * @returns the counters, or `null`
 */
function usableProgress(progress: WorkflowRunProgress | null): WorkflowRunProgress | null {
  if (progress === null || typeof progress !== "object") {
    return null;
  }

  for (const field of PROGRESS_FIELDS) {
    const value = progress[field];

    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      return null;
    }
  }

  return progress;
}

/**
 * One reading's runs, refused when they cannot be bounded or are not the shape
 * this page draws.
 *
 * @param runs the rows a reading carried
 * @returns the rows, or `null` when the reading is not usable
 */
function usableRuns(
  runs: readonly ConversationWorkflowRun[],
): readonly ConversationWorkflowRun[] | null {
  if (!Array.isArray(runs) || runs.length > WORKFLOW_RUNS_MAX_ROWS) {
    return null;
  }

  for (const run of runs) {
    if (typeof run.processId !== "string" || run.processId === "") {
      return null;
    }

    if (typeof run.status !== "string" || typeof run.description !== "string") {
      return null;
    }
  }

  return runs;
}

/**
 * The runs of one reading, with counters that cannot be drawn left unreported.
 *
 * @param runs the rows a usable reading carried
 * @returns the rows the page draws
 */
function drawableRuns(
  runs: readonly ConversationWorkflowRun[],
): readonly ConversationWorkflowRun[] {
  return runs.map((run) => ({ ...run, progress: usableProgress(run.progress) }));
}

/**
 * Decide what this conversation may draw from one reading.
 *
 * @param reading the reading the host handed over, or `null` when it has none
 * @param conversation the pair the page is showing, or `null` when it names none
 * @returns the view; `not-reported` when the reading cannot be attributed
 */
export function selectConversationWorkflowRuns(
  reading: WorkflowRunsReading | null | undefined,
  conversation: WorkflowRunsScope | null,
): ConversationWorkflowRunsView {
  if (!usableScope(reading) || !usableScope(conversation)) {
    return { kind: "not-reported" };
  }

  if (
    reading.agentId !== conversation.agentId ||
    reading.conversationId !== conversation.conversationId
  ) {
    // Another pair's answer. The rows are not this page's to draw, and keeping
    // them out of the memory below is what stops a stale answer from producing a
    // disappearance notice over the conversation that is on screen.
    return {
      kind: "other-conversation",
      reading: { agentId: reading.agentId, conversationId: reading.conversationId },
    };
  }

  const runs = usableRuns(reading.runs);

  if (runs === null) {
    return { kind: "not-reported" };
  }

  return { kind: "listed", reading, runs: drawableRuns(runs) };
}

/**
 * Fold one view into what this conversation remembers.
 *
 * The rules the notice depends on:
 *
 * - a view that is not this conversation's own answer leaves the memory as it
 *   was; a stale answer is dropped, not folded in, and a page that names no pair
 *   remembers nothing;
 * - the memory belongs to one pair, and a pair change replaces it with the empty
 *   one, so nothing read under one conversation is reported under another;
 * - a run the previous reading listed and this one does not is a disappearance,
 *   and it keeps the description the previous reading had for it -- that text is
 *   the only handle on a run whose row is gone;
 * - a run that is listed again stops being reported as vanished.
 *
 * @param previous the memory from the page's last reading, or `null`
 * @param conversation the pair the page is showing, or `null` when it names none
 * @param view this reading's view
 * @returns the memory to keep, or the empty one when nothing can be attributed
 */
export function rememberWorkflowRuns(
  previous: WorkflowRunsMemory | null,
  conversation: WorkflowRunsScope | null,
  view: ConversationWorkflowRunsView,
): WorkflowRunsMemory {
  if (!usableScope(conversation)) {
    return EMPTY_WORKFLOW_RUNS_MEMORY;
  }

  const key = workflowRunsConversationKey(conversation);
  const prior = previous !== null && previous.conversationKey === key ? previous : null;

  if (view.kind !== "listed") {
    // Not this conversation's own answer, so it is not folded in: the memory
    // keeps what this conversation remembered. Wiping it here would turn a stale
    // frame into a disappearance notice for a run that is still going.
    return prior ?? EMPTY_WORKFLOW_RUNS_MEMORY;
  }

  const listed: NamedWorkflowRun[] = view.runs.map((run) => ({
    processId: run.processId,
    description: run.description,
  }));
  const currentIds = new Set(listed.map((run) => run.processId));
  const vanished: NamedWorkflowRun[] = (prior?.vanished ?? []).filter(
    (run) => !currentIds.has(run.processId),
  );

  for (const run of prior?.listed ?? []) {
    if (currentIds.has(run.processId)) continue;
    if (vanished.some((entry) => entry.processId === run.processId)) continue;

    vanished.push({ processId: run.processId, description: run.description });
  }

  return Object.freeze({
    conversationKey: key,
    listed: Object.freeze(listed),
    vanished: Object.freeze(vanished.slice(-WORKFLOW_RUNS_MAX_VANISHED)),
  });
}

/**
 * Whether the section has anything to draw at all.
 *
 * A view that is not this conversation's own answer draws nothing even when the
 * memory remembers a disappearance: the notice's sentence is a claim about what
 * the engine lists now, and without a current reading there is nothing that claim
 * could rest on. The memory survives that gap, so the next reading for this pair
 * says what happened.
 *
 * @param view the view being drawn
 * @param memory the memory after this view was folded in
 * @returns whether any run is listed, or a run it listed before has disappeared
 */
export function hasWorkflowRunNews(
  view: ConversationWorkflowRunsView,
  memory: WorkflowRunsMemory,
): boolean {
  if (view.kind !== "listed") {
    return false;
  }

  return view.runs.length > 0 || memory.vanished.length > 0;
}
