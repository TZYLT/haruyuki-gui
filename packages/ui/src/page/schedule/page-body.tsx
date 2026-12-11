/**
 * The schedule page's body: the list, the reads, and the writes that follow it.
 *
 * ## The states it draws
 *
 * initial, loading, ready (a list, possibly empty), failed (the read produced no
 * list). A write's refusal is drawn as a banner over the list, never as an empty
 * page: the tasks the reader already had stay on screen. An error relays the
 * engine's own sentence, because a paraphrase of a refusal is a second refusal
 * somebody made up.
 *
 * ## The next run is never invented
 *
 * The engine projects `next_run_at` while answering a list or a get, and a write
 * receipt never carries it. So the page draws the value only when it came from
 * such a read, says "next run unknown" when it holds no derivation, and after an
 * unreadable write downgrades the row to that sentence rather than leaving a
 * stale time on screen looking current.
 *
 * ## A trigger is not a submit that finishes the page
 *
 * Pressing "run now" starts one run. The rest of the page stays usable while the
 * engine answers (only that task's write controls wait), a second press while the
 * first is in flight never becomes a second run, and the page claims "started"
 * only for the answer the host marked as confirmed. Every other answer is drawn
 * as one "result unknown" status line with the run-log entry beside it, because a
 * repeated trigger is a second run and a timeout cannot tell the reader which
 * happened.
 *
 * ## Create and run history are reads of the same port
 *
 * The create form hands the host one typed `/schedule add` line and draws what
 * the host's grammar answers; the page never parses a flag and a refused line
 * never clears the draft. The run-history panel reads the engine's own log, which
 * is the only read that settles an ambiguous trigger. Both ports are optional: a
 * shell that wired neither draws the control disabled with its reason instead of
 * a control that fails when pressed.
 *
 * ## Reads do not reject
 *
 * Every injected action answers with a result union and may still throw; a throw
 * is contained and reported as an undelivered command, so one host mistake cannot
 * blank the page with an unhandled rejection.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import { Alert, Button, Dialog, EmptyState, ErrorState, Skeleton } from "../../components/index.js";
import type { AlertTone } from "../../components/index.js";
import { PageSurface } from "../PageSurface.js";
import { SCHEDULE_FAILURE_KEYS, schedulePageTranslateOf } from "./copy.js";
import type { SchedulePageTranslate, SchedulePageTranslateInput } from "./copy.js";
import { ScheduleCreateForm } from "./create-form.js";
import { ScheduleEditForm } from "./edit-form.js";
import { ScheduleRunHistoryPanel } from "./run-history.js";
import { ensureScheduleStyles } from "./styles.js";
import { ScheduleTaskRow } from "./task-row.js";
import type {
  SchedulePageActions,
  SchedulePageCreateAnswer,
  SchedulePageFailure,
  SchedulePageOperation,
  SchedulePageReadInput,
  SchedulePageResult,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "./types.js";

/** What an injected action that threw is reported as: it was never delivered. */
const THREW: SchedulePageFailure = {
  code: "unavailable",
  message: "the schedule action threw before it could answer",
  engineText: null,
};

/** One banner the page draws over the list. */
interface Notice {
  /** Severity; also the alert's ARIA role. */
  readonly tone: AlertTone;
  /** The translated sentence the page claims. */
  readonly text: string;
  /** Untrusted engine text or a technical detail, shown under the sentence. */
  readonly detail: string | null;
}

/** What the page currently knows about the list. */
type ReadState =
  | { readonly state: "initial" }
  | { readonly state: "loading" }
  | { readonly state: "ready"; readonly tasks: readonly SchedulePageTask[] }
  | { readonly state: "failed"; readonly failure: SchedulePageFailure };

/** What a read-back after a write produced. */
interface ReadbackOutcome {
  /** The task the engine now reports, or `null` when no read answered. */
  readonly task: SchedulePageTask | null;
  /** Why no task was read, when a read ran and failed. */
  readonly failure: SchedulePageFailure | null;
}

/** Props of {@link SchedulePageBody}. */
export interface SchedulePageBodyProps {
  /** The injected port: the only way this page reads or changes anything. */
  readonly actions: SchedulePageActions;
  /**
   * The injected translator: the shared catalogue's, or one built here.
   *
   * A catalogue that does not register this page's keys yet is tolerated: the
   * page falls back to its own English sentence for a key the catalogue rejects,
   * so an unmerged key costs a translation, never a blank label.
   */
  readonly t?: SchedulePageTranslateInput;
  /** Restrict every read to one agent or conversation. */
  readonly scope?: SchedulePageReadInput;
  /**
   * Read the list on mount. `false` keeps the page in its initial state and
   * offers the read as a button, which is what a host that mounts a page in the
   * background wants.
   */
  readonly autoLoad?: boolean;
  /**
   * One complete `/schedule add` line to show as the create form's example.
   *
   * Supplied by the host so the sample is the host's grammar and not a second
   * copy of the flag set inside the page; absent means no example is drawn.
   */
  readonly createExample?: string;
}

/**
 * Build the read input from the scope, leaving absent filters absent.
 *
 * @param scope the page's scope, when it has one
 * @returns the input to pass to the list action, or `undefined` for no filter
 */
function readInput(scope: SchedulePageReadInput | undefined): SchedulePageReadInput | undefined {
  if (scope?.agentId === undefined && scope?.conversationId === undefined) {
    return undefined;
  }

  return {
    ...(scope.agentId === undefined ? {} : { agentId: scope.agentId }),
    ...(scope.conversationId === undefined ? {} : { conversationId: scope.conversationId }),
  };
}

/**
 * Run one injected action and contain it if it throws.
 *
 * @param run the action call
 * @returns its answer, or an undelivered-command failure
 */
async function settle<T>(
  run: () => Promise<SchedulePageResult<T>>,
): Promise<SchedulePageResult<T>> {
  try {
    return await run();
  } catch {
    return { ok: false, error: THREW };
  }
}

/**
 * Turn a failure into the banner the page shows.
 *
 * @param failure the action's failure
 * @param t the injected translator
 * @returns the banner
 */
function failureNotice(failure: SchedulePageFailure, t: SchedulePageTranslate): Notice {
  return {
    tone: "danger",
    text: t(SCHEDULE_FAILURE_KEYS[failure.code]),
    detail: failure.engineText ?? failure.message,
  };
}

/**
 * The banner for a write whose read-back produced no task.
 *
 * The write was accepted; the page simply cannot confirm the state it changed, so
 * it says that instead of confirming the pause or the resume.
 *
 * @param failure why the read-back failed, when a read ran
 * @param warning the write receipt's advisory sentence, if it carried one
 * @param t the injected translator
 * @returns the banner
 */
function readbackNotice(
  failure: SchedulePageFailure | null,
  warning: string | null,
  t: SchedulePageTranslate,
): Notice {
  return {
    tone: "warning",
    text: t(failure === null ? "page.schedule.readback.missing" : "page.schedule.readback.failed"),
    detail: failure === null ? warning : (failure.engineText ?? failure.message),
  };
}

/**
 * Replace one task in a list, leaving the order and the other rows alone.
 *
 * @param tasks the current list
 * @param updated the row's new value
 * @returns the list with the row replaced, or the same shape unchanged
 */
function replaceTask(
  tasks: readonly SchedulePageTask[],
  updated: SchedulePageTask,
): readonly SchedulePageTask[] {
  return tasks.map((task) => (task.id === updated.id ? updated : task));
}

/**
 * Drop the remembered outcomes of tasks that are no longer listed.
 *
 * @param outcomes the remembered outcomes, by task id
 * @param tasks the list the read produced
 * @returns the outcomes that still name a listed task
 */
function pruneOutcomes(
  outcomes: Readonly<Record<string, SchedulePageTriggerOutcome>>,
  tasks: readonly SchedulePageTask[],
): Readonly<Record<string, SchedulePageTriggerOutcome>> {
  const ids = new Set(tasks.map((task) => task.id));
  const next: Record<string, SchedulePageTriggerOutcome> = {};

  for (const [id, outcome] of Object.entries(outcomes)) {
    if (ids.has(id)) {
      next[id] = outcome;
    }
  }

  return next;
}

/**
 * Render the schedule page.
 *
 * @param props page props
 * @returns the page element
 */
export function SchedulePageBody({
  actions,
  t: injectedT,
  scope,
  autoLoad = true,
  createExample,
}: SchedulePageBodyProps): ReactElement {
  ensureScheduleStyles();

  const t = useMemo<SchedulePageTranslate>(() => schedulePageTranslateOf(injectedT), [injectedT]);

  const [read, setRead] = useState<ReadState>(() =>
    autoLoad ? { state: "loading" } : { state: "initial" },
  );
  const [busy, setBusy] = useState<Readonly<Record<string, SchedulePageOperation>>>({});
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, SchedulePageTriggerOutcome>>>(
    {},
  );
  const [notice, setNotice] = useState<Notice | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [historyId, setHistoryId] = useState<string | null>(null);

  /**
   * The tasks with a write in flight.
   *
   * A ref, not the `busy` state: two clicks can be dispatched before React
   * re-renders, and the second one must not become a second run, a second pause or
   * a second delete. The state above mirrors this for the disabled attributes.
   */
  const inFlight = useRef(new Set<string>());

  /** The read generation; a slow earlier answer must not overwrite a later one. */
  const readGeneration = useRef(0);

  /**
   * Read the list.
   *
   * @returns when the answer has been applied or discarded as stale
   */
  const load = useCallback(async (): Promise<void> => {
    readGeneration.current += 1;
    const generation = readGeneration.current;
    setRead({ state: "loading" });

    const result = await settle(() => actions.list(readInput(scope)));

    if (readGeneration.current !== generation) {
      return;
    }

    if (result.ok) {
      setRead({ state: "ready", tasks: result.value });
      setOutcomes((previous) => pruneOutcomes(previous, result.value));
    } else {
      setRead({ state: "failed", failure: result.error });
    }
  }, [actions, scope]);

  /*
   * The mount read uses a ref, so the effect cannot loop when the host passes a
   * fresh `actions` object on every render. The read runs once per mount; a host
   * that wants a re-read asks for it with the refresh control, which is also the
   * explicit control a background page offers instead of loading on its own.
   */
  const loadRef = useRef(load);
  loadRef.current = load;
  const requested = useRef(false);

  useEffect(() => {
    if (!autoLoad || requested.current) {
      return;
    }

    requested.current = true;
    void loadRef.current();
  }, [autoLoad]);

  /**
   * Run one write, guarding that task against a second one.
   *
   * @param taskId the task the write targets
   * @param operation which write this is
   * @param run the write itself
   * @returns when the write and whatever follows it have finished
   */
  const runOperation = async (
    taskId: string,
    operation: SchedulePageOperation,
    run: () => Promise<void>,
  ): Promise<void> => {
    if (inFlight.current.has(taskId)) {
      return;
    }

    inFlight.current.add(taskId);
    setBusy((previous) => ({ ...previous, [taskId]: operation }));

    try {
      await run();
    } finally {
      inFlight.current.delete(taskId);
      setBusy((previous) => {
        const next = { ...previous };
        delete next[taskId];
        return next;
      });
    }
  };

  /**
   * Replace one row with the task a read produced.
   *
   * @param updated the task to show
   */
  const adoptTask = (updated: SchedulePageTask): void => {
    setRead((previous) =>
      previous.state === "ready"
        ? { state: "ready", tasks: replaceTask(previous.tasks, updated) }
        : previous,
    );
  };

  /**
   * Mark one row's next run as unknown, because the page holds no derivation.
   *
   * @param taskId the row to downgrade
   */
  const markNextRunUnknown = (taskId: string): void => {
    setRead((previous) =>
      previous.state === "ready"
        ? {
            state: "ready",
            tasks: previous.tasks.map((task) =>
              task.id === taskId ? { ...task, nextRun: { state: "not-in-receipt" } } : task,
            ),
          }
        : previous,
    );
  };

  /**
   * Read one task back after a write.
   *
   * A get is preferred, and a write receipt for pause, resume or trigger names one
   * as its `readback`; the page therefore performs exactly the read the receipt
   * asks for whenever the host wired a get. Without one, the receipt's own task is
   * the engine's answer and is used as the row; a receipt with no task leaves the
   * page unable to confirm anything, which the caller reports rather than claims.
   *
   * @param taskId the task to read
   * @param receipt the write's receipt, when it had one
   * @returns the task and, when a read ran and failed, its failure
   */
  const readBack = async (
    taskId: string,
    receipt: SchedulePageWriteReceipt | null,
  ): Promise<ReadbackOutcome> => {
    const get = actions.get;

    if (get !== undefined) {
      const result = await settle(() => get(taskId));

      if (!result.ok) {
        return { task: null, failure: result.error };
      }

      // A read that names another task answered a different question; treating it
      // as this row's state would show one task's data under another's name.
      return { task: result.value.id === taskId ? result.value : null, failure: null };
    }

    if (receipt !== null && receipt.task !== null && receipt.task.id === taskId) {
      return { task: receipt.task, failure: null };
    }

    return { task: null, failure: null };
  };

  /**
   * Start one run now.
   *
   * @param task the row that was pressed
   */
  const trigger = (task: SchedulePageTask): void => {
    const run = actions.trigger;

    if (run === undefined) {
      return;
    }

    void runOperation(task.id, "trigger", async () => {
      const result = await settle(() => run(task.id));

      if (!result.ok) {
        setNotice(failureNotice(result.error, t));
        return;
      }

      const outcome = result.value;
      setOutcomes((previous) => ({ ...previous, [task.id]: outcome }));

      if (outcome.state === "unknown") {
        // Deliberately no page banner and no read-back: the row draws one
        // result-unknown status line with the run-records entry beside it, a get
        // cannot say whether the run started, and only the run log settles it. The
        // row keeps the outcome, so the trigger stays disabled until the page is
        // mounted again.
        return;
      }

      const readback = await readBack(task.id, null);

      if (readback.task !== null) {
        adoptTask(readback.task);
      } else {
        markNextRunUnknown(task.id);
      }
    });
  };

  /**
   * Pause one task, then read it back.
   *
   * @param task the row that was pressed
   */
  const pause = (task: SchedulePageTask): void => {
    const run = actions.pause;

    if (run === undefined) {
      return;
    }

    void runOperation(task.id, "pause", async () => {
      const result = await settle(() => run(task.id));

      if (!result.ok) {
        setNotice(failureNotice(result.error, t));
        return;
      }

      const readback = await readBack(task.id, result.value);

      if (readback.task !== null) {
        adoptTask(readback.task);
        setNotice({
          tone: "success",
          text: t("page.schedule.pause.done", { name: task.name }),
          detail: result.value.warning,
        });
        return;
      }

      markNextRunUnknown(task.id);
      setNotice(readbackNotice(readback.failure, result.value.warning, t));
    });
  };

  /**
   * Resume one task, then read it back.
   *
   * @param task the row that was pressed
   */
  const resume = (task: SchedulePageTask): void => {
    const run = actions.resume;

    if (run === undefined) {
      return;
    }

    void runOperation(task.id, "resume", async () => {
      const result = await settle(() => run(task.id));

      if (!result.ok) {
        setNotice(failureNotice(result.error, t));
        return;
      }

      const readback = await readBack(task.id, result.value);

      if (readback.task !== null) {
        adoptTask(readback.task);
        setNotice({
          tone: "success",
          text: t("page.schedule.resume.done", { name: task.name }),
          detail: result.value.warning,
        });
        return;
      }

      markNextRunUnknown(task.id);
      setNotice(readbackNotice(readback.failure, result.value.warning, t));
    });
  };

  /**
   * Open the delete confirmation for one task.
   *
   * @param task the row that was pressed
   */
  const requestDelete = (task: SchedulePageTask): void => {
    setConfirmId(task.id);
  };

  /**
   * Open the run records for one task.
   *
   * A host that wired its own run-records entry gets that entry: it may be a
   * whole page, and replacing it with this panel would be the page deciding
   * after the fact. Without one, the page draws the runs it can read itself --
   * which is what settles an `unknown` trigger with the engine's own entries. A
   * host that wired neither draws the control disabled with the reason.
   *
   * @param task the row whose runs are asked for
   */
  const openRunLog = (task: SchedulePageTask): void => {
    if (actions.openRunLog !== undefined) {
      actions.openRunLog(task.id);
      return;
    }

    if (actions.runs !== undefined) {
      setHistoryId(task.id);
    }
  };

  /**
   * Draw the create form's success and re-read the list.
   *
   * A receipt that carried the task proves which one was created; a receipt
   * without one does not, and the page says so instead of looking the task up by
   * name -- two tasks may share a name, and picking one of them would be a guess.
   * Either way the list is re-read, so the row the reader sees next is the
   * engine's answer rather than a copy this page assembled.
   *
   * @param answer the create answer the host confirmed
   */
  const created = (
    answer: Extract<SchedulePageCreateAnswer, { readonly state: "created" }>,
  ): void => {
    setCreating(false);

    const name = answer.name;

    setNotice(
      name === null
        ? {
            tone: "warning",
            text: t("page.schedule.create.unconfirmed"),
            detail: answer.receipt.warning,
          }
        : {
            tone: "success",
            text: t("page.schedule.create.done", { name }),
            detail: answer.receipt.warning,
          },
    );

    if (answer.receipt.task !== null) {
      adoptTask(answer.receipt.task);
    }

    void load();
  };

  /**
   * Open the edit form for one task.
   *
   * The form is drawn from the row the page currently shows; the page does not
   * read the task again first, because the row is what the reader decided to
   * change.
   *
   * @param task the row that was pressed
   */
  const requestEdit = (task: SchedulePageTask): void => {
    setEditingId(task.id);
  };

  /**
   * Apply one saved edit.
   *
   * A write receipt cannot answer what the task runs next, so the page reads the
   * task back with the get the receipt names and then re-reads the whole list:
   * the row the reader sees afterwards is the engine's answer, and the list is
   * refreshed even when the read-back failed, because the write was accepted.
   *
   * @param task the task that was edited
   * @param receipt the write the host confirmed
   */
  const savedEdit = (task: SchedulePageTask, receipt: SchedulePageWriteReceipt): void => {
    setEditingId(null);
    setNotice({
      tone: "success",
      text: t("page.schedule.edit.done", { name: task.name }),
      detail: receipt.warning,
    });

    void (async (): Promise<void> => {
      const readback = await readBack(task.id, receipt);

      if (readback.task !== null) adoptTask(readback.task);

      await load();
    })();
  };

  const historyTask =
    read.state === "ready" && historyId !== null
      ? (read.tasks.find((task) => task.id === historyId) ?? null)
      : null;

  const confirming =
    read.state === "ready" && confirmId !== null
      ? (read.tasks.find((task) => task.id === confirmId) ?? null)
      : null;
  const confirmingBusy = confirming === null ? null : (busy[confirming.id] ?? null);

  const editingTask =
    read.state === "ready" && editingId !== null
      ? (read.tasks.find((task) => task.id === editingId) ?? null)
      : null;

  /**
   * Confirm the open delete.
   *
   * The in-flight guard is what keeps a second confirmation from becoming a
   * second delete; a delete of something already gone still removes the row,
   * because the engine's `found: false` says the row is stale, not that the user
   * did something wrong.
   */
  const confirmDelete = (): void => {
    const task = confirming;
    const run = actions.delete;

    if (task === null || run === undefined) {
      return;
    }

    void runOperation(task.id, "delete", async () => {
      const result = await settle(() => run(task.id));

      if (!result.ok) {
        setConfirmId(null);
        setNotice(failureNotice(result.error, t));
        return;
      }

      setConfirmId(null);
      setRead((previous) =>
        previous.state === "ready"
          ? {
              state: "ready",
              tasks: previous.tasks.filter((row) => row.id !== task.id),
            }
          : previous,
      );
      setOutcomes((previous) => {
        const next = { ...previous };
        delete next[task.id];
        return next;
      });
      setNotice(
        result.value.found
          ? {
              tone: "success",
              text: t("page.schedule.delete.done", { name: task.name }),
              detail: null,
            }
          : {
              tone: "warning",
              text: t("page.schedule.delete.gone", { name: task.name }),
              detail: null,
            },
      );
    });
  };

  const tasks = read.state === "ready" ? read.tasks : [];

  return (
    <PageSurface
      title={t("page.schedule.title")}
      scroll="surface"
      toolbar={
        <div className="hz-schedule__toolbar">
          <Button
            variant="secondary"
            size="sm"
            iconLeft="add"
            disabled={actions.create === undefined}
            title={
              actions.create === undefined
                ? t("page.schedule.note.notWired", { action: t("page.schedule.action.create") })
                : undefined
            }
            onClick={() => {
              setCreating(true);
            }}
          >
            {t("page.schedule.action.create")}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            iconLeft="refresh"
            loading={read.state === "loading"}
            onClick={() => {
              void load();
            }}
          >
            {t("page.schedule.action.refresh")}
          </Button>
        </div>
      }
    >
      <div className="hz-schedule">
        {notice === null ? null : notice.detail === null ? (
          <Alert tone={notice.tone}>{notice.text}</Alert>
        ) : (
          <Alert tone={notice.tone} title={notice.text}>
            {notice.detail}
          </Alert>
        )}

        {read.state === "initial" ? (
          <EmptyState
            icon="calendar"
            title={t("page.schedule.initial")}
            action={
              <Button
                variant="secondary"
                onClick={() => {
                  void load();
                }}
              >
                {t("page.schedule.action.load")}
              </Button>
            }
          />
        ) : null}

        {read.state === "loading" ? (
          <div className="hz-schedule__loading" role="status">
            <p className="hz-schedule__notice">{t("page.schedule.loading")}</p>
            <Skeleton height={72} count={3} />
          </div>
        ) : null}

        {read.state === "failed" ? (
          <ErrorState
            title={t("page.schedule.error.title")}
            detail={read.failure.engineText ?? read.failure.message}
            onRetry={() => {
              void load();
            }}
          />
        ) : null}

        {read.state === "ready" && tasks.length === 0 ? (
          <EmptyState
            icon="calendar"
            title={t("page.schedule.empty.title")}
            description={t("page.schedule.empty.hint")}
          />
        ) : null}

        {read.state === "ready" && tasks.length > 0 ? (
          <ul className="hz-schedule__list" aria-label={t("page.schedule.list.label")}>
            {tasks.map((task) => (
              <ScheduleTaskRow
                key={task.id}
                task={task}
                t={t}
                actions={actions}
                busy={busy[task.id] ?? null}
                outcome={outcomes[task.id] ?? null}
                onTrigger={trigger}
                onPause={pause}
                onResume={resume}
                onDelete={requestDelete}
                onEdit={requestEdit}
                onRunLog={openRunLog}
              />
            ))}
          </ul>
        ) : null}

        <Dialog
          open={confirming !== null}
          onOpenChange={(open) => {
            if (!open) {
              setConfirmId(null);
            }
          }}
          title={
            confirming === null ? "" : t("page.schedule.delete.title", { name: confirming.name })
          }
          footer={
            <>
              <Button
                variant="secondary"
                disabled={confirmingBusy === "delete"}
                onClick={() => {
                  setConfirmId(null);
                }}
              >
                {t("page.schedule.action.cancel")}
              </Button>
              <Button
                variant="danger"
                loading={confirmingBusy === "delete"}
                onClick={confirmDelete}
              >
                {t("page.schedule.action.confirmDelete")}
              </Button>
            </>
          }
        >
          <p className="hz-schedule__notice">{t("page.schedule.delete.body")}</p>
        </Dialog>

        {creating && actions.create !== undefined ? (
          <ScheduleCreateForm
            t={t}
            create={actions.create}
            onCreated={created}
            onCancel={() => {
              setCreating(false);
            }}
            {...(createExample === undefined ? {} : { example: createExample })}
          />
        ) : null}

        {editingTask !== null && actions.update !== undefined ? (
          <ScheduleEditForm
            key={editingTask.id}
            t={t}
            task={editingTask}
            update={actions.update}
            onSaved={(receipt) => {
              savedEdit(editingTask, receipt);
            }}
            onCancel={() => {
              setEditingId(null);
            }}
          />
        ) : null}

        {historyTask !== null && actions.runs !== undefined ? (
          <ScheduleRunHistoryPanel
            task={historyTask}
            t={t}
            runs={actions.runs}
            {...(actions.openRun === undefined ? {} : { openRun: actions.openRun })}
            onClose={() => {
              setHistoryId(null);
            }}
          />
        ) : null}
      </div>
    </PageSurface>
  );
}
