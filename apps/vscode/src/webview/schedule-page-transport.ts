/**
 * The schedule page's panel transport: one channel and the pending calls over it.
 *
 * ## What this module owns
 *
 * The shared body in `packages/ui/src/page/schedule` reaches everything through
 * one injected `SchedulePageActions`: a list, a read-back, a run history, a
 * create line and the verbs a shell mounts. This module is that port inside a
 * panel document. Each call posts one request frame, waits for the answer that
 * names it, and hands the page the host's result -- or the host's sentence when
 * the host could not answer. What a frame means is the state module's job; this
 * one owns the channel and the ids.
 *
 * ## Why a late answer is dropped
 *
 * Every call mints its own request id, and an answer for any other id is dropped:
 * a page can change its mind while a read is out, and the answer to the previous
 * question is not news about the current one. A binding change is the second case:
 * an operation that was out when the host's conversation moved is settled as stale
 * here, because no answer for the previous pair will ever be applied. The host
 * drops that answer on its side too; this is the document's half of the same rule,
 * and it is what keeps the page from waiting forever on a call nobody will answer.
 *
 * ## Why the generation is reported
 *
 * A binding change is a different conversation's schedule, so the container keys
 * the shared body on the generation this hook reports: a remount is what makes the
 * page read again under the pair the host confirmed instead of keeping rows that
 * belong to a conversation the reader left.
 *
 * ## Why the subscription is installed by the first call
 *
 * The shared body reads on mount, and a child's effect runs before its parent's.
 * A subscription installed in the container's effect would therefore miss an
 * answer a synchronous channel delivered in the same turn as the request. It is
 * installed by the first call instead, before that call posts, and released when
 * the container unmounts.
 *
 * ## Why nothing is asked without a host
 *
 * A plain browser has no extension host behind it, so a request posted there would
 * wait on an engine that does not exist. A call with no host settles as the same
 * stale failure an unbound panel gets, and the page draws its initial state.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type {
  SchedulePageActions,
  SchedulePageCreateAnswer,
  SchedulePageDeleteReceipt,
  SchedulePageFailure,
  SchedulePageReadInput,
  SchedulePageResult,
  SchedulePageRunOpenOutcome,
  SchedulePageRunOpenRequest,
  SchedulePageRunPage,
  SchedulePageRunQuery,
  SchedulePageTask,
  SchedulePageTriggerOutcome,
  SchedulePageUpdateInput,
  SchedulePageWriteReceipt,
} from "@haruyuki/ui";

import { webviewApi } from "./bridge.js";
import {
  STALE,
  UNREADABLE,
  readCreateAnswer,
  readDeleteReceipt,
  readRunPage,
  readRunOpenOutcome,
  readSchedulePageAnswer,
  readTask,
  readTriggerOutcome,
  readWriteReceipt,
  type Action,
  type SchedulePageOutboundMessage,
  type SchedulePageRequestMessage,
} from "./schedule-page-state.js";

/* ------------------------------------------------------------------------- */
/* The channel                                                               */
/* ------------------------------------------------------------------------- */

/** The panel channel this page needs: one send, one subscription. */
export interface SchedulePageChannel {
  /** Hand one request to the extension host. */
  post(message: SchedulePageOutboundMessage): void;
  /**
   * Listen for answers.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

/**
 * The panel's own channel.
 *
 * A document without a host handle posts nothing and hears nothing, which is the
 * honest state for a plain browser. The bridge owns the handle, so this module
 * never calls `acquireVsCodeApi` itself.
 *
 * @returns the channel backed by the panel bridge
 */
export function createWebviewSchedulePageChannel(): SchedulePageChannel {
  return {
    post(message: SchedulePageOutboundMessage): void {
      webviewApi()?.postMessage(message);
    },
    subscribe(listener: (message: unknown) => void): () => void {
      const onMessage = (event: MessageEvent): void => {
        listener(event.data);
      };

      globalThis.addEventListener?.("message", onMessage);

      return () => {
        globalThis.removeEventListener?.("message", onMessage);
      };
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The port the shared body injects                                          */
/* ------------------------------------------------------------------------- */

/** What one call settled to: the host's value, or the failure that stopped it. */
type Asked =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: SchedulePageFailure };

/** What one call is waiting for, so its answer can be routed by id. */
interface Waiting {
  readonly action: Action;
  readonly settle: (asked: Asked) => void;
}

/** @param failure one failure @returns the page's failed result */
function failed<T>(failure: SchedulePageFailure): SchedulePageResult<T> {
  return { ok: false, error: failure };
}

/**
 * Build the page's port over one channel and keep it current.
 *
 * @param channel the panel channel
 * @param connected whether a host can answer at all
 * @returns the eight actions the shared body injects, and the current generation
 */
export function useSchedulePageActions(
  channel: SchedulePageChannel,
  connected: boolean,
): { readonly actions: SchedulePageActions; readonly generation: number } {
  /** The calls that have been sent and not yet settled, by request id. */
  const waiting = useRef(new Map<string, Waiting>());
  /** The pair the last announcement named, or `null` before one. */
  const binding = useRef<{ readonly agentId: string; readonly conversationId: string } | null>(
    null,
  );
  /** Whether an announcement has been heard, so a `null` stamp is meaningful. */
  const announced = useRef(false);
  /** How many conversations this panel has shown; the body is keyed on it. */
  const [generation, setGeneration] = useState(0);
  /** The sequence every request id is taken from; page-local is enough. */
  const sequence = useRef(0);
  /** The live subscription, installed by the first call and released on unmount. */
  const listening = useRef<(() => void) | null>(null);

  /**
   * Settle one call, and delete it so a second answer for it is dropped.
   *
   * @param requestId the id the call minted
   * @param asked what the call settles to
   */
  const settleCall = useCallback((requestId: string, asked: Asked): void => {
    const entry = waiting.current.get(requestId);

    if (entry === undefined) return;

    waiting.current.delete(requestId);
    entry.settle(asked);
  }, []);

  /**
   * Settle every call the host's conversation moved away from.
   *
   * A trigger is the one exception: the run may have started before the panel
   * moved, so its honest answer is `unknown`, never a failure a reader would retry
   * into a second run.
   */
  const settleStale = useCallback((): void => {
    for (const [requestId, entry] of [...waiting.current.entries()]) {
      if (entry.action === "trigger") {
        settleCall(requestId, { ok: true, value: { state: "unknown", cause: "stale" } });
      } else if (entry.action === "create") {
        settleCall(requestId, { ok: true, value: { state: "failed", failure: STALE } });
      } else {
        settleCall(requestId, { ok: false, failure: STALE });
      }
    }
  }, [settleCall]);

  /**
   * Whether an answer belongs to the pair this document is reading under.
   *
   * Before the first announcement there is no pair to compare against, and a host
   * that had none answers with a `null` stamp; both are admitted. Afterwards an
   * answer for another pair is the previous conversation's news.
   *
   * @param stamp the pair the answer was produced under
   * @returns whether the answer may be applied
   */
  const stampedForThisPair = useCallback(
    (stamp: { readonly agentId: string; readonly conversationId: string } | null): boolean => {
      if (!announced.current) return true;

      const current = binding.current;

      if (current === null || stamp === null) return current === stamp;

      return current.agentId === stamp.agentId && current.conversationId === stamp.conversationId;
    },
    [],
  );

  /**
   * Apply one inbound message.
   *
   * @param raw whatever reached the listener
   */
  const receive = useCallback(
    (raw: unknown): void => {
      const message = readSchedulePageAnswer(raw);

      if (message === null) return;

      if (message.kind === "binding") {
        const moved =
          announced.current &&
          (binding.current === null ||
            message.stamp === null ||
            binding.current.agentId !== message.stamp.agentId ||
            binding.current.conversationId !== message.stamp.conversationId);

        announced.current = true;
        binding.current = message.stamp;

        if (moved) {
          settleStale();
          setGeneration((previous) => previous + 1);
        }

        return;
      }

      if (!stampedForThisPair(message.stamp)) return;

      settleCall(
        message.requestId,
        message.kind === "answer"
          ? message.result.ok
            ? { ok: true, value: message.result.value }
            : { ok: false, failure: message.result.error }
          : { ok: true, value: message.answer },
      );
    },
    [settleCall, settleStale, stampedForThisPair],
  );

  /**
   * Make sure one listener exists, and install it before the first post.
   *
   * @returns the live subscription
   */
  const listen = useCallback((): (() => void) => {
    const live = listening.current;

    if (live !== null) return live;

    const unsubscribe = channel.subscribe(receive);

    listening.current = unsubscribe;

    return unsubscribe;
  }, [channel, receive]);

  useEffect(
    () => () => {
      listening.current?.();
      listening.current = null;
      waiting.current.clear();
    },
    [],
  );

  /**
   * Post one call and wait for the answer that names it.
   *
   * @param action the port call to make
   * @param payload the members this action carries
   * @returns what the host answered, or the failure that stopped it
   */
  const ask = useCallback(
    (
      action: Action,
      payload: Omit<SchedulePageRequestMessage, "kind" | "requestId" | "action">,
    ): Promise<Asked> => {
      if (!connected) return Promise.resolve({ ok: false, failure: STALE });

      listen();

      sequence.current += 1;

      const requestId = `${action}-${String(sequence.current)}`;

      return new Promise<Asked>((settle) => {
        waiting.current.set(requestId, { action, settle });

        channel.post({
          kind: "schedule.page.request",
          requestId,
          action,
          ...(payload.taskId === undefined ? {} : { taskId: payload.taskId }),
          ...(payload.line === undefined ? {} : { line: payload.line }),
          ...(payload.input === undefined ? {} : { input: payload.input }),
          ...(payload.query === undefined ? {} : { query: payload.query }),
          ...(payload.conversationId === undefined
            ? {}
            : { conversationId: payload.conversationId }),
          ...(payload.agentId === undefined ? {} : { agentId: payload.agentId }),
          ...(payload.runId === undefined ? {} : { runId: payload.runId }),
        });
      });
    },
    [channel, connected, listen],
  );

  /**
   * Answer one call's value, or the sentence that says it could not be read.
   *
   * @param asked what the call settled to
   * @param read narrows the host's value
   * @returns the page's result
   */
  const valueOf = useCallback(
    <Value>(asked: Asked, read: (value: unknown) => Value | null): SchedulePageResult<Value> => {
      if (!asked.ok) return failed(asked.failure);

      const value = read(asked.value);

      return value === null ? failed(UNREADABLE) : { ok: true, value };
    },
    [],
  );

  /** @param value the host's raw value @returns the rows, or `null` */
  const readTasks = useCallback((value: unknown): readonly SchedulePageTask[] | null => {
    if (!Array.isArray(value)) return null;

    const rows: SchedulePageTask[] = [];

    for (const row of value) {
      const task = readTask(row);

      if (task === null) return null;

      rows.push(task);
    }

    return rows;
  }, []);

  return useMemo<{ actions: SchedulePageActions; generation: number }>(() => {
    const list = async (
      _input?: SchedulePageReadInput,
    ): Promise<SchedulePageResult<readonly SchedulePageTask[]>> =>
      valueOf(await ask("list", {}), readTasks);

    const get = async (taskId: string): Promise<SchedulePageResult<SchedulePageTask>> =>
      valueOf(await ask("get", { taskId }), readTask);

    const runs = async (
      taskId: string,
      query?: SchedulePageRunQuery,
    ): Promise<SchedulePageResult<SchedulePageRunPage>> =>
      valueOf(await ask("runs", query === undefined ? { taskId } : { taskId, query }), readRunPage);

    const create = async (line: string): Promise<SchedulePageCreateAnswer> => {
      const asked = await ask("create", { line });

      if (!asked.ok) return { state: "failed", failure: asked.failure };

      return readCreateAnswer(asked.value) ?? { state: "failed", failure: UNREADABLE };
    };

    const update = async (
      input: SchedulePageUpdateInput,
    ): Promise<SchedulePageResult<SchedulePageWriteReceipt>> =>
      valueOf(await ask("update", { input: { ...input } }), readWriteReceipt);

    const trigger = async (
      taskId: string,
    ): Promise<SchedulePageResult<SchedulePageTriggerOutcome>> =>
      valueOf(await ask("trigger", { taskId }), readTriggerOutcome);

    const pause = async (taskId: string): Promise<SchedulePageResult<SchedulePageWriteReceipt>> =>
      valueOf(await ask("pause", { taskId }), readWriteReceipt);

    const resume = async (taskId: string): Promise<SchedulePageResult<SchedulePageWriteReceipt>> =>
      valueOf(await ask("resume", { taskId }), readWriteReceipt);

    const remove = async (taskId: string): Promise<SchedulePageResult<SchedulePageDeleteReceipt>> =>
      valueOf(await ask("delete", { taskId }), readDeleteReceipt);

    // The run-history panel draws its per-row control only when the port carries
    // this verb, so it is supplied unconditionally: a document with no host
    // settles it as the same stale failure every other call gets, which the panel
    // draws as the host's sentence rather than as a control that does nothing.
    const openRun = async (
      request: SchedulePageRunOpenRequest,
    ): Promise<SchedulePageResult<SchedulePageRunOpenOutcome>> =>
      valueOf(
        await ask("openRun", {
          conversationId: request.conversationId,
          agentId: request.agentId,
          runId: request.runId,
        }),
        readRunOpenOutcome,
      );

    const actions: SchedulePageActions = {
      list,
      get,
      runs,
      create,
      update,
      trigger,
      pause,
      resume,
      delete: remove,
      openRun,
    };

    return { actions, generation };
  }, [ask, generation, readTasks, valueOf]);
}
