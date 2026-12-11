/**
 * The schedule page's host half, as this shell builds it.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/schedule` draws a list, a run history
 * and five verbs through one injected port. This module is the host that port
 * reaches inside a panel document: it reads one `schedule.page.request` frame,
 * hands it to the handler that operation needs, and posts one answer under the
 * request's own id.
 *
 * It owns the panel's lifetime and the four decisions a handler cannot make for
 * itself: which pair an operation is attributed to, whether the panel is closed,
 * which answers are void because the panel moved while they were out, and which
 * run-open verb this build has. The operations live in sibling modules, one per
 * kind of work:
 *
 * - `schedule-page-link-runs` reads a listing, one task and one run history page;
 * - `schedule-page-link-writes` creates, edits, pauses, resumes, triggers and
 *   deletes, each with the read-back its answer depends on;
 * - `schedule-page-link-tasks` holds the ownership read and the read-back that
 *   every item operation shares, and states what each verdict means;
 * - `schedule-page-link-errors` holds the sentences this host owns and the two
 *   item refusals, so no verb rewords what the page draws;
 * - `schedule-page-link-context` is the seam: the actions, the answer paths and
 *   the diagnostic sink a handler is handed.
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
 * ## Why a late answer is dropped
 *
 * A re-bind or a re-pin can arrive while an operation is out. That answer belongs
 * to the panel the reader left, so it is dropped rather than painted under the new
 * pair, and the new pair is announced so the page reads again. The document's own
 * pending map settles the calls nobody answered; this module never sends them a
 * second time. Dropping is decided here, not in a handler, because only this
 * closure can both read the current pair and announce it.
 *
 * ## Why the send happens once
 *
 * A trigger is one run: a retry is a second run, so nothing here retries. Every
 * path answers exactly one message, including a malformed frame and a missing
 * binding, because a page that asked and heard nothing cannot tell "still
 * working" from "there is no engine".
 *
 * ## Why a handler is handed a context rather than this closure
 *
 * A handler that could reach `post`, `publishBinding` or `closed` could answer a
 * request twice, or answer one under a pair it never read. Handing it the
 * actions, the three answer paths and the diagnostic sink keeps every answer on
 * this side of the seam, and keeps the panel's lifetime out of the modules that
 * only read and write tasks.
 */

import type { CommandCall, CommandReply, ScheduleActions, ScheduleTaskView } from "@haruyuki/core";
import type {
  SchedulePageCreateAnswer,
  SchedulePageFailure,
  SchedulePageResult,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { SchedulePageLinkContext } from "./schedule-page-link-context.js";
import {
  NO_BINDING_READ,
  NO_BINDING_WRITE,
  NO_RUN_OPEN,
  UNREADABLE_REQUEST,
} from "./schedule-page-link-errors.js";
import { runGet, runList, runRuns } from "./schedule-page-link-runs.js";
import {
  runCreate,
  runDelete,
  runPauseOrResume,
  runTrigger,
  runUpdate,
} from "./schedule-page-link-writes.js";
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
import { createSchedulePlane, hostFailure } from "./schedule-page-port.js";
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
/* The link                                                                  */
/* ------------------------------------------------------------------------- */

/** One item-addressed operation the data plane can run. */
type ItemAction = "get" | "pause" | "resume" | "trigger" | "delete";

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
   * Hand one listing to this build's notification half, when it has one.
   *
   * @param tasks the rows the engine reported, untouched
   */
  function feedObservers(tasks: readonly ScheduleTaskView[]): void {
    deps.observe?.(tasks);
  }

  const context: SchedulePageLinkContext = {
    actions,
    log: (code, detail) => {
      deps.log(code, detail);
    },
    ...(deps.observe === undefined ? {} : { observe: feedObservers }),
    answer,
    answerCreated,
    answerFailure,
  };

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
      await runGet(context, request.requestId, binding, request.taskId);

      return;
    }

    if (action === "trigger") {
      await runTrigger(context, request.requestId, binding, request.taskId);

      return;
    }

    if (action === "delete") {
      await runDelete(context, request.requestId, binding, request.taskId);

      return;
    }

    await runPauseOrResume(context, request.requestId, binding, action, request.taskId);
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
      void runCreate(context, request.requestId, binding, request.line);

      return;
    }

    if (request.kind === "update") {
      void runUpdate(context, request.requestId, binding, request.input);

      return;
    }

    if (request.kind === "list") {
      void runList(context, request.requestId, binding);

      return;
    }

    if (request.kind === "runs") {
      void runRuns(context, request.requestId, binding, request.taskId, request.query);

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
