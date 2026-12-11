/**
 * One task's run history, as the schedule page draws it.
 *
 * ## Why this is a read of its own
 *
 * A trigger answers with a receipt, not with a run: the engine starts the run and
 * records it in a separate log. So the page can never prove a run from the
 * trigger's answer, and a trigger whose transport outcome was ambiguous says
 * "result unknown" and points here. This panel is that read made visible: the
 * engine's own entries, paged by the engine's own offset and `hasMore`, with
 * nothing inferred between them.
 *
 * ## What it refuses to invent
 *
 * - An entry whose outcome the engine did not report draws "outcome unknown"
 *   rather than the previous entry's outcome or a success.
 * - A page never claims the log ended: `hasMore`/`nextOffset` decide whether an
 *   "older runs" control exists, and the range sentence names what is on screen.
 * - The timestamp is drawn as ISO 8601 in UTC. Formatting it into a local clock
 *   would pick a zone the panel was never told, which is exactly the guess the
 *   page's next-run column refuses to make.
 *
 * ## Paused after failures
 *
 * The engine pauses a task itself after repeated failures and reports the reason
 * on the task. The panel draws that sentence above the entries when it is the
 * reason, because "paused" next to a list of failed runs is the fact the reader
 * needs, and a page that only showed the tag would hide who paused it.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";

import {
  Alert,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Skeleton,
  Tag,
} from "../../components/index.js";
import type { TagTone } from "../../components/index.js";
import { SCHEDULE_FAILURE_KEYS } from "./copy.js";
import type { SchedulePageKey, SchedulePageTranslate } from "./copy.js";
import type {
  SchedulePageActions,
  SchedulePageFailure,
  SchedulePageResult,
  SchedulePageRunEntry,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOutcome,
  SchedulePageRunPage,
  SchedulePageTask,
} from "./types.js";

/** How many entries one page asks for. The engine accepts `1..200`. */
const PAGE_SIZE = 20;

/** The sentence for each terminal outcome the engine records. */
const OUTCOME_KEYS = {
  success: "page.schedule.outcome.success",
  failed: "page.schedule.outcome.failed",
  skipped: "page.schedule.outcome.skipped",
  timeout: "page.schedule.outcome.timeout",
  cancelled: "page.schedule.outcome.cancelled",
} as const satisfies Record<SchedulePageRunOutcome, SchedulePageKey>;

/** The tag tone for each terminal outcome: a failed or timed-out run is loud. */
const OUTCOME_TONES: Record<SchedulePageRunOutcome, TagTone> = {
  success: "success",
  failed: "danger",
  skipped: "neutral",
  timeout: "danger",
  cancelled: "neutral",
};

/** The sentence for a legacy finish status, drawn when no outcome was reported. */
const STATUS_KEYS = {
  ok: "page.schedule.runStatus.ok",
  error: "page.schedule.runStatus.error",
  skipped: "page.schedule.runStatus.skipped",
} as const satisfies Record<NonNullable<SchedulePageRunEntry["status"]>, SchedulePageKey>;

/** The tag tone for a legacy finish status. */
const STATUS_TONES: Record<NonNullable<SchedulePageRunEntry["status"]>, TagTone> = {
  ok: "success",
  error: "danger",
  skipped: "neutral",
};

/** What the panel currently knows about the log. */
type RunState =
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly page: SchedulePageRunPage }
  | { readonly state: "failed"; readonly failure: SchedulePageFailure };

/** What an injected read that threw is reported as: it was never delivered. */
const THREW: SchedulePageFailure = {
  code: "unavailable",
  message: "the run-history read threw before it could answer",
  engineText: null,
};

/** Props of {@link ScheduleRunHistoryPanel}. */
export interface ScheduleRunHistoryPanelProps {
  /** The task whose log is drawn. */
  readonly task: SchedulePageTask;
  /** The injected translator. */
  readonly t: SchedulePageTranslate;
  /** The injected run-history read. */
  readonly runs: NonNullable<SchedulePageActions["runs"]>;
  /** The injected transcript open, when this shell can reach one. */
  readonly openRun?: NonNullable<SchedulePageActions["openRun"]>;
  /** Close the panel. */
  readonly onClose: () => void;
}

/** What the panel currently knows about one entry's open request. */
type RunOpenState =
  | { readonly kind: "idle" }
  | { readonly kind: "opening"; readonly key: string }
  | { readonly kind: "opened"; readonly key: string; readonly readOnly: boolean }
  | { readonly kind: "failed"; readonly key: string; readonly message: string };

/** The failure an open that threw is reported as: it was never delivered. */
const OPEN_THREW = "The open request was not delivered.";

/**
 * Draw one timestamp as the engine recorded it.
 *
 * @param ts epoch milliseconds
 * @returns the ISO 8601 UTC instant, or the raw value when the clock cannot name it
 */
function isoOf(ts: number): string {
  const date = new Date(ts);

  return Number.isNaN(date.getTime()) ? String(ts) : date.toISOString();
}

/**
 * The tag text and tone of one entry.
 *
 * The terminal outcome wins over the legacy finish status because it is the
 * authoritative record; an entry that reports neither is "outcome unknown".
 *
 * @param entry one run-log entry
 * @param t the injected translator
 * @returns the tag's text and tone
 */
function outcomeTagOf(
  entry: SchedulePageRunEntry,
  t: SchedulePageTranslate,
): { readonly text: string; readonly tone: TagTone } {
  if (entry.runOutcome !== null) {
    return {
      text: t(OUTCOME_KEYS[entry.runOutcome]),
      tone: OUTCOME_TONES[entry.runOutcome],
    };
  }

  if (entry.status !== null) {
    return { text: t(STATUS_KEYS[entry.status]), tone: STATUS_TONES[entry.status] };
  }

  return { text: t("page.schedule.runs.outcomeUnknown"), tone: "neutral" };
}

/**
 * The engine's own explanation of one entry, verbatim.
 *
 * @param entry one run-log entry
 * @returns the sentence to draw, or `null` when the engine wrote none
 */
function reasonOf(entry: SchedulePageRunEntry): string | null {
  return entry.error ?? entry.reason ?? entry.summary;
}

/**
 * Read one run history and page through it.
 *
 * @param props the task, the translator and the read
 * @returns the panel
 */
export function ScheduleRunHistoryPanel({
  task,
  t,
  runs,
  openRun,
  onClose,
}: ScheduleRunHistoryPanelProps): ReactElement {
  const [offset, setOffset] = useState(0);
  const [read, setRead] = useState<RunState>({ state: "loading" });
  const [openState, setOpenState] = useState<RunOpenState>({ kind: "idle" });

  /** The read generation; a slow earlier page must not overwrite a later one. */
  const generation = useRef(0);

  /**
   * Read the page at one offset.
   *
   * @param at the offset to ask for
   */
  const load = useCallback(
    async (at: number): Promise<void> => {
      generation.current += 1;
      const current = generation.current;
      setRead({ state: "loading" });

      let result: SchedulePageResult<SchedulePageRunPage>;

      try {
        result = await runs(task.id, { limit: PAGE_SIZE, offset: at });
      } catch {
        result = { ok: false, error: THREW };
      }

      if (generation.current !== current) {
        return;
      }

      setRead(
        result.ok
          ? { state: "ready", page: result.value }
          : { state: "failed", failure: result.error },
      );
    },
    [runs, task.id],
  );

  useEffect(() => {
    void load(offset);
  }, [load, offset]);

  /**
   * Open one entry's transcript through the host's verb.
   *
   * Only an entry that names a conversation can be opened, and only a host that
   * injected the verb can open one; the control is absent in every other case,
   * and the host's own sentence is drawn when the open fails.
   *
   * @param entry the run-log entry
   * @param key the entry's key in the list
   */
  const openEntry = useCallback(
    async (entry: SchedulePageRunEntry, key: string): Promise<void> => {
      if (openRun === undefined || entry.conversationId === null) return;

      setOpenState({ kind: "opening", key });

      let result: SchedulePageResult<SchedulePageRunOpenOutcome>;

      try {
        result = await openRun({
          conversationId: entry.conversationId,
          agentId: entry.agentId,
          runId: entry.runId,
        });
      } catch {
        result = {
          ok: false,
          error: { code: "unavailable", message: OPEN_THREW, engineText: null },
        };
      }

      setOpenState(
        result.ok
          ? { kind: "opened", key, readOnly: result.value.readOnly }
          : { kind: "failed", key, message: result.error.engineText ?? result.error.message },
      );
    },
    [openRun],
  );

  const page = read.state === "ready" ? read.page : null;
  const from = page === null || page.entries.length === 0 ? 0 : page.offset + 1;
  const to = page === null ? 0 : page.offset + page.entries.length;
  const olderOffset = page === null ? null : page.nextOffset;
  const canGoNewer = offset > 0;
  const canGoOlder = page !== null && page.hasMore && olderOffset !== null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      title={t("page.schedule.runs.title", { name: task.name })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("page.schedule.action.close")}
          </Button>
          <Button
            variant="secondary"
            disabled={!canGoNewer}
            onClick={() => {
              setOffset(Math.max(0, offset - PAGE_SIZE));
            }}
          >
            {t("page.schedule.runs.newer")}
          </Button>
          <Button
            variant="secondary"
            disabled={!canGoOlder}
            onClick={() => {
              if (olderOffset !== null) {
                setOffset(olderOffset);
              }
            }}
          >
            {t("page.schedule.runs.older")}
          </Button>
        </>
      }
    >
      <div className="hz-schedule__runs">
        {task.pausedReason === "auto_failures" ? (
          <Alert tone="warning">{t("page.schedule.runs.paused")}</Alert>
        ) : null}

        {read.state === "loading" ? (
          <div className="hz-schedule__loading" role="status">
            <p className="hz-schedule__notice">{t("page.schedule.runs.loading")}</p>
            <Skeleton height={40} count={3} />
          </div>
        ) : null}

        {read.state === "failed" ? (
          <ErrorState
            title={t(SCHEDULE_FAILURE_KEYS[read.failure.code])}
            detail={read.failure.engineText ?? read.failure.message}
            onRetry={() => {
              void load(offset);
            }}
          />
        ) : null}

        {page !== null && page.entries.length === 0 ? (
          <EmptyState icon="calendar" title={t("page.schedule.runs.empty")} />
        ) : null}

        {page !== null && page.entries.length > 0 ? (
          <>
            <p className="hz-schedule__notice hz-schedule__runsMeta">
              {t("page.schedule.runs.range", { from, to, total: page.total })}{" "}
              {t("page.schedule.runs.total", { total: page.total })}{" "}
              {t("page.schedule.runs.timeHint")}
            </p>

            <ul
              className="hz-schedule__runsList"
              aria-label={t("page.schedule.runs.title", { name: task.name })}
            >
              {page.entries.map((entry, index) => {
                const tag = outcomeTagOf(entry, t);
                const reason = reasonOf(entry);
                const key = `${String(entry.ts)}-${String(index)}`;
                const opening = openState.kind === "opening" && openState.key === key;

                return (
                  <li className="hz-schedule__run" key={key} data-testid="schedule-run-entry">
                    <div className="hz-schedule__runHead">
                      <time className="hz-schedule__runTime" dateTime={isoOf(entry.ts)}>
                        {isoOf(entry.ts)}
                      </time>
                      <Tag text={tag.text} tone={tag.tone} />
                      {entry.runId === null ? null : (
                        <span className="hz-schedule__runId">
                          {t("page.schedule.trigger.runId", { id: entry.runId })}
                        </span>
                      )}
                    </div>

                    {reason === null ? null : (
                      <p className="hz-schedule__notice hz-schedule__runReason">{reason}</p>
                    )}

                    {entry.durationMs === null ? null : (
                      <p className="hz-schedule__notice">
                        {t("page.schedule.runs.duration", { ms: entry.durationMs })}
                      </p>
                    )}

                    {openRun === undefined || entry.conversationId === null ? null : (
                      <div className="hz-schedule__runActions">
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={opening}
                          disabled={opening}
                          onClick={() => {
                            void openEntry(entry, key);
                          }}
                          data-testid="schedule-run-open"
                        >
                          {t("page.schedule.action.openRun")}
                        </Button>
                      </div>
                    )}

                    {openState.kind !== "idle" &&
                    openState.kind !== "opening" &&
                    openState.key === key ? (
                      <p className="hz-schedule__notice" data-testid="schedule-run-open-notice">
                        {openState.kind === "opened"
                          ? [
                              t("page.schedule.runs.openSucceeded"),
                              openState.readOnly ? t("page.schedule.runs.openReadOnly") : "",
                            ]
                              .filter((line) => line !== "")
                              .join(" ")
                          : `${t("page.schedule.runs.openFailed")} ${openState.message}`}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
