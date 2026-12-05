/**
 * Local fixture data for the initial-check entry.
 *
 * Every value here is synthetic and every shape is the one a host hands the
 * page: no fixture reaches an engine, a socket or a clock. That is the point of
 * the entry -- the pages draw their states from injected props, so a visual check
 * can reach an error, a refusal and an unknown result without an engine or a
 * running shell.
 *
 * The data is chosen to exercise the drawing rules the pages promise:
 *
 * - one entry per state arm, so a missing arm is visible in the report rather
 *   than hidden behind a default;
 * - long prose in the normal states, because the single-scroll-axis promise is
 *   only tested by content that is taller than the viewport;
 * - a task whose next run is `not-in-receipt` and a trigger whose answer is
 *   `unknown`, because those are the two "the page does not know" arms and they
 *   are the ones a host is most likely to paper over with a plausible value.
 */

import type {
  MemoryCommit,
  MemoryFileContent,
  MemoryFileEntry,
  MemoryListReading,
  MemoryPageInjection,
  MemoryScope,
} from "../../../packages/ui/src/page/memory/index.js";
import { createMemoryTranslator } from "../../../packages/ui/src/page/memory/index.js";
import type {
  DreamNoteView,
  DreamPageActions,
  DreamSettingsView,
  DreamStatusView,
} from "../../../packages/ui/src/page/dream/index.js";
import type {
  SchedulePageActions,
  SchedulePageResult,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
} from "../../../packages/ui/src/page/schedule/index.js";
import type { SearchPageHit, SearchPageReading } from "../../../packages/ui/src/page/search/index.js";
import type {
  TopicAllReadingView,
  TopicBlocksReadingView,
  TopicContextReadingView,
  TopicMarkerView,
  TopicShowView,
} from "../../../packages/ui/src/page/topic/index.js";

/* ------------------------------------------------------------------------- */
/* Search                                                                    */
/* ------------------------------------------------------------------------- */

/**
 * The normal search reading: two agents, three conversations, five hits.
 *
 * The two loss counts are non-zero so the notes region is drawn: a reading that
 * hides rows without saying so is the state the page exists to prevent.
 */
export const SEARCH_READING: SearchPageReading = Object.freeze({
  hits: [
    {
      agentId: "agent-aurora",
      conversationId: "conv-release-planning",
      messageId: "msg-0101",
      createdAt: "2026-11-28T09:14:02Z",
      snippet:
        "The scheduler keeps the next wake in the engine, so a page that draws a time it computed itself is drawing a guess. The list reply carries the derived value; a write receipt carries none, which is why a receipt is followed by a read.",
    },
    {
      agentId: "agent-aurora",
      conversationId: "conv-release-planning",
      messageId: "msg-0114",
      createdAt: "2026-11-28T09:31:48Z",
      snippet:
        "A trigger that was not acknowledged is not a failure: it is an unknown result, and a second press is a second run. Point the reader at the run records instead of retrying on their behalf.",
    },
    {
      agentId: "agent-aurora",
      conversationId: "conv-memory-notes",
      messageId: "msg-0122",
      createdAt: "2026-11-29T07:02:11Z",
      snippet:
        "Memory writes are commits, not saves. The acknowledgement says whether the engine committed; a write that succeeded without a commit must not be drawn as history that exists.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-topic-marks",
      messageId: "msg-0203",
      createdAt: "2026-11-30T16:45:09Z",
      snippet:
        "A topic marker number is its write order inside one conversation, never a block index. Two readings that disagree about the number disagree about what the number means, so the list names the conversation beside the number.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-topic-marks",
      messageId: "msg-0217",
      createdAt: "2026-11-30T17:10:55Z",
      snippet:
        "The agent-wide marker list is assembled from one read per conversation, which is why it carries its own degradation notes. Presenting it as a single engine answer would claim a wire the engine does not have.",
    },
  ] as readonly SearchPageHit[],
  hidden: 2,
  unattributed: 1,
});

/**
 * The long-text reading: ten hits whose snippets run to several hundred
 * characters each.
 *
 * The page wraps long text (`overflow-wrap: anywhere`) rather than widening the
 * row, and the result list is deliberately taller than the viewport at both
 * widths, so this is the state that proves a tall result list scrolls the
 * surface's body once instead of adding a second scrollbar.
 */
export const SEARCH_LONG_READING: SearchPageReading = Object.freeze({
  hits: [
    {
      agentId: "agent-aurora",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0301",
      createdAt: "2026-12-01T05:20:00Z",
      snippet:
        "One long paragraph is the cheapest way to make a result row taller than the viewport. The reading below repeats the same idea in longer words so the row has to wrap several times on a narrow window and still has to wrap without pushing the reading column wider than the window: a search row that scrolls sideways is a row a reader cannot finish, and a result list with its own vertical scrollbar puts two scrollbars beside each other, one for the list and one for the page, which is the failure this state exists to catch. " +
        "The row also carries a token with no space and no punctuation in it, because a host may name something that way, and a wrapped token is the difference between a layout that survives real content and one that only survives prose.",
    },
    {
      agentId: "agent-aurora",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0302",
      createdAt: "2026-12-01T05:21:30Z",
      snippet:
        "averylongtokenwithoutanybreakpointatallwhichstillhastowrapinsidethecolumn is deliberately unbroken; the style layer wraps anywhere rather than letting it push the column wider. A second paragraph follows so the row is tall as well as wide: the point of the state is that the surface body, not the document and not the row, is what scrolls when a result set grows past the viewport.",
    },
    {
      agentId: "agent-aurora",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0303",
      createdAt: "2026-12-01T05:23:05Z",
      snippet:
        "A result row is drawn from whatever the engine sent, and the engine's sentence is not trimmed to fit a column. That is the whole reason the stylesheet wraps anywhere: a host that shortened the snippet would be deciding which part of a message a reader may see, and a host that clipped it with an ellipsis would hide the one word the reader searched for.",
    },
    {
      agentId: "agent-aurora",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0304",
      createdAt: "2026-12-01T05:24:41Z",
      snippet:
        "The grouping headings are the only structure the body invents: agent first, then conversation, then the messages in the engine's order. Everything below a heading is the engine's text, drawn verbatim, which is why a long message is a layout problem rather than a formatting one.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0305",
      createdAt: "2026-12-01T05:26:12Z",
      snippet:
        "The two loss counts under the list are sentences, not badges, because a reader has to be able to check them against the engine's answer. A hidden result and an unattributable result are different losses and are printed separately; adding them into one number would report a total nobody can reconcile.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-long-form-notes",
      messageId: "msg-0306",
      createdAt: "2026-12-01T05:27:58Z",
      snippet:
        "A narrow window is the state this page is least often checked in and most often used in, because a search panel is something people keep beside their work. The reading column therefore has to survive at four hundred and twenty pixels without a horizontal scrollbar, and the same content has to keep the vertical axis in one place: the surface body.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-release-notes",
      messageId: "msg-0307",
      createdAt: "2026-12-01T05:31:20Z",
      snippet:
        "A result set taller than the viewport is the ordinary case, not the exceptional one: six matching messages can be enough. The reading below exists to make that happen at a desktop width as well as a narrow one, so the same assertion is exercised at both sizes rather than only where the text happens to wrap most.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-release-notes",
      messageId: "msg-0308",
      createdAt: "2026-12-01T05:32:44Z",
      snippet:
        "Scrolling one axis at a time is a property of the whole surface, not of a single row: the toolbar stays put, the footer stays put, and only the body moves. A capture of this state is evidence of that arrangement, because a page that grew instead would push the toolbar out of the document and show two scrollbars whenever the content outgrew the window.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-release-notes",
      messageId: "msg-0309",
      createdAt: "2026-12-01T05:34:09Z",
      snippet:
        "The creation time under each row is the engine's own string, printed unchanged. A body that parsed it and reformatted it would pick a timezone the engine never stated, which is a small lie that is very hard to notice in a screenshot and very easy to notice in a support thread.",
    },
    {
      agentId: "agent-borealis",
      conversationId: "conv-release-notes",
      messageId: "msg-0310",
      createdAt: "2026-12-01T05:35:37Z",
      snippet:
        "The last row of a long result set has to remain reachable by scrolling the same element a reader started with. Nothing in this list masks, clips or virtualises the rows, so what the screenshot shows below the fold is the same content the stylesheet laid out, and the same content a keyboard user can reach by tabbing to the results region.",
    },
  ] as readonly SearchPageHit[],
  hidden: 0,
  unattributed: 0,
});

/* ------------------------------------------------------------------------- */
/* Schedule                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * Three tasks that between them cover the arms a row can draw.
 *
 * `task-morning` is active with a derived next run; `task-nightly` is paused by
 * the engine after repeated failures with a derived-but-empty wake (`at: null`);
 * `task-dream` is missed and its next run is `not-in-receipt`, which is the arm
 * that says "the page holds no derivation" instead of showing a plausible time.
 */
export const SCHEDULE_TASKS: readonly SchedulePageTask[] = Object.freeze([
  {
    id: "task-morning",
    name: "Morning brief",
    cron: "0 7 * * 1-5",
    timezone: "Europe/Berlin",
    type: "prompt",
    target: { kind: "existing", conversationId: "conv-release-planning" },
    permission: "standard",
    status: "active",
    pausedReason: null,
    nextRun: { state: "derived", at: "2026-12-08T06:00:00Z", readVia: "list" },
  },
  {
    id: "task-nightly",
    name: "Nightly memory compaction",
    cron: "30 2 * * *",
    timezone: "Asia/Shanghai",
    type: "command",
    target: { kind: "new", hidden: true },
    permission: "unrestricted",
    status: "paused",
    pausedReason: "auto_failures",
    nextRun: { state: "derived", at: null, readVia: "get" },
  },
  {
    id: "task-dream",
    name: "Dream pass",
    cron: "0 */6 * * *",
    timezone: "UTC",
    type: "dream",
    target: { kind: "new", hidden: false },
    permission: "acceptEdits",
    status: "missed",
    pausedReason: null,
    nextRun: { state: "not-in-receipt" },
  },
] as readonly SchedulePageTask[]);

/**
 * The long-text task: a name and a schedule expression that both have to wrap.
 *
 * The engine's own values are untrusted text, so a task created from a sentence
 * can carry a name longer than the column. It is drawn as text and wrapped, never
 * truncated and never allowed to widen the list.
 */
export const SCHEDULE_LONG_TASK: SchedulePageTask = {
  id: "task-long",
  name: "Weekly release preparation for the desktop and extension shells, including the changelog entry and the documentation parity pass",
  cron: "15 3 * * 1,3,5  # every Monday, Wednesday and Friday shortly after the nightly compaction finishes",
  timezone: "America/Argentina/ComodRivadavia",
  type: "prompt",
  target: { kind: "existing", conversationId: "conv-release-planning" },
  permission: "acceptEdits",
  status: "active",
  pausedReason: null,
  nextRun: { state: "derived", at: "2026-12-07T06:15:00Z", readVia: "list" },
};

/** A successful read of the three ordinary tasks. */
export const scheduleListOk = async (): Promise<
  SchedulePageResult<readonly SchedulePageTask[]>
> => ({ ok: true, value: SCHEDULE_TASKS });

/** A successful read of the single long-text task. */
export const scheduleListLongOk = async (): Promise<
  SchedulePageResult<readonly SchedulePageTask[]>
> => ({ ok: true, value: [SCHEDULE_LONG_TASK] });

/** A read that never answers, which is the loading arm. */
export const scheduleListPending = (): Promise<
  SchedulePageResult<readonly SchedulePageTask[]>
> => new Promise(() => undefined);

/** A read the engine refused, drawn as the page's error state. */
export const scheduleListRefused = async (): Promise<
  SchedulePageResult<readonly SchedulePageTask[]>
> => ({
  ok: false,
  error: {
    code: "unavailable",
    message: "The engine connection is not open.",
    engineText: "schedule.list failed: engine is not connected",
  },
});

/**
 * The ordinary port: reads list the three tasks, and every write is wired.
 *
 * The trigger answers `unknown` on purpose. That is the arm a host is most likely
 * to fake as success, and the page's own rule is that only a correlated
 * acknowledgement may be drawn as "started".
 */
export const SCHEDULE_ACTIONS_UNKNOWN_TRIGGER: SchedulePageActions = {
  list: scheduleListOk,
  trigger: async (): Promise<SchedulePageResult<SchedulePageTriggerOutcome>> => ({
    ok: true,
    value: { state: "unknown", cause: "no acknowledgement arrived before the timeout" },
  }),
  pause: async () => ({ ok: false, error: { code: "unsupported", message: "", engineText: null } }),
  resume: async () => ({ ok: false, error: { code: "unsupported", message: "", engineText: null } }),
  delete: async () => ({ ok: false, error: { code: "unsupported", message: "", engineText: null } }),
  openRunLog: () => undefined,
};

/* ------------------------------------------------------------------------- */
/* Memory                                                                    */
/* ------------------------------------------------------------------------- */

/** The home, agent and generation the memory page draws for. */
export const MEMORY_SCOPE: MemoryScope = Object.freeze({
  homeId: "home-team",
  agentId: "agent-aurora",
  generation: 7,
});

/** One folder entry, all but one of them ordinary markdown files. */
function entry(
  path: string,
  sizeBytes: number,
  description: string | null,
  isSystem = false,
): MemoryFileEntry {
  return { path, isSystem, description, sizeBytes, kind: "markdown" };
}

/** Eight files, enough that the folder column is taller than a short viewport. */
export const MEMORY_ENTRIES: readonly MemoryFileEntry[] = Object.freeze([
  entry("index.md", 812, "What this memory folder holds"),
  entry("notes/2026-11-weekly.md", 5402, "Weekly notes, newest first"),
  entry("notes/2026-12-weekly.md", 2841, "Notes for the current week"),
  entry("projects/maintainer-map.md", 1907, "Who owns which surface"),
  entry("projects/release-checklist.md", 3310, "The release steps that are not automated"),
  entry("decisions/scroll-axis.md", 1120, "One scroll axis per page, and where it is decided"),
  entry("decisions/topic-numbers.md", 1488, "Marker numbers are write order"),
  entry("system/style-guide.md", 640, "System-managed style rules", true),
]);

/**
 * The selected file's content: long prose with a list and two code blocks.
 *
 * The reader column is bounded by the layout, so this is the text that proves the
 * editor scrolls inside the page's single axis rather than growing the page.
 */
export const MEMORY_FILE_CONTENT = [
  "# Release checklist",
  "",
  "The steps below are the ones a maintainer has to do by hand. Everything else is",
  "covered by a command in the repository, and a step that stops being necessary",
  "should be deleted rather than left as a reminder that nobody reads.",
  "",
  "## Before tagging",
  "",
  "- Run the full verification pass and read every failure, not only the summary.",
  "- Regenerate the command table; it is generated output and is never hand-edited.",
  "- Confirm both READMEs describe the same command set.",
  "- Check that the changelog entry names what a reader can now do.",
  "",
  "## After tagging",
  "",
  "- Publish the artifact and its provenance, then verify the pair.",
  "- Record the artifact digest in the release notes.",
  "",
  "```bash",
  "node scripts/docs/gen-command-table.mjs",
  "node scripts/docs/check-public-docs.mjs",
  "```",
  "",
  "## What this file is for",
  "",
  "A checklist that lives beside the code is a checklist someone edits when a step",
  "changes. A checklist in a chat message is a snapshot of what somebody remembered",
  "on one afternoon, and the next reader cannot tell which of its lines still apply.",
  "That is the whole reason memory exists in this product: the agent writes down what",
  "a later run needs, in a place a maintainer can read and correct.",
  "",
  "### A longer paragraph, so the editor has to scroll",
  "",
  "The paragraph below is deliberately repetitive: it exists to make the selected",
  "file taller than the reader column, so the initial-check fixture can prove that",
  "the page's single scroll axis survives a long file. On a narrow window the same",
  "text wraps several more times, and a layout that grew the page instead of",
  "scrolling the surface would push the footer off the bottom of the window. A",
  "layout that gave the editor its own scrollbar would show two scrollbars with",
  "neither of them telling a reader which content belongs to which.",
  "",
  "The same sentences are repeated once more with no change in meaning, which is",
  "what a memory file written by an agent sometimes looks like before a maintainer",
  "edits it: the useful part is in the middle and the rest is restatement.",
  "",
  "The same sentences are repeated once more with no change in meaning, which is",
  "what a memory file written by an agent sometimes looks like before a maintainer",
  "edits it: the useful part is in the middle and the rest is restatement.",
].join("\n");

/** The selected file's bytes, as the host would report the read. */
export const MEMORY_FILE: MemoryFileContent = Object.freeze({
  path: "projects/release-checklist.md",
  content: MEMORY_FILE_CONTENT,
  encoding: "utf8",
  truncated: false,
  sizeBytes: MEMORY_FILE_CONTENT.length,
  returnedChars: MEMORY_FILE_CONTENT.length,
});

/** Four commits, so the history section is a list and not a placeholder. */
export const MEMORY_COMMITS: readonly MemoryCommit[] = Object.freeze([
  {
    sha: "7e1c2f4a9b3d5c6e8f0a1b2c3d4e5f6a7b8c9d0e",
    message: "add the release checklist",
    timestamp: "2026-12-01T08:12:44.000Z",
    authorName: "agent-aurora",
  },
  {
    sha: "1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d",
    message: "name the commands that regenerate the table",
    timestamp: "2026-11-30T19:03:10.000Z",
    authorName: "agent-aurora",
  },
  {
    sha: "9f8e7d6c5b4a39281706f5e4d3c2b1a098765432",
    message: "drop a step the release script now does",
    timestamp: "2026-11-29T14:47:02.000Z",
    authorName: "agent-aurora",
  },
  {
    sha: "0123456789abcdef0123456789abcdef01234567",
    message: "first draft",
    timestamp: "2026-11-29T09:00:00.000Z",
    authorName: null,
  },
] as readonly MemoryCommit[]);

/** The complete listing of the ordinary folder. */
export const MEMORY_LIST: MemoryListReading = Object.freeze({
  entries: MEMORY_ENTRIES,
  done: true,
  total: MEMORY_ENTRIES.length,
  memfsEnabled: true,
  memfsInitialized: true,
});

/**
 * Build the memory injection for one arm.
 *
 * Three arms, one per state the page can be in when a host has something to say:
 * a full reading, an empty folder, and a read that failed. The write verbs are
 * present in the first two so the editor and its controls are drawn; the failure
 * arm leaves them out, because a host that could not read a folder has nothing to
 * save over.
 *
 * @param arm which reading to build
 * @returns the injection
 */
export function memoryInjection(arm: "ready" | "empty" | "error"): MemoryPageInjection {
  const translator = createMemoryTranslator();
  const actions = { reloadList: () => undefined };

  if (arm === "error") {
    const failure = {
      kind: "permission-denied" as const,
      message: "The engine would not list this memory folder for the current agent.",
    };

    return {
      scope: MEMORY_SCOPE,
      link: { status: "connected" },
      readings: {
        scope: MEMORY_SCOPE,
        list: { kind: "error", failure },
        file: { kind: "error", failure },
        history: { kind: "error", failure },
      },
      t: translator,
      actions,
    };
  }

  if (arm === "empty") {
    return {
      scope: MEMORY_SCOPE,
      link: { status: "connected" },
      readings: {
        scope: MEMORY_SCOPE,
        list: {
          kind: "ready",
          reading: {
            entries: [],
            done: true,
            total: 0,
            memfsEnabled: true,
            memfsInitialized: true,
          },
        },
        file: { kind: "idle" },
        history: { kind: "idle" },
      },
      t: translator,
      actions,
    };
  }

  return {
    scope: MEMORY_SCOPE,
    link: { status: "connected" },
    readings: {
      scope: MEMORY_SCOPE,
      list: { kind: "ready", reading: MEMORY_LIST },
      file: { kind: "ready", file: MEMORY_FILE },
      history: { kind: "ready", path: MEMORY_FILE.path, commits: MEMORY_COMMITS },
    },
    t: translator,
    actions,
    writes: {
      saveFile: async () => ({ ok: true, committed: true, commitSha: MEMORY_COMMITS[0]?.sha ?? null }),
      deleteFile: async () => ({ ok: true, committed: true, commitSha: null }),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* Dream                                                                     */
/* ------------------------------------------------------------------------- */

/** A status reading with a run in progress and one finished run behind it. */
export const DREAM_STATUS_READY: DreamStatusView = Object.freeze({
  enabled: true,
  running: {
    runId: "run-0042",
    startedAt: 1767246000000,
    spentTokens: 18432,
    budgetTokens: 65536,
    tier: "deep",
  },
  nextEligibleAt: "2026-12-06T03:00:00.000Z",
  lastRun: {
    runId: "run-0041",
    status: "completed",
    triggerSource: "scheduled",
    startedAt: 1767153600000,
    endedAt: 1767154980000,
  },
});

/** A status reading for an agent that has never run and will not run next. */
export const DREAM_STATUS_EMPTY: DreamStatusView = Object.freeze({
  enabled: false,
  running: null,
  nextEligibleAt: null,
  lastRun: null,
});

/**
 * The status for the declined-run arm: enabled, and no run in progress.
 *
 * The manual-run control is disabled while a run is live, which is the page's own
 * rule; the declined arm therefore needs a status without a running run, or the
 * control it is about could never be pressed.
 */
export const DREAM_STATUS_REFUSABLE: DreamStatusView = Object.freeze({
  ...DREAM_STATUS_READY,
  running: null,
});

/** Settings with three tiers, so the tier group draws a switch per tier. */
export const DREAM_SETTINGS_READY: DreamSettingsView = Object.freeze({
  enabled: true,
  maxPerRun: 65536,
  tiers: { light: true, standard: true, deep: false },
});

/** Settings for the arm where no dream window is open. */
export const DREAM_SETTINGS_EMPTY: DreamSettingsView = Object.freeze({
  enabled: false,
  maxPerRun: 8192,
  tiers: { light: true },
});

/** The queued notes, one of them long enough to wrap. */
export const DREAM_NOTES: readonly DreamNoteView[] = Object.freeze([
  {
    id: "note-1",
    text: "The release checklist moved to memory; check the decisions folder before the next release.",
    author: "user",
    createdAt: 1767242400000,
    lastOutcome: null,
  },
  {
    id: "note-2",
    text: "A note may be up to two thousand characters, and the page draws it verbatim rather than shortening it, because a note that was silently cut is a note the next run cannot trust. This one is longer than a column of a narrow window, which is what makes the notes list a useful place to check that long text wraps instead of widening the section.",
    author: "agent",
    createdAt: 1767243000000,
    lastOutcome: "completed",
  },
  {
    id: "note-3",
    text: "Prefer the derived next-run value from a list or get reply; a write receipt has none.",
    author: "dream",
    createdAt: 1767243600000,
    lastOutcome: "failed",
  },
] as readonly DreamNoteView[]);

/** Resolve one value as a successful outcome. */
function dreamOk<T>(value: T): Promise<{ readonly ok: true; readonly value: T }> {
  return Promise.resolve({ ok: true as const, value });
}

/** Answer every read with one transport failure, which is the error arm. */
function dreamFailure<T>(): Promise<{
  readonly ok: false;
  readonly failure: { readonly kind: "transport"; readonly message: string; readonly engineText: null };
}> {
  return Promise.resolve({
    ok: false as const,
    failure: {
      kind: "transport" as const,
      message: "The dream data surface is not connected in this build.",
      engineText: null,
    },
  });
}

/**
 * Build the dream page's verbs for one arm.
 *
 * `ready`, `refused` and `started` read the same three values; they differ in what
 * a manual run answers. `refused` is the declined arm -- a successful reply that
 * started nothing -- and `started` is its opposite, the correlated acknowledgement
 * a host draws as a run. `ready` keeps a run in progress, which is the state in
 * which the control is disabled on purpose.
 *
 * @param arm which answers to build
 * @returns the actions
 */
export function dreamActions(
  arm: "ready" | "empty" | "error" | "refused" | "started",
): DreamPageActions {
  if (arm === "error") {
    return { readStatus: dreamFailure, readSettings: dreamFailure, readNotes: dreamFailure };
  }

  const empty = arm === "empty";
  const status =
    arm === "empty"
      ? DREAM_STATUS_EMPTY
      : arm === "ready"
        ? DREAM_STATUS_READY
        : DREAM_STATUS_REFUSABLE;

  return {
    readStatus: () => dreamOk(status),
    readSettings: () => dreamOk(empty ? DREAM_SETTINGS_EMPTY : DREAM_SETTINGS_READY),
    readNotes: () => dreamOk(empty ? [] : DREAM_NOTES),
    runNow: () =>
      arm === "refused"
        ? Promise.resolve({
            ok: true as const,
            value: {
              started: false as const,
              reason: "A scheduled run is already queued for this agent; a manual run was declined.",
            },
          })
        : dreamOk({
            started: true as const,
            runId: "run-0043",
            status: DREAM_STATUS_READY,
            notes: DREAM_NOTES,
            readBackFailures: [],
          }),
    writeSettings: async (patch) =>
      dreamOk({ enabled: patch.enabled, maxPerRun: patch.maxPerRun, tiers: patch.tiers }),
    addNote: async (text) =>
      dreamOk({
        id: "note-new",
        text,
        author: "user",
        createdAt: 1767250000000,
        lastOutcome: null,
      }),
    removeNote: async () => dreamOk({ deleted: true }),
  };
}

/** The instant formatter the entry injects, so one clock format serves every arm. */
export const dreamFormatInstant = (instant: number | string): string =>
  typeof instant === "number" ? new Date(instant).toISOString() : instant;

/* ------------------------------------------------------------------------- */
/* Topic                                                                     */
/* ------------------------------------------------------------------------- */

/** Five blocks, with an absorbed title, a sparse block and a long title. */
export const TOPIC_BLOCKS: TopicBlocksReadingView = Object.freeze({
  mode: "blocks",
  conversationId: "conv-release-planning",
  contextMessageCount: 42,
  blocks: [
    {
      index: 1,
      title: "Scope",
      markerNumber: 1,
      anchorMessageId: "msg-0101",
      messageCount: 6,
      tokens: 812,
      absorbedTitles: [],
      sparse: false,
    },
    {
      index: 2,
      title: "Release preparation for the desktop shell and the extension shell",
      markerNumber: 2,
      anchorMessageId: "msg-0114",
      messageCount: 9,
      tokens: 1402,
      absorbedTitles: ["Desktop release", "Extension release"],
      sparse: false,
    },
    {
      index: 3,
      title: "Verification",
      markerNumber: 3,
      anchorMessageId: "msg-0122",
      messageCount: 4,
      tokens: 505,
      absorbedTitles: [],
      sparse: true,
    },
    {
      index: 4,
      title: null,
      markerNumber: null,
      anchorMessageId: null,
      messageCount: 3,
      tokens: 322,
      absorbedTitles: [],
      sparse: false,
    },
    {
      index: 5,
      title: "Follow-ups",
      markerNumber: 4,
      anchorMessageId: "msg-0217",
      messageCount: 7,
      tokens: 968,
      absorbedTitles: [],
      sparse: false,
    },
  ],
});

/** One marker, in the shape the context reading draws. */
function marker(number: number, title: string, anchor: string | null): TopicMarkerView {
  return {
    number,
    title,
    author: number === 2 ? "user" : number === 3 ? "summarizer" : "agent",
    createdAt: `2026-11-2${Math.min(number, 8)}T10:0${number}:00.000Z`,
    anchorMessageId: anchor,
  };
}

/** The context reading, drawn by the markers shape of the same page. */
export const TOPIC_CONTEXT: TopicContextReadingView = Object.freeze({
  mode: "context",
  conversationId: "conv-release-planning",
  contextMessageCount: 42,
  markers: [
    marker(1, "Scope", "msg-0101"),
    marker(2, "Release preparation", "msg-0114"),
    marker(3, "Verification", "msg-0122"),
    marker(4, "Follow-ups", null),
  ],
});

/**
 * The agent-wide reading, with every caveat the shape can carry.
 *
 * The degradation notes are not decoration: the assembled list is one read per
 * conversation, and drawing it as a single engine answer would claim a wire the
 * engine does not have. One conversation is unreadable, which is why its markers
 * are missing from the rows.
 */
export const TOPIC_ALL: TopicAllReadingView = {
  mode: "all",
  agentId: "agent-aurora",
  markers: [
    { ...marker(1, "Scope", "msg-0101"), conversationId: "conv-release-planning" },
    { ...marker(2, "Release preparation", "msg-0114"), conversationId: "conv-release-planning" },
    { ...marker(1, "Notes index", "msg-0122"), conversationId: "conv-memory-notes" },
  ],
  degradation: {
    reasons: ["no-agent-wide-wire", "per-conversation-reads", "visibility-decided-by-host"],
    unreadableConversations: [
      {
        conversationId: "conv-archived",
        message: "The conversation is not readable by this agent.",
      },
    ],
    capped: false,
  },
};

/** A ready preview with long text and a byte budget that cut it. */
export const TOPIC_SHOW: TopicShowView = {
  target: {
    number: 2,
    title: "Release preparation for the desktop shell and the extension shell",
    author: "user",
    createdAt: "2026-11-22T10:02:00.000Z",
    evicted: false,
  },
  text: [
    "The release notes are written by hand, and the hand that writes them reads the",
    "changelog first. The entry has to say what a reader can now do, not which file",
    "changed: a sentence about a file is a sentence only the author can check.",
    "",
    "Every step below has an owner, and a step without an owner is a step that waits",
    "for whoever notices. That is the reason this list is short: a long checklist is",
    "a checklist nobody reads to the end.",
  ].join("\n"),
  completeText: [
    "The release notes are written by hand, and the hand that writes them reads the",
    "changelog first. The entry has to say what a reader can now do, not which file",
    "changed: a sentence about a file is a sentence only the author can check.",
    "",
    "Every step below has an owner, and a step without an owner is a step that waits",
    "for whoever notices. That is the reason this list is short: a long checklist is",
    "a checklist nobody reads to the end.",
    "",
    "The omitted part of this preview is here so the export path and the preview text",
    "are not the same string: a test that compares them cannot pass by accident.",
  ].join("\n"),
  bytes: 612,
  budgetBytes: 512,
  completeBytes: 780,
  truncated: true,
  messageCount: 9,
  shownMessageCount: 6,
  omittedMessageCount: 3,
};
