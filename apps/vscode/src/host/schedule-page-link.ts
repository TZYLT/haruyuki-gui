/**
 * The schedule page's host half, as this shell builds it.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/schedule` draws a list, a run history
 * and five verbs through one injected port. This module is the host that port
 * reaches inside a panel document: it reads one `schedule.page.request` frame,
 * runs the shared schedule data plane over the panel's command route, and posts
 * one answer under the request's own id.
 *
 * It owns four decisions the shared body cannot make for itself: which pair the
 * operation is attributed to, whether a task the document addressed is one that
 * pair owns, when a write may be called applied, and which answers are void
 * because the panel moved while they were out.
 *
 * ## Why the binding is read here, never from the frame
 *
 * A document names an action and, for five of them, a task id. It never names an
 * agent or a conversation: both come from the pair the host confirmed for this
 * panel, which is the same pair the command path trusts. A panel with no
 * confirmed pair is answered with the host's own sentence and sends nothing --
 * an empty listing would tell a reader "you have nothing scheduled", which is a
 * claim about an engine this panel cannot reach, and the same page is where a
 * reader would create or delete a task.
 *
 * ## Why an item-addressed operation proves ownership first
 *
 * The schedule wires address most operations by task id and let the engine
 * resolve the owner. A document holds task ids it was shown, but nothing stops a
 * stale or forged frame from naming another agent's task, so every operation that
 * names one reads it through the same verified pair before it leaves. Delete is
 * the asymmetry: its receipt carries `found`, so an absent task is answered
 * `found: false` without a send, which is the only way a guessed id cannot
 * remove another agent's task.
 *
 * ## Why every write is read back before it is called applied
 *
 * The engine projects `next_run_at` only while answering a list or a get, so a
 * write receipt cannot say when the task runs next. The host therefore reads the
 * task back over the same source after a pause, resume or trigger, and after a
 * create it reads the task the receipt named. An answer then carries the engine's
 * post-write state rather than the receipt's shape, and a read that does not
 * confirm the write is reported as unconfirmed instead of as applied:
 *
 * - a create whose task cannot be read back is answered `created` with `task:
 *   null`, which the page draws as "created, not confirmed" -- never a row this
 *   host assembled;
 * - a delete is answered `found: true` only once a get reports the task gone; a
 *   task the engine still reports is a failure, not a deletion;
 * - a trigger keeps the engine's own `started` acknowledgement, and a read-back
 *   that fails is logged rather than turned into a state the engine did not
 *   report. No run id is ever invented.
 *
 * ## Why a late answer is dropped
 *
 * A re-bind or a re-pin can arrive while an operation is out. That answer belongs
 * to the panel the reader left, so it is dropped rather than painted under the new
 * pair, and the new pair is announced so the page reads again. The document's own
 * pending map settles the calls nobody answered; this module never sends them a
 * second time.
 *
 * ## Why the send happens once
 *
 * A trigger is one run: a retry is a second run, so nothing here retries. Every
 * path answers exactly one message, including a malformed frame and a missing
 * binding, because a page that asked and heard nothing cannot tell "still
 * working" from "there is no engine".
 */

import type { CommandCall, CommandReply, ScheduleActions, ScheduleTaskView } from "@haruyuki/core";
import type {
  SchedulePageCreateAnswer,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageResult,
  SchedulePageRunQuery,
  SchedulePageTriggerOutcome,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import {
  SCHEDULE_PAGE_ANSWER_KIND,
  SCHEDULE_PAGE_BINDING_KIND,
  SCHEDULE_PAGE_CREATED_KIND,
  readSchedulePageRequest,
  type SchedulePageAnswer,
  type SchedulePageAnswerValue,
  type SchedulePageBindingStamp,
  type SchedulePageRead,
} from "./schedule-page-messages.js";
import {
  createSchedulePlane,
  hostFailure,
  pageCreateFailureOf,
  pageCreateInvalidOf,
  pageCreatedOf,
  pageDeleteReceiptOf,
  pageFailureOf,
  pageRunPageOf,
  pageTaskOf,
  pageTriggerOutcomeOf,
  pageUpdateInputOf,
  pageWriteReceiptOf,
  parseCreateLine,
} from "./schedule-page-port.js";
import { createScheduleRunOpen, type ScheduleRunOpenPorts } from "./schedule-run-open.js";

/* ------------------------------------------------------------------------- */
/* What the page link supplies                                               */
/* ------------------------------------------------------------------------- */

/** What one schedule page link is built from. */
export interface SchedulePageLinkDeps {
  /** Post one answer to this panel's document. */
  readonly post: (message: unknown) => void;
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /**
   * Observe the conversation feed's settlements, when this page has one.
   *
   * The page reads as soon as its document appears, which can be before the
   * engine has named a conversation. The feed tells this link when that answer
   * settles, so the page can be told there is now something to read.
   */
  readonly onBindingChange?: (listener: () => void) => () => void;
  /**
   * Feed one successful listing to the notification half, when this build has
   * one.
   *
   * The schedule page reads its listing on demand and nothing polls it, so a
   * run that failed or was skipped is only ever noticed by a reader who opens
   * the page. The listing that just completed is handed over as the engine
   * reported it, so the notification half compares rows rather than re-reading
   * anything. Absent means this build raises no notices for schedule runs.
   */
  readonly observe?: (tasks: readonly ScheduleTaskView[]) => void;
  /** The destinations and the window's shown agent, when this build opens runs. */
  readonly openRun?: ScheduleRunOpenPorts;
  /** Diagnostic sink: codes only, never a task id, a body or a binding. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one schedule page needs, with the panel's lifetime. */
export interface SchedulePageLink {
  /** Take one raw message from the document. */
  receive(raw: unknown): void;
  /** State the pair the host has now, or that it has none. */
  publishBinding(): void;
  /** Stop listening and stop answering. Idempotent. */
  dispose(): void;
}

/* ------------------------------------------------------------------------- */
/* The host's sentences                                                      */
/* ------------------------------------------------------------------------- */

/** A read that arrived before the panel had a confirmed conversation. */
const NO_BINDING_READ = "The schedule has no confirmed conversation to read.";

/** A write that arrived before the panel had a confirmed conversation. */
const NO_BINDING_WRITE = "The schedule has no confirmed conversation to write to.";

/** A frame whose request id was readable but whose action named nothing usable. */
const UNREADABLE_REQUEST = "The schedule request could not be read.";

/** A listing whose rows included a task the panel's agent does not own. */
const FOREIGN_LISTING = "The engine answered with a task this conversation's agent does not own.";

/** A task the panel's pair does not own, addressed by an item operation. */
const FOREIGN_TASK = "That scheduled task belongs to another agent.";

/** A task the engine does not have. */
const MISSING_TASK = "The engine reports no scheduled task with that id.";

/** A delete that the engine's own read still reports as present. */
const STILL_PRESENT = "The engine still reports the task after the delete, so nothing was removed.";

/** The sentence for a delete whose outcome a re-read could not settle. */
const DELETE_UNCONFIRMED =
  "The delete was sent, but the engine could not be re-read to confirm it.";

/** The sentence for an edit whose frame does not describe an update input. */
const UNREADABLE_UPDATE = "The edit could not be read as an update of one scheduled task.";

/** An open of a recorded run that arrived in a build with no such verb. */
const NO_RUN_OPEN = "This build cannot open a recorded run.";

/* ------------------------------------------------------------------------- */
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

/** One item-addressed operation the data plane can run. */
type ItemAction = "get" | "pause" | "resume" | "trigger" | "delete";

/** What one read of an item-addressed task settled to. */
type TaskVerdict =
  | { readonly kind: "read"; readonly task: ScheduleTaskView }
  | { readonly kind: "absent" }
  | { readonly kind: "foreign" }
  | { readonly kind: "failed"; readonly failure: SchedulePageFailure };

/**
 * Build the host half of one schedule page.
 *
 * @param deps the panel channel, the trusted binding, the settlement to follow and
 *   the command route
 * @returns the directions the page link drives and releases
 */
export function createSchedulePageLink(deps: SchedulePageLinkDeps): SchedulePageLink {
  /** `true` after disposal, so a late answer posts into a released panel. */
  let closed = false;

  const actions: ScheduleActions = createSchedulePlane(deps.invoke);

  const openRun = deps.openRun === undefined ? null : createScheduleRunOpen(deps.openRun);

  /**
   * Post one message, without letting a released panel throw into a flow.
   *
   * @param message the message to post
   */
  function post(message: SchedulePageAnswer): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and the failure is not one a flow can act on.
    }
  }

  /** @param binding one confirmed pair @returns the stamp every answer carries */
  function stampOf(binding: TrustedBinding): SchedulePageBindingStamp {
    return { agentId: binding.agentId, conversationId: binding.conversationId };
  }

  /**
   * Whether the panel moved away from the pair an operation was sent for.
   *
   * @param asked the pair the operation was asked under
   * @returns whether that pair is no longer the one this panel shows
   */
  function movedSince(asked: TrustedBinding): boolean {
    const current = deps.binding();

    return (
      current === null ||
      current.agentId !== asked.agentId ||
      current.conversationId !== asked.conversationId
    );
  }

  /**
   * Post one answer, under the pair it was produced for.
   *
   * An answer whose panel has moved is dropped rather than painted under the new
   * pair; the document's own pending map settles the call, and the announcement
   * posted here is what tells it to read again.
   *
   * @param requestId the id the document minted
   * @param asked the pair the operation ran under, or `null` when none was held
   * @param result the page's result
   */
  function answer(
    requestId: string,
    asked: TrustedBinding | null,
    result: SchedulePageResult<SchedulePageAnswerValue>,
  ): void {
    if (closed) return;

    if (asked !== null && movedSince(asked)) {
      deps.log("SCHEDULE_PAGE_ANSWER_DROPPED", {});

      publishBinding();

      return;
    }

    post({
      kind: SCHEDULE_PAGE_ANSWER_KIND,
      requestId,
      binding: asked === null ? null : stampOf(asked),
      result,
    });
  }

  /**
   * Post one create's answer under the pair it was produced for.
   *
   * @param requestId the id the document minted
   * @param asked the pair the create ran under, or `null` when none was held
   * @param created the page's create answer
   */
  function answerCreated(
    requestId: string,
    asked: TrustedBinding | null,
    created: SchedulePageCreateAnswer,
  ): void {
    if (closed) return;

    if (asked !== null && movedSince(asked)) {
      deps.log("SCHEDULE_PAGE_ANSWER_DROPPED", {});

      publishBinding();

      return;
    }

    post({
      kind: SCHEDULE_PAGE_CREATED_KIND,
      requestId,
      binding: asked === null ? null : stampOf(asked),
      answer: created,
    });
  }

  /**
   * Answer one operation that produced no result, with a sentence this host owns.
   *
   * @param requestId the id the document minted
   * @param asked the pair the operation ran under
   * @param failure the failure to draw
   */
  function answerFailure(
    requestId: string,
    asked: TrustedBinding | null,
    failure: SchedulePageFailure,
  ): void {
    answer(requestId, asked, { ok: false, error: failure });
  }

  /**
   * State the pair the host has now, or that it has none.
   *
   * Called when the link is built, when the feed settles and after an answer is
   * dropped: a reloaded document never saw the first statement, and a page whose
   * read was refused for a missing pair has to be told when one exists.
   */
  function publishBinding(): void {
    if (closed) return;

    const binding = deps.binding();

    post(
      binding === null
        ? {
            kind: SCHEDULE_PAGE_BINDING_KIND,
            binding: null,
            reason: NO_BINDING_READ,
          }
        : { kind: SCHEDULE_PAGE_BINDING_KIND, binding: stampOf(binding) },
    );
  }

  /**
   * Read one task through the panel's own pair before an item-addressed action.
   *
   * One attempt, no retry: an operation follows only when the task is provably
   * the panel's agent's.
   *
   * @param binding the pair the panel shows
   * @param taskId the task the document addressed
   * @returns the task, why it is not one, or the read's own failure
   */
  async function readOwned(binding: TrustedBinding, taskId: string): Promise<TaskVerdict> {
    const settled = await actions.get(taskId);

    if (!settled.ok) {
      return settled.error.code === "not-found"
        ? { kind: "absent" }
        : { kind: "failed", failure: pageFailureOf(settled.error) };
    }

    return settled.value.agentId === binding.agentId
      ? { kind: "read", task: settled.value }
      : { kind: "foreign" };
  }

  /**
   * Read one task back after a write.
   *
   * The write already applied, so a failure here is not a write failure: the
   * caller decides whether the answer is "applied, unconfirmed" or a receipt
   * whose next run the page will ask for itself.
   *
   * @param binding the pair the write ran under
   * @param taskId the task to read
   * @returns the task, or `null` when no read answered
   */
  async function readBack(
    binding: TrustedBinding,
    taskId: string,
  ): Promise<ScheduleTaskView | null> {
    const settled = await actions.get(taskId);

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_READBACK_FAILED", { code: settled.error.code });

      return null;
    }

    return settled.value.agentId === binding.agentId ? settled.value : null;
  }

  /**
   * Run one listing for the panel's pair.
   *
   * The pair's conversation is the filter when the host has one: this page is the
   * schedule of the conversation in front, which is the same scope the desktop
   * pane reads under. A row that names another agent is refused rather than
   * drawn, because a page draws what it is handed.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   */
  async function runList(requestId: string, binding: TrustedBinding): Promise<void> {
    const settled = await actions.list({
      agentId: binding.agentId,
      ...(binding.conversationId === "" ? {} : { conversationId: binding.conversationId }),
    });

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_LIST_FAILED", { code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    if (!settled.value.every((task) => task.agentId === binding.agentId)) {
      answerFailure(requestId, binding, hostFailure(FOREIGN_LISTING));

      return;
    }

    // The rows the engine reported, offered to the notification half before the
    // page is answered: a run whose retries are exhausted is news whether or not
    // the reader has the schedule open, and this reading is the only one that
    // carries it.
    deps.observe?.(settled.value);

    // An empty listing is the engine's answer that nothing is scheduled for this
    // pair. It travels as a successful value: the page draws its empty state, and
    // no row is invented to fill it.
    answer(requestId, binding, { ok: true, value: settled.value.map(pageTaskOf) });
  }

  /**
   * Run one read of a task the panel's pair owns.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param taskId the task the document addressed
   */
  async function runGet(requestId: string, binding: TrustedBinding, taskId: string): Promise<void> {
    const verdict = await readOwned(binding, taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind === "absent") {
      answerFailure(requestId, binding, {
        code: "not-found",
        message: MISSING_TASK,
        engineText: null,
      });

      return;
    }

    if (verdict.kind === "foreign") {
      answerFailure(requestId, binding, {
        code: "refused",
        message: FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    answer(requestId, binding, { ok: true, value: pageTaskOf(verdict.task) });
  }

  /**
   * Run one page of a task's run history.
   *
   * The engine's page is forwarded with its paging fields: a page drawn without
   * `hasMore` would claim the log ended, and the entries keep the statuses the
   * engine recorded -- including the absent ones, which the page draws as unknown.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param taskId the task whose log is read
   * @param query the page window, when the page asked for one
   */
  async function runRuns(
    requestId: string,
    binding: TrustedBinding,
    taskId: string,
    query: SchedulePageRunQuery,
  ): Promise<void> {
    const verdict = await readOwned(binding, taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind !== "read") {
      answerFailure(requestId, binding, {
        code: verdict.kind === "absent" ? "not-found" : "refused",
        message: verdict.kind === "absent" ? MISSING_TASK : FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    const settled = await actions.runs({
      taskId,
      ...(query.limit === undefined ? {} : { limit: query.limit }),
      ...(query.offset === undefined ? {} : { offset: query.offset }),
    });

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_RUNS_FAILED", { code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    answer(requestId, binding, { ok: true, value: pageRunPageOf(settled.value) });
  }

  /**
   * Create one task from a typed `/schedule add` line.
   *
   * The grammar runs first, so an invalid line never reaches the engine. A line
   * that parses becomes one add; the task the receipt named is then read back, so
   * the page is told the engine's stored state and never a copy of the line. A
   * receipt that named no task, and a read that did not confirm it, are both
   * answered `created` with no task -- which the page draws as unconfirmed and
   * follows with a re-read, so a failed create leaves no phantom row.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param line the typed line, as the reader wrote it
   */
  async function runCreate(
    requestId: string,
    binding: TrustedBinding,
    line: string,
  ): Promise<void> {
    const parsed = parseCreateLine(line, binding.agentId, new Date());

    if (parsed.kind === "invalid") {
      answerCreated(requestId, binding, pageCreateInvalidOf(parsed.issues));

      return;
    }

    const added = await actions.add(parsed.input);

    if (!added.ok) {
      deps.log("SCHEDULE_PAGE_CREATE_FAILED", { code: added.error.code });
      answerCreated(requestId, binding, pageCreateFailureOf(added.error));

      return;
    }

    const receipt = pageWriteReceiptOf(added.value);
    const named = added.value.task;

    if (named === null) {
      // The engine stored something and did not say which task: the page says so
      // and re-reads the list rather than looking one up by a shared name.
      answerCreated(requestId, binding, pageCreatedOf(receipt));

      return;
    }

    const read = await readBack(binding, named.id);

    if (read === null) {
      answerCreated(requestId, binding, pageCreatedOf({ ...receipt, task: null }));

      return;
    }

    answerCreated(requestId, binding, pageCreatedOf({ ...receipt, task: pageTaskOf(read) }));
  }

  /**
   * Apply one partial edit the document built, then read the task back.
   *
   * The frame is validated into the action's input before anything is sent, and
   * the task it names is proved to be the panel's pair's before the patch leaves.
   * A read-back that fails does not unsay the write: the engine applied it, so the
   * receipt is forwarded and the page follows the `get` its read-back names.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param raw the frame's `input`, unvalidated
   */
  async function runUpdate(
    requestId: string,
    binding: TrustedBinding,
    raw: unknown,
  ): Promise<void> {
    const input = pageUpdateInputOf(raw);

    if (input === null) {
      answerFailure(requestId, binding, {
        code: "invalid-input",
        message: UNREADABLE_UPDATE,
        engineText: null,
      });

      return;
    }

    const verdict = await readOwned(binding, input.taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind !== "read") {
      answerFailure(requestId, binding, {
        code: verdict.kind === "absent" ? "not-found" : "refused",
        message: verdict.kind === "absent" ? MISSING_TASK : FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    const settled = await actions.update(input);

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_UPDATE_FAILED", { code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    const receipt = pageWriteReceiptOf(settled.value);
    const read = await readBack(binding, input.taskId);

    const value: SchedulePageWriteReceipt =
      read === null ? receipt : { ...receipt, task: pageTaskOf(read) };

    answer(requestId, binding, { ok: true, value });
  }

  /**
   * Pause or resume one task the panel's pair owns, then read it back.
   *
   * The write is answered with the engine's post-write state when the read-back
   * confirmed it. A read-back that failed is not a write failure: the engine
   * applied the write, so the receipt is still forwarded and names the `get` that
   * answers the next run, which the page performs and reports as unconfirmed when
   * it fails too.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param action which of the two writes this is
   * @param taskId the task to write
   */
  async function runPauseOrResume(
    requestId: string,
    binding: TrustedBinding,
    action: "pause" | "resume",
    taskId: string,
  ): Promise<void> {
    const verdict = await readOwned(binding, taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind !== "read") {
      answerFailure(requestId, binding, {
        code: verdict.kind === "absent" ? "not-found" : "refused",
        message: verdict.kind === "absent" ? MISSING_TASK : FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    const settled = action === "pause" ? await actions.pause(taskId) : await actions.resume(taskId);

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_WRITE_FAILED", { action, code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    const receipt = pageWriteReceiptOf(settled.value);
    const read = await readBack(binding, taskId);

    const value: SchedulePageWriteReceipt =
      read === null ? receipt : { ...receipt, task: pageTaskOf(read) };

    answer(requestId, binding, { ok: true, value });
  }

  /**
   * Start one run now.
   *
   * The engine's receipt is forwarded untouched: only a confirmed `started`
   * becomes "started", a refusal keeps the engine's sentence, and an ambiguous
   * transport outcome is `unknown` and never a retry. The task is read back after
   * a confirmed start so the page's row carries the engine's state; a read-back
   * that fails cannot unsay the acknowledgement, so it is logged instead.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param taskId the task to run
   */
  async function runTrigger(
    requestId: string,
    binding: TrustedBinding,
    taskId: string,
  ): Promise<void> {
    const verdict = await readOwned(binding, taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind !== "read") {
      answerFailure(requestId, binding, {
        code: verdict.kind === "absent" ? "not-found" : "refused",
        message: verdict.kind === "absent" ? MISSING_TASK : FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    const settled = await actions.trigger(taskId);

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_TRIGGER_FAILED", { code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    const outcome: SchedulePageTriggerOutcome = pageTriggerOutcomeOf(settled.value);

    if (outcome.state === "started") await readBack(binding, taskId);

    answer(requestId, binding, { ok: true, value: outcome });
  }

  /**
   * Delete one task, and answer `found` only once the engine no longer has it.
   *
   * An item the panel's agent does not own is answered `found: false` without a
   * send: the wire resolves a delete's owner from the task id, so sending it
   * could remove another agent's task. A task the engine still reports after the
   * delete is a failure rather than a deletion, and a delete whose re-read failed
   * is a failure too -- the page keeps the row and says why.
   *
   * @param requestId the id the document minted
   * @param binding the pair the panel shows
   * @param taskId the task to delete
   */
  async function runDelete(
    requestId: string,
    binding: TrustedBinding,
    taskId: string,
  ): Promise<void> {
    const verdict = await readOwned(binding, taskId);

    if (verdict.kind === "failed") {
      answerFailure(requestId, binding, verdict.failure);

      return;
    }

    if (verdict.kind === "absent") {
      const gone: SchedulePageDeleteReceipt = { found: false };

      answer(requestId, binding, { ok: true, value: gone });

      return;
    }

    if (verdict.kind === "foreign") {
      answerFailure(requestId, binding, {
        code: "refused",
        message: FOREIGN_TASK,
        engineText: null,
      });

      return;
    }

    const settled = await actions.delete(taskId);

    if (!settled.ok) {
      deps.log("SCHEDULE_PAGE_DELETE_FAILED", { code: settled.error.code });
      answerFailure(requestId, binding, pageFailureOf(settled.error));

      return;
    }

    if (!settled.value.found) {
      const gone = pageDeleteReceiptOf(settled.value);

      answer(requestId, binding, { ok: true, value: gone });

      return;
    }

    const after = await actions.get(taskId);

    if (after.ok) {
      answerFailure(requestId, binding, {
        code: "refused",
        message: STILL_PRESENT,
        engineText: null,
      });

      return;
    }

    if (after.error.code !== "not-found") {
      deps.log("SCHEDULE_PAGE_DELETE_UNCONFIRMED", { code: after.error.code });
      answerFailure(requestId, binding, {
        code: "unavailable",
        message: DELETE_UNCONFIRMED,
        engineText: null,
      });

      return;
    }

    answer(requestId, binding, { ok: true, value: pageDeleteReceiptOf(settled.value) });
  }

  /**
   * Run one request that named the task it addresses.
   *
   * @param request the item-addressed request
   * @param binding the pair the panel shows
   * @param action which item operation it is
   */
  async function runItem(
    request: Extract<SchedulePageRead, { readonly kind: "item" }>,
    binding: TrustedBinding,
    action: ItemAction,
  ): Promise<void> {
    if (action === "get") {
      await runGet(request.requestId, binding, request.taskId);

      return;
    }

    if (action === "trigger") {
      await runTrigger(request.requestId, binding, request.taskId);

      return;
    }

    if (action === "delete") {
      await runDelete(request.requestId, binding, request.taskId);

      return;
    }

    await runPauseOrResume(request.requestId, binding, action, request.taskId);
  }

  /**
   * Answer one readable request.
   *
   * The binding is read once, before anything is sent: a panel whose conversation
   * the host no longer vouches for is told so and no request leaves.
   *
   * @param request the request the document posted
   */
  function start(request: SchedulePageRead): void {
    const binding = deps.binding();

    if (binding === null) {
      publishBinding();

      if (request.kind === "unreadable") return;
      if (request.kind === "create") {
        answerCreated(request.requestId, null, {
          state: "failed",
          failure: hostFailure(NO_BINDING_WRITE),
        });

        return;
      }

      if (request.kind === "update") {
        answerFailure(request.requestId, null, hostFailure(NO_BINDING_WRITE));

        return;
      }

      answerFailure(request.requestId, null, hostFailure(NO_BINDING_READ));

      return;
    }

    if (request.kind === "unreadable") {
      answerFailure(request.requestId, binding, hostFailure(UNREADABLE_REQUEST));

      return;
    }

    if (request.kind === "create") {
      void runCreate(request.requestId, binding, request.line);

      return;
    }

    if (request.kind === "update") {
      void runUpdate(request.requestId, binding, request.input);

      return;
    }

    if (request.kind === "list") {
      void runList(request.requestId, binding);

      return;
    }

    if (request.kind === "runs") {
      void runRuns(request.requestId, binding, request.taskId, request.query);

      return;
    }

    if (request.kind === "open-run") {
      // The verb answers its own failures; only a build without one answers here.
      if (openRun === null) {
        answerFailure(request.requestId, binding, hostFailure(NO_RUN_OPEN));
      } else {
        void openRun(request.request).then((result) => {
          answer(request.requestId, binding, result);
        });
      }

      return;
    }

    void runItem(request, binding, request.action);
  }

  // The settlement of the pair this panel follows, when this build can observe
  // one. Released with the direction so a page that closed cannot be woken.
  const unlisten = deps.onBindingChange?.(() => {
    publishBinding();
  });

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const request = readSchedulePageRequest(raw);

      if (request === null) return;

      start(request);
    },
    publishBinding,
    dispose(): void {
      if (closed) return;

      closed = true;
      unlisten?.();
    },
  };
}
