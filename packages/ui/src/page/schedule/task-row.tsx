/**
 * One scheduled task, as the schedule page draws it.
 *
 * The row is presentation plus two decisions, both about honesty:
 *
 * 1. **A control with no injected action is disabled and explained.** A button a
 *    host has not wired must not look pressable: it is `disabled`, its `title`
 *    and `aria-describedby` name the reason, and the reason is also drawn as text
 *    in the row so a reader who never hovers still finds it. That is why the row
 *    owns a note element even though it draws no other prose.
 * 2. **A state the page cannot support is never claimed.** The next run is drawn
 *    only from the engine's read-time projection; when the page holds no
 *    derivation it says "Next run unknown" instead of showing the previous value
 *    or a plausible time, and the read that answered it (a list or a get) is named
 *    beside it. A trigger shows "Run started" only for a confirmed answer, and
 *    otherwise draws one result-unknown status line with the run-log entry beside
 *    it: the trigger stays disabled, and the one line — not three paraphrases of
 *    it — is what points at the run records.
 *
 * The row holds no state of its own: the write in flight, the trigger outcome and
 * the action wiring all arrive as props, so the page's state machine stays in one
 * place and the row is cheap to test directly.
 */

import { useId, type ReactElement } from "react";

import { Button, Tag } from "../../components/index.js";
import type { TagTone } from "../../components/index.js";
import type { SchedulePageKey, SchedulePageTranslate } from "./copy.js";
import { scheduleLastRunStateOf } from "./last-run.js";
import type {
  SchedulePageActions,
  SchedulePageLastRunState,
  SchedulePageOperation,
  SchedulePagePermission,
  SchedulePageStatus,
  SchedulePageTask,
  SchedulePageTaskType,
  SchedulePageTriggerOutcome,
} from "./types.js";

/** The sentence for each task kind. */
const TYPE_KEYS = {
  prompt: "page.schedule.type.prompt",
  command: "page.schedule.type.command",
  dream: "page.schedule.type.dream",
} as const satisfies Record<SchedulePageTaskType, SchedulePageKey>;

/** The sentence for each lifecycle state. */
const STATUS_KEYS = {
  active: "page.schedule.status.active",
  paused: "page.schedule.status.paused",
  fired: "page.schedule.status.fired",
  missed: "page.schedule.status.missed",
  cancelled: "page.schedule.status.cancelled",
} as const satisfies Record<SchedulePageStatus, SchedulePageKey>;

/** The tag tone for each lifecycle state: an interrupted state is the loud one. */
const STATUS_TONES: Record<SchedulePageStatus, TagTone> = {
  active: "success",
  paused: "neutral",
  fired: "accent",
  missed: "danger",
  cancelled: "neutral",
};

/** The sentence for each permission tier. */
const PERMISSION_KEYS = {
  standard: "page.schedule.permission.standard",
  acceptEdits: "page.schedule.permission.acceptEdits",
  unrestricted: "page.schedule.permission.unrestricted",
} as const satisfies Record<SchedulePagePermission, SchedulePageKey>;

/** The sentence for each of the four last-run states a row may state. */
const LAST_RUN_KEYS = {
  success: "page.schedule.lastRun.success",
  failed: "page.schedule.lastRun.failed",
  skipped: "page.schedule.lastRun.skipped",
  none: "page.schedule.lastRun.none",
} as const satisfies Record<SchedulePageLastRunState, SchedulePageKey>;

/** Props of {@link ScheduleTaskRow}. */
export interface ScheduleTaskRowProps {
  /** The task this row draws. */
  readonly task: SchedulePageTask;
  /** The injected translator. */
  readonly t: SchedulePageTranslate;
  /** The injected port; the row only reads which actions are present. */
  readonly actions: SchedulePageActions;
  /** The write currently in flight for this task, if any. */
  readonly busy: SchedulePageOperation | null;
  /** What the last trigger of this task produced, if this row has triggered. */
  readonly outcome: SchedulePageTriggerOutcome | null;
  /** Start a run now. */
  readonly onTrigger: (task: SchedulePageTask) => void;
  /** Pause this task. */
  readonly onPause: (task: SchedulePageTask) => void;
  /** Resume this task. */
  readonly onResume: (task: SchedulePageTask) => void;
  /** Ask the page to confirm deleting this task. */
  readonly onDelete: (task: SchedulePageTask) => void;
  /** Ask the page to open the edit form for this task. */
  readonly onEdit: (task: SchedulePageTask) => void;
  /** Ask the host to show this task's run records. */
  readonly onRunLog: (task: SchedulePageTask) => void;
}

/**
 * The sentence naming a control for a specific task.
 *
 * A list of identical "Run now" buttons gives a screen reader no way to tell the
 * rows apart, so every control's accessible name carries the task's name.
 *
 * @param t the injected translator
 * @param key the control's own sentence
 * @param taskName the task the control belongs to
 * @returns the accessible name
 */
function named(t: SchedulePageTranslate, key: SchedulePageKey, taskName: string): string {
  return t("page.schedule.action.named", { action: t(key), name: taskName });
}

/**
 * Render one task row.
 *
 * @param props row props
 * @returns the row element
 */
export function ScheduleTaskRow({
  task,
  t,
  actions,
  busy,
  outcome,
  onTrigger,
  onPause,
  onResume,
  onDelete,
  onEdit,
  onRunLog,
}: ScheduleTaskRowProps): ReactElement {
  const noteId = useId();
  // The single status line an unknown run draws; the disabled trigger points at
  // it instead of repeating its own sentence in the notes region.
  const unknownId = useId();

  const triggerWired = actions.trigger !== undefined;
  const pauseWired = actions.pause !== undefined;
  const resumeWired = actions.resume !== undefined;
  const deleteWired = actions.delete !== undefined;
  const editWired = actions.update !== undefined;
  // The page settles an unknown trigger with its own run-history read when the
  // host wired one; otherwise the host's run-records entry is the way there.
  const runLogWired = actions.runs !== undefined || actions.openRunLog !== undefined;

  const blocked = outcome !== null && outcome.state === "unknown";
  const canPause = task.status === "active" || task.status === "missed";
  const canResume = task.status === "paused";
  const busySentence = busy === null ? null : t("page.schedule.note.busy");

  const notWired = (key: SchedulePageKey): string =>
    t("page.schedule.note.notWired", { action: t(key) });

  const triggerReason = triggerWired
    ? blocked
      ? t("page.schedule.trigger.blocked")
      : busySentence
    : notWired("page.schedule.action.trigger");
  const pauseReason = !canPause
    ? null
    : pauseWired
      ? busySentence
      : notWired("page.schedule.action.pause");
  const resumeReason = !canResume
    ? null
    : resumeWired
      ? busySentence
      : notWired("page.schedule.action.resume");
  const deleteReason = deleteWired ? busySentence : notWired("page.schedule.action.delete");
  const editReason = editWired ? busySentence : notWired("page.schedule.action.edit");
  const runLogReason = runLogWired ? null : notWired("page.schedule.action.runLog");

  // An unknown result is one status line. The trigger is disabled and its title
  // repeats that fact on hover, but the notes region does not draw a second
  // paraphrase of it: the status line is what a reader reads.
  const statusOwnsTriggerReason = blocked && triggerWired;

  // The reasons are drawn once in an element every disabled control points at, so
  // the explanation is reachable without a hover and without repeating it per
  // button. A control this row does not draw (the run-log entry before a result is
  // unknown) contributes no reason, and the trigger's own reason gives way to the
  // status line while an unknown result is on screen.
  const reasons = [
    statusOwnsTriggerReason ? null : triggerReason,
    pauseReason,
    resumeReason,
    editReason,
    deleteReason,
  ];
  const notes = [...new Set(blocked ? [...reasons, runLogReason] : reasons)].filter(
    (reason): reason is string => reason !== null,
  );

  const typeText = task.type === null ? t("page.schedule.type.unknown") : t(TYPE_KEYS[task.type]);
  const permissionText =
    task.permission === null
      ? t("page.schedule.permission.unknown")
      : t(PERMISSION_KEYS[task.permission]);
  const statusText =
    task.status === "paused" && task.pausedReason === "auto_failures"
      ? t("page.schedule.status.pausedAuto")
      : t(STATUS_KEYS[task.status]);
  const targetText =
    task.target === null
      ? t("page.schedule.target.unknown")
      : task.target.kind === "new"
        ? task.target.hidden
          ? t("page.schedule.target.hidden")
          : t("page.schedule.target.new")
        : t("page.schedule.target.existing", { id: task.target.conversationId });
  // Only a read-time value is drawn as a time. `not-in-receipt` is the page's own
  // admission that it holds no derivation, so it gets its own sentence rather
  // than the last value the engine reported. The instant is drawn exactly as the
  // engine reported it (ISO 8601): formatting it into a local clock would pick a
  // timezone the page was never told and quietly turn a moment into an opinion.
  // The read behind the value is named too: "when does it run next" is answered by
  // a list or a get, and a reader who wants to check the engine can tell which.
  const nextRunText =
    task.nextRun.state === "not-in-receipt"
      ? t("page.schedule.row.nextRunUnknown")
      : task.nextRun.at === null
        ? task.status === "paused"
          ? t("page.schedule.row.nextRunPaused")
          : t("page.schedule.row.nextRunNone")
        : t("page.schedule.row.nextRun", { when: task.nextRun.at });
  const nextRunSource =
    task.nextRun.state === "not-in-receipt"
      ? null
      : t(
          task.nextRun.readVia === "list"
            ? "page.schedule.nextRunSource.list"
            : "page.schedule.nextRunSource.get",
        );

  // The last result is stated in four words and never inferred from the status:
  // a task can be active after a failed run, and the row would then claim the
  // wrong thing. The engine's own reason or error is drawn beside a failure, so
  // "failed" is never a verdict with no way to see why. The timestamp is the
  // engine's ISO 8601 value, drawn as reported for the same reason the next run
  // is: the row holds no clock of its own.
  const lastRunState = scheduleLastRunStateOf(task.lastRun);
  const lastRunAt = task.lastRun?.at ?? null;
  const lastRunDetail = task.lastRun?.error ?? task.lastRun?.reason ?? null;
  const failedCount = task.lastRun?.failedCount ?? 0;

  return (
    <li
      className="hz-schedule__task"
      data-testid={`schedule-task-${task.id}`}
      aria-busy={busy === null ? undefined : true}
    >
      <div className="hz-schedule__head">
        <h2 className="hz-schedule__name">{task.name}</h2>
        <Tag text={statusText} tone={STATUS_TONES[task.status]} />
      </div>

      <p className="hz-schedule__expression">
        <code
          className="hz-schedule__cron"
          title={t("page.schedule.row.expression", { expression: task.cron })}
        >
          {task.cron}
        </code>
        <span
          className="hz-schedule__timezone"
          title={t("page.schedule.row.timezone", { zone: task.timezone })}
        >
          {task.timezone}
        </span>
      </p>

      <div className="hz-schedule__meta">
        <Tag text={typeText} />
        <Tag text={permissionText} />
        <span>{targetText}</span>
        <span className="hz-schedule__nextRun">{nextRunText}</span>
        {nextRunSource === null ? null : (
          <span className="hz-schedule__nextRunSource">{nextRunSource}</span>
        )}
      </div>

      <p
        className={`hz-schedule__lastRun hz-schedule__lastRun--${lastRunState}`}
        title={lastRunDetail ?? undefined}
      >
        <span>{t(LAST_RUN_KEYS[lastRunState])}</span>
        {lastRunAt === null ? null : (
          <span className="hz-schedule__lastRunAt">
            {t("page.schedule.lastRun.at", { when: lastRunAt })}
          </span>
        )}
        {lastRunState !== "failed" || lastRunDetail === null ? null : (
          <span className="hz-schedule__lastRunDetail">{lastRunDetail}</span>
        )}
        {failedCount === 0 ? null : (
          <span className="hz-schedule__lastRunFailures">
            {t("page.schedule.lastRun.failedCount", { count: failedCount })}
          </span>
        )}
      </p>

      <p className="hz-schedule__unattended">{t("page.schedule.unattended.note")}</p>

      <div className="hz-schedule__actions">
        <Button
          variant="secondary"
          size="sm"
          loading={busy === "trigger"}
          disabled={triggerReason !== null}
          title={triggerReason ?? undefined}
          aria-describedby={
            triggerReason === null ? undefined : statusOwnsTriggerReason ? unknownId : noteId
          }
          aria-label={named(t, "page.schedule.action.trigger", task.name)}
          onClick={() => {
            onTrigger(task);
          }}
        >
          {t("page.schedule.action.trigger")}
        </Button>

        {canPause ? (
          <Button
            variant="secondary"
            size="sm"
            loading={busy === "pause"}
            disabled={pauseReason !== null}
            title={pauseReason ?? undefined}
            aria-describedby={pauseReason === null ? undefined : noteId}
            aria-label={named(t, "page.schedule.action.pause", task.name)}
            onClick={() => {
              onPause(task);
            }}
          >
            {t("page.schedule.action.pause")}
          </Button>
        ) : null}

        {canResume ? (
          <Button
            variant="secondary"
            size="sm"
            loading={busy === "resume"}
            disabled={resumeReason !== null}
            title={resumeReason ?? undefined}
            aria-describedby={resumeReason === null ? undefined : noteId}
            aria-label={named(t, "page.schedule.action.resume", task.name)}
            onClick={() => {
              onResume(task);
            }}
          >
            {t("page.schedule.action.resume")}
          </Button>
        ) : null}

        <Button
          variant="secondary"
          size="sm"
          loading={busy === "update"}
          disabled={editReason !== null}
          title={editReason ?? undefined}
          aria-describedby={editReason === null ? undefined : noteId}
          aria-label={named(t, "page.schedule.action.edit", task.name)}
          onClick={() => {
            onEdit(task);
          }}
        >
          {t("page.schedule.action.edit")}
        </Button>

        <Button
          variant="danger"
          size="sm"
          loading={busy === "delete"}
          disabled={deleteReason !== null}
          title={deleteReason ?? undefined}
          aria-describedby={deleteReason === null ? undefined : noteId}
          aria-label={named(t, "page.schedule.action.delete", task.name)}
          onClick={() => {
            onDelete(task);
          }}
        >
          {t("page.schedule.action.delete")}
        </Button>

        {runLogWired && !blocked ? (
          <Button
            variant="ghost"
            size="sm"
            iconLeft="file"
            aria-label={named(t, "page.schedule.action.runLog", task.name)}
            onClick={() => {
              onRunLog(task);
            }}
          >
            {t("page.schedule.action.runLog")}
          </Button>
        ) : null}
      </div>

      {outcome === null ? null : outcome.state === "started" ? (
        <p className="hz-schedule__note" role="status">
          {t("page.schedule.trigger.started")}
          {outcome.runId === null
            ? null
            : ` ${t("page.schedule.trigger.runId", { id: outcome.runId })}`}
        </p>
      ) : (
        // One status line, and the run-records entry immediately beside it. The
        // hint sentence is part of that line rather than a paragraph of its own:
        // three consecutive paraphrases of "we do not know" is noise a reader has
        // to parse, and the control that settles it belongs next to the sentence
        // that says it is unsettled.
        <div className="hz-schedule__outcome">
          <p
            className="hz-schedule__note"
            id={unknownId}
            role="status"
            title={outcome.cause ?? undefined}
          >
            {t("page.schedule.trigger.unknown")} {t("page.schedule.trigger.unknownHint")}
          </p>
          <Button
            variant="ghost"
            size="sm"
            iconLeft="file"
            disabled={runLogReason !== null}
            title={runLogReason ?? undefined}
            aria-describedby={runLogReason === null ? undefined : noteId}
            aria-label={named(t, "page.schedule.action.runLog", task.name)}
            onClick={() => {
              onRunLog(task);
            }}
          >
            {t("page.schedule.action.runLog")}
          </Button>
        </div>
      )}

      {notes.length === 0 ? null : (
        <div className="hz-schedule__notes" id={noteId}>
          {notes.map((note) => (
            <p className="hz-schedule__note" key={note}>
              {note}
            </p>
          ))}
        </div>
      )}
    </li>
  );
}
