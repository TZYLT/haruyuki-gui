/**
 * The React binding for the recall index surface.
 *
 * What it owns
 *   One scope's status, the request in flight, and the sentence that belongs
 *   beside the re-read status. It never decides what the engine's state is: every
 *   command is followed by a fresh read, and the read is what the panel draws.
 *
 * Why every answer is checked against a generation
 *   A reader can move to another agent while a read or a command is travelling.
 *   The engine's cancel window is long enough for that to be an ordinary click,
 *   not a corner case. Each scope change increments a counter; an answer whose
 *   counter is stale is dropped, so the previous agent's status can never land
 *   under the new agent's id. The drawn state is additionally masked by its own
 *   scope key, because the effect that starts the new read runs after the render
 *   that changed the prop.
 *
 * Why the counter is an epoch and the argument is a generation
 *   The two numbers answer different questions, so they are kept apart. The
 *   epoch is this hook's own: it is bumped on every scope change and on every
 *   host generation change, it never leaves the process, and it is what makes a
 *   late answer unlandable. The generation is the host's, forwarded verbatim to
 *   every action, because the host refuses a request stamped with a number it did
 *   not issue and the page must not invent one. Bumping the epoch on a new host
 *   generation is what turns a reconnect into a re-read without pretending the
 *   reconnection itself was a new scope.
 *
 * Why commands always re-read, even when the request was refused
 *   A refusal is not a state. If an enable fails, the old status is still the
 *   best evidence of what is on; if a cancel fails, the build may be running or
 *   may have finished in the meantime. Re-reading after both outcomes is what
 *   makes "cancelled" a fact rather than a click's echo.
 *
 * Why the busy flag is a ref as well as state
 *   Two clicks can arrive in the same frame, before React has painted the
 *   disabled control. The ref is the synchronous gate; the state is what the
 *   panel draws. Neither one alone covers both jobs.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  commandNotice,
  initialRecallIndexState,
  noticeAfterRead,
  readStateOf,
  scopeKeyOf,
  type RecallBusy,
  type RecallCommandKind,
  type RecallIndexState,
  type RecallNotice,
  type RecallReadState,
} from "./index-state.js";
import type {
  RecallAck,
  RecallActions,
  RecallFailure,
  RecallReadResult,
  RecallScope,
} from "./types.js";

/** The controller a panel draws. */
export interface RecallIndexController {
  /** The authoritative read, masked to the current scope. */
  readonly read: RecallReadState;
  /** The request in flight, or `null`. */
  readonly busy: RecallBusy | null;
  /** The sentence beside the read, or `null`. */
  readonly notice: RecallNotice | null;
  /** Whether the inline cancel confirmation is open. */
  readonly cancelArmed: boolean;
  /** Re-read the status. Ignored while another request is in flight. */
  readonly refresh: () => void;
  /** Ask for the switch to be turned on or off, then re-read. */
  readonly setEnabled: (enabled: boolean) => void;
  /** Ask for a build, then re-read. Resumes a checkpoint; does not start from scratch. */
  readonly build: () => void;
  /** Open the inline confirmation. Sends nothing. */
  readonly requestCancel: () => void;
  /** Close the confirmation without sending. */
  readonly keepBuilding: () => void;
  /** Send the cancel, then re-read. The read decides the outcome. */
  readonly confirmCancel: () => void;
  /** Drop the current notice. */
  readonly dismissNotice: () => void;
}

/** The refusal the panel draws when an injected action itself rejected. */
const ACTION_REJECTED = "RECALL_ACTION_REJECTED";

/** The refusal the panel draws when a read rejected instead of answering. */
const READ_REJECTED = "RECALL_READ_REJECTED";

/**
 * Turn a rejected promise into the failure shape the panel draws.
 *
 * The injected actions are documented never to reject, but a host adapter is
 * ordinary code and a thrown error must not leave the surface waiting forever.
 * The error's own message is kept, because it is the only sentence that might
 * name the host bug.
 *
 * @param error whatever was thrown
 * @param code the classification to attach
 * @returns a failure the panel can draw
 */
function rejected(error: unknown, code: string): RecallFailure {
  return {
    code,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Read one recall scope and drive the panel.
 *
 * @param scope the agent and conversation to read
 * @param actions the host's narrow actions
 * @returns the controller
 */
export function useRecallIndex(
  scope: RecallScope,
  actions: RecallActions,
  generation: number,
): RecallIndexController {
  const scopeKey = scopeKeyOf(scope);
  const [state, setState] = useState<RecallIndexState>(() => initialRecallIndexState(scopeKey));

  const scopeRef = useRef(scope);
  const actionsRef = useRef(actions);
  const stateRef = useRef(state);
  const epochRef = useRef(0);
  const hostGenerationRef = useRef(generation);
  const busyRef = useRef<RecallBusy | null>("read");

  // Refs are updated during render on purpose: a handler that runs between this
  // render and the next one must see the scope and actions this render was
  // drawn from, not the ones a later render will use.
  scopeRef.current = scope;
  actionsRef.current = actions;
  stateRef.current = state;
  hostGenerationRef.current = generation;

  const performRead = useCallback(
    async (
      epoch: number,
      after: RecallCommandKind | null,
      ack: RecallAck | null,
    ): Promise<void> => {
      let result: RecallReadResult;

      try {
        result = await actionsRef.current.read(scopeRef.current, hostGenerationRef.current);
      } catch (error) {
        result = { ok: false, error: rejected(error, READ_REJECTED) };
      }

      if (epochRef.current !== epoch) {
        return;
      }

      busyRef.current = null;
      setState((previous) => {
        if (previous.scopeKey !== scopeKey) {
          return previous;
        }

        return {
          ...previous,
          read: readStateOf(result),
          busy: null,
          notice:
            after === null || ack === null
              ? noticeAfterRead(previous.notice, result)
              : commandNotice(after, ack, result),
          cancelArmed: false,
        };
      });
    },
    [scopeKey],
  );

  useEffect(() => {
    const epoch = epochRef.current + 1;
    epochRef.current = epoch;
    busyRef.current = "read";
    setState(initialRecallIndexState(scopeKey));
    void performRead(epoch, null, null);

    return () => {
      // Invalidate everything this scope (or this connection generation)
      // started. A second increment is harmless; what matters is that no answer
      // can match both.
      epochRef.current += 1;
    };
  }, [scopeKey, generation, performRead]);

  const runCommand = useCallback(
    async (
      kind: RecallCommandKind,
      send: (
        actions: RecallActions,
        current: RecallScope,
        currentGeneration: number,
      ) => Promise<RecallAck>,
    ): Promise<void> => {
      if (busyRef.current !== null || stateRef.current.scopeKey !== scopeKey) {
        return;
      }

      const epoch = epochRef.current;
      busyRef.current = kind;
      setState((previous) => ({ ...previous, busy: kind, cancelArmed: false }));

      let ack: RecallAck;

      try {
        ack = await send(actionsRef.current, scopeRef.current, hostGenerationRef.current);
      } catch (error) {
        ack = { ok: false, error: rejected(error, ACTION_REJECTED) };
      }

      if (epochRef.current !== epoch) {
        return;
      }

      await performRead(epoch, kind, ack);
    },
    [performRead, scopeKey],
  );

  const refresh = useCallback((): void => {
    if (busyRef.current !== null || stateRef.current.scopeKey !== scopeKey) {
      return;
    }

    const epoch = epochRef.current;
    busyRef.current = "read";
    setState((previous) => ({ ...previous, busy: "read" }));
    void performRead(epoch, null, null);
  }, [performRead, scopeKey]);

  const setEnabled = useCallback(
    (enabled: boolean): void => {
      void runCommand(
        enabled ? "enable" : "disable",
        (currentActions, currentScope, currentGeneration) =>
          currentActions.setEnabled(currentScope, enabled, currentGeneration),
      );
    },
    [runCommand],
  );

  const build = useCallback((): void => {
    void runCommand("build", (currentActions, currentScope, currentGeneration) =>
      currentActions.build(currentScope, { full: false }, currentGeneration),
    );
  }, [runCommand]);

  const requestCancel = useCallback((): void => {
    if (busyRef.current !== null || stateRef.current.scopeKey !== scopeKey) {
      return;
    }

    setState((previous) => ({ ...previous, cancelArmed: true }));
  }, [scopeKey]);

  const keepBuilding = useCallback((): void => {
    setState((previous) => ({ ...previous, cancelArmed: false }));
  }, []);

  const confirmCancel = useCallback((): void => {
    void runCommand("cancel", (currentActions, currentScope, currentGeneration) =>
      currentActions.cancel(currentScope, currentGeneration),
    );
  }, [runCommand]);

  const dismissNotice = useCallback((): void => {
    setState((previous) => ({ ...previous, notice: null }));
  }, []);

  // A render that happens after the prop changed but before the effect ran still
  // draws the new scope's loading state, never the previous scope's status.
  const visible = state.scopeKey === scopeKey ? state : initialRecallIndexState(scopeKey);

  return {
    read: visible.read,
    busy: visible.busy,
    notice: visible.notice,
    cancelArmed: visible.cancelArmed,
    refresh,
    setEnabled,
    build,
    requestCancel,
    keepBuilding,
    confirmCancel,
    dismissNotice,
  };
}
