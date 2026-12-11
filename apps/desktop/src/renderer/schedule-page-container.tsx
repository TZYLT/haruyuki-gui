/**
 * The desktop container for the shared schedule page.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/schedule` draws one
 * `SchedulePageActions` port: the list the page reads, the run history and
 * read-back it asks for, the typed create line, and the five verbs it may send.
 * This module is the half that produces that port on the desktop. It does
 * not redraw the page and it does not decode an answer by itself -- the pure
 * mapping lives beside it in `./schedule-page-state.js` -- it decides *when* an
 * operation may be sent and which answer the page is told about.
 *
 * ## Why the transport is injected
 *
 * The page's operations are all sent under one claim, and a claim is issued by
 * one pane's bind: it means nothing for another pane. The host that owns the pane
 * builds the transport with the claim it verified, so this module receives the
 * transport as a value and never builds or re-reads a claim. The tests inject a
 * fake; the real bridge never appears here.
 *
 * ## Why a missing claim is a failure, not an empty list
 *
 * A pane whose home, agent or connection is not bound yet cannot send an
 * operation at all. Returning an empty list would tell the reader "you have no
 * scheduled tasks", which is a claim about the engine this container cannot make.
 * It therefore answers with a failure naming the missing claim, and the page
 * draws its ordinary error state.
 *
 * ## Why an answer can be dropped
 *
 * A re-bind or a re-pin arrives as a render where the pane names new identity
 * facts while an earlier operation is still out. That answer belongs to the pane
 * the reader left, so it is answered with a stale failure (or, for a trigger, an
 * `unknown` outcome, because the run may have started before the pane moved)
 * rather than painted under the new pane. The page's own read generation handles
 * the rest of that race.
 *
 * ## Why a trigger is not a submitted form
 *
 * The page keeps the rest of its surface usable while an engine answers, so this
 * module must not turn a trigger into a blocking submit either. It forwards the
 * engine's acknowledgement untouched: only a confirmed `started` becomes
 * "started", a refusal keeps the engine's sentence verbatim, and an ambiguous
 * transport outcome -- timeout, dropped link, stale answer, unreadable reply --
 * becomes `unknown` and never a retry. No run id is invented on any path.
 */

import { useMemo, useRef, type ReactElement } from "react";

import { SchedulePageBody } from "@haruyuki/ui";
import { SCHEDULE_CREATE_EXAMPLE } from "../shared/channels/schedule.js";
import type {
  SchedulePageActions,
  SchedulePageBodyProps,
  SchedulePageCreateAnswer,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageResult,
  SchedulePageRunPage,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
  SchedulePageRunQuery,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageUpdateInput,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";
import {
  scheduleClaimFailure,
  scheduleCreateAnswerOf,
  scheduleDeleteReceiptOf,
  scheduleFailureOf,
  schedulePaneIsReadable,
  schedulePaneKeyOf,
  scheduleReadTask,
  scheduleReadTasks,
  scheduleRunPageOf,
  scheduleScopeOf,
  scheduleStaleFailure,
  scheduleTriggerOutcomeOf,
  scheduleTriggerUnknownCauseOf,
  scheduleUpdateBodyOf,
  scheduleWriteReceiptOf,
} from "./schedule-page-state.js";
import type {
  SchedulePaneFacts,
  SchedulePageTransport,
  ScheduleTransportOperation,
  ScheduleTransportReply,
} from "./schedule-page-state.js";

export type {
  SchedulePaneFacts,
  SchedulePaneLink,
  SchedulePageTransport,
} from "./schedule-page-state.js";

/** What the container needs from its host. */
export interface SchedulePageContainerOptions {
  /** The one transport this pane's claim was built for. */
  readonly transport: SchedulePageTransport;
  /** The home, agent, conversation and generation the pane draws for. */
  readonly pane: SchedulePaneFacts;
  /** The copy the page draws, injected so no sentence is hard-coded here. */
  readonly t?: SchedulePageBodyProps["t"];
  /** Read the list on mount; pass `false` to keep the page in its initial state. */
  readonly autoLoad?: boolean;
  /** The host's run-records entry, when it has one. */
  readonly onOpenRunLog?: (taskId: string) => void;
  /**
   * The host's "open that run" verb, when it can reach a transcript.
   *
   * Absent means this shell has no transcript to open, and the run-history panel
   * then draws no control rather than one that would do nothing.
   */
  readonly onOpenRun?: (
    request: SchedulePageRunOpenRequest,
  ) => Promise<SchedulePageResult<SchedulePageRunOpenOutcome>>;
  /**
   * One complete add line to show in the create form.
   *
   * Defaults to the shell's own sample, which the route's test pins to the flag
   * grammar; a host with its own could pass another.
   */
  readonly createExample?: string;
}

/** What the container hands the page. */
export interface SchedulePageController {
  /** Everything the page body needs. */
  readonly injection: SchedulePageBodyProps;
}

/** The answer to one send: the transport's reply, or "the pane moved". */
type Answered<Operation extends ScheduleTransportOperation> =
  ScheduleTransportReply<Operation> | { readonly stale: true };

/**
 * Whether an answer arrived after the pane it was asked for stopped being drawn.
 *
 * @param answer the send's answer
 * @returns whether the answer belongs to a pane the reader has left
 */
function isStale<Operation extends ScheduleTransportOperation>(
  answer: Answered<Operation>,
): answer is { readonly stale: true } {
  return "stale" in answer;
}

/**
 * Send one operation, containing a broken transport and a moved pane.
 *
 * A transport that throws has broken its "answers with a value" contract; that is
 * a wiring fault, not a page error, so it becomes a classified failure. An answer
 * is only returned while the pane that asked for it is still drawn.
 *
 * @param key the pane identity the operation was asked under
 * @param currentKey reads the pane identity now
 * @param send the transport call
 * @returns the answer, a classified failure, or the stale marker
 */
async function ask<Operation extends ScheduleTransportOperation>(
  key: string,
  currentKey: () => string,
  send: () => Promise<ScheduleTransportReply<Operation>>,
): Promise<Answered<Operation>> {
  try {
    const answer = await send();

    return currentKey() === key ? answer : { stale: true };
  } catch {
    return currentKey() === key
      ? {
          ok: false,
          code: "transport-failed",
          detail: "the schedule transport threw before it could answer",
          engineText: null,
        }
      : { stale: true };
  }
}

/**
 * Wrap one page failure as the page's result union.
 *
 * @param failure the failure
 * @returns a failed result of any value type
 */
function failed<T>(failure: SchedulePageFailure): SchedulePageResult<T> {
  return { ok: false, error: failure };
}

/**
 * Build the page's port for one pane and keep it current.
 *
 * The port is rebuilt when the pane's identity changes, so every operation that
 * starts after a re-bind is sent under the new pane; operations already out are
 * answered through {@link ask}'s identity check.
 *
 * @param options the transport, the pane facts and the copy
 * @returns the page's injection
 */
export function useSchedulePageController(
  options: SchedulePageContainerOptions,
): SchedulePageController {
  const { transport, pane, t, autoLoad, onOpenRunLog, onOpenRun, createExample } = options;

  const readable = schedulePaneIsReadable(pane);
  const scope = useMemo(() => scheduleScopeOf(pane), [pane.agentId, pane.conversationId]);
  const paneKey = schedulePaneKeyOf(pane);
  const paneKeyRef = useRef(paneKey);

  paneKeyRef.current = paneKey;

  const agentId = pane.agentId;

  const actions = useMemo<SchedulePageActions>(() => {
    const currentKey = (): string => paneKeyRef.current;

    const list = async (
      input?: Parameters<SchedulePageActions["list"]>[0],
    ): Promise<SchedulePageResult<readonly SchedulePageTask[]>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.list(input));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleReadTasks(answer.reading);
    };

    const get = async (taskId: string): Promise<SchedulePageResult<SchedulePageTask>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.get(taskId));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleReadTask(answer.reading);
    };

    const trigger = async (
      taskId: string,
    ): Promise<SchedulePageResult<SchedulePageTriggerOutcome>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.trigger(taskId));

      // The run may have started before the pane moved, so the honest answer is
      // "unknown", not a failure the reader would retry into a second run.
      if (isStale(answer)) {
        return { ok: true, value: { state: "unknown", cause: "stale" } };
      }

      if (!answer.ok) {
        const cause = scheduleTriggerUnknownCauseOf(answer);

        return cause === null
          ? failed(scheduleFailureOf(answer))
          : { ok: true, value: { state: "unknown", cause } };
      }

      return scheduleTriggerOutcomeOf(answer.reading);
    };

    const pause = async (taskId: string): Promise<SchedulePageResult<SchedulePageWriteReceipt>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.pause(taskId));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleWriteReceiptOf(answer.reading, agentId);
    };

    const resume = async (
      taskId: string,
    ): Promise<SchedulePageResult<SchedulePageWriteReceipt>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.resume(taskId));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleWriteReceiptOf(answer.reading, agentId);
    };

    const remove = async (
      taskId: string,
    ): Promise<SchedulePageResult<SchedulePageDeleteReceipt>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.delete(taskId));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleDeleteReceiptOf(answer.reading);
    };

    const runs = async (
      taskId: string,
      query?: SchedulePageRunQuery,
    ): Promise<SchedulePageResult<SchedulePageRunPage>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () => transport.runs(taskId, query));

      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleRunPageOf(answer.reading);
    };

    const create = async (line: string): Promise<SchedulePageCreateAnswer> => {
      if (!readable) return { state: "failed", failure: scheduleClaimFailure() };

      const answer = await ask(paneKey, currentKey, () => transport.create(line));

      // A create that outlived its pane is not retried into a second task: the
      // task may exist, and only a re-read of the list can say so.
      if (isStale(answer)) return { state: "failed", failure: scheduleStaleFailure() };
      if (!answer.ok) return { state: "failed", failure: scheduleFailureOf(answer) };

      const decoded = scheduleCreateAnswerOf(answer.reading);

      return decoded.ok ? decoded.value : { state: "failed", failure: decoded.error };
    };

    const update = async (
      input: SchedulePageUpdateInput,
    ): Promise<SchedulePageResult<SchedulePageWriteReceipt>> => {
      if (!readable) return failed(scheduleClaimFailure());

      const answer = await ask(paneKey, currentKey, () =>
        transport.update(scheduleUpdateBodyOf(input)),
      );

      // An edit that outlived its pane was applied or not; the answer cannot be
      // painted under the new pane, and a retry would be a second write.
      if (isStale(answer)) return failed(scheduleStaleFailure());
      if (!answer.ok) return failed(scheduleFailureOf(answer));

      return scheduleWriteReceiptOf(answer.reading, agentId);
    };

    return {
      list,
      get,
      trigger,
      pause,
      resume,
      delete: remove,
      runs,
      create,
      update,
      ...(onOpenRunLog === undefined
        ? {}
        : {
            openRunLog: (taskId: string): void => {
              onOpenRunLog(taskId);
            },
          }),
      // The transcript verb is forwarded untouched: which destination a run has is
      // the host's decision, and this container has no transcript of its own.
      ...(onOpenRun === undefined ? {} : { openRun: onOpenRun }),
    };
  }, [transport, readable, paneKey, agentId, onOpenRunLog, onOpenRun]);

  const injection = useMemo<SchedulePageBodyProps>(
    () => ({
      actions,
      scope,
      createExample: createExample ?? SCHEDULE_CREATE_EXAMPLE,
      ...(t === undefined ? {} : { t }),
      ...(autoLoad === undefined ? {} : { autoLoad }),
    }),
    [actions, scope, t, autoLoad, createExample],
  );

  return { injection };
}

/** Props of {@link SchedulePageContainer}. */
export type SchedulePageContainerProps = SchedulePageContainerOptions;

/**
 * Draw the shared schedule page for one desktop pane.
 *
 * @param props the transport, the pane facts and the copy
 * @returns the page body
 */
export function SchedulePageContainer(props: SchedulePageContainerProps): ReactElement {
  const controller = useSchedulePageController(props);

  return <SchedulePageBody {...controller.injection} />;
}
