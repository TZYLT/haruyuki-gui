/**
 * The React binding for the hidden-record reader.
 *
 * What it owns
 *   One agent's hidden-conversation list, the selected record, and the two
 *   independent requests. The actions are read-only by type: there is no send,
 *   approval, rename or unhide verb to call, so "read-only" is a property of the
 *   wiring rather than of a disabled button.
 *
 * Why changing the agent clears everything before the new request
 *   The record on screen belongs to the old agent. Even one frame of it under the
 *   new agent's heading is a false claim about another agent's data, so the state
 *   resets synchronously with the new scope key and the panel masks any leftover
 *   state the same way the recall panel does. Two epochs make a late list or a
 *   late record from the previous agent unlandable.
 *
 * Why a connection generation is not an agent change
 *   A reconnect keeps the same agent, so nothing about the scope key changes --
 *   yet everything read over the old connection may describe an engine that is
 *   gone. The host's generation is therefore an argument to both actions, and a
 *   new one resets the drawn state and lists again. It clears the record on
 *   screen as well: that record was read over a connection this page can no
 *   longer vouch for, and keeping it would put an unverifiable transcript under a
 *   heading that says it is current.
 *
 * Why a failed list refresh keeps the record on screen
 *   A refresh can fail while the reader is halfway through a record. The record
 *   was read under the correct scope and is still valid; erasing it because a
 *   later list request failed would punish the reader for asking what else is
 *   there. Only a successful list that no longer contains the selection clears
 *   it, because then the record is genuinely gone.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  hiddenListStateOf,
  hiddenTranscriptStateOf,
  initialHiddenRecordsState,
  type HiddenListState,
  type HiddenRecordsState,
  type HiddenTranscriptState,
} from "./hidden-records-state.js";
import type {
  HiddenListResult,
  HiddenReadResult,
  HiddenRecordsActions,
  RecallFailure,
} from "./types.js";

/** The controller a panel draws. */
export interface HiddenRecordsController {
  /** The list, masked to the current agent. */
  readonly list: HiddenListState;
  /** The selected record, masked to the current agent. */
  readonly transcript: HiddenTranscriptState;
  /** The selected conversation id, or `null`. */
  readonly selectedId: string | null;
  /** Whether the list request is in flight. */
  readonly listBusy: boolean;
  /** Whether a record request is in flight. */
  readonly readBusy: boolean;
  /** Re-read the list. Keeps a successful record on screen. */
  readonly refresh: () => void;
  /** Select and read one hidden conversation. */
  readonly select: (conversationId: string) => void;
  /** Read the selected record again after a failure. */
  readonly retryTranscript: () => void;
}

/** The refusal the panel draws when an injected action itself rejected. */
const HIDDEN_ACTION_REJECTED = "HIDDEN_ACTION_REJECTED";

/**
 * Turn a rejected promise into the failure shape the panel draws.
 *
 * @param error whatever was thrown
 * @returns a failure the panel can draw
 */
function rejected(error: unknown): RecallFailure {
  return {
    code: HIDDEN_ACTION_REJECTED,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Read one agent's hidden records and drive the panel.
 *
 * @param agentId the selected agent, or `""` when no agent is selected
 * @param actions the host's two read-only actions
 * @returns the controller
 */
export function useHiddenRecords(
  agentId: string,
  actions: HiddenRecordsActions,
  generation: number,
): HiddenRecordsController {
  const [state, setState] = useState<HiddenRecordsState>(() => initialHiddenRecordsState(agentId));

  const actionsRef = useRef(actions);
  const stateRef = useRef(state);
  const listEpoch = useRef(0);
  const readEpoch = useRef(0);
  const hostGenerationRef = useRef(generation);

  actionsRef.current = actions;
  stateRef.current = state;
  hostGenerationRef.current = generation;

  const loadList = useCallback(
    async (epoch: number): Promise<void> => {
      let result: HiddenListResult;

      try {
        result = await actionsRef.current.list(agentId, hostGenerationRef.current);
      } catch (error) {
        result = { ok: false, error: rejected(error) };
      }

      if (listEpoch.current !== epoch) {
        return;
      }

      setState((previous) => {
        if (previous.scopeKey !== agentId) {
          return previous;
        }

        const list = hiddenListStateOf(agentId, result);
        const selected =
          previous.selectedId !== null &&
          list.kind === "ready" &&
          list.conversations.some((conversation) => conversation.id === previous.selectedId);

        return {
          ...previous,
          list,
          listBusy: false,
          selectedId: selected ? previous.selectedId : null,
          transcript: selected ? previous.transcript : { kind: "idle" },
        };
      });
    },
    [agentId],
  );

  useEffect(() => {
    const epoch = listEpoch.current + 1;
    listEpoch.current = epoch;
    readEpoch.current += 1;
    setState(initialHiddenRecordsState(agentId));

    if (agentId !== "") {
      void loadList(epoch);
    }

    return () => {
      // No answer may cross an agent or connection boundary, in either direction.
      listEpoch.current += 1;
      readEpoch.current += 1;
    };
  }, [agentId, generation, loadList]);

  const refresh = useCallback((): void => {
    if (agentId === "" || stateRef.current.listBusy) {
      return;
    }

    const epoch = listEpoch.current + 1;
    listEpoch.current = epoch;
    setState((previous) => ({ ...previous, listBusy: true }));
    void loadList(epoch);
  }, [agentId, loadList]);

  const readRecord = useCallback(
    async (conversationId: string): Promise<void> => {
      if (agentId === "") {
        return;
      }

      const epoch = readEpoch.current + 1;
      readEpoch.current = epoch;
      setState((previous) => ({
        ...previous,
        selectedId: conversationId,
        transcript: { kind: "loading" },
        readBusy: true,
      }));

      let result: HiddenReadResult;

      try {
        result = await actionsRef.current.read(agentId, conversationId, hostGenerationRef.current);
      } catch (error) {
        result = { ok: false, error: rejected(error) };
      }

      if (readEpoch.current !== epoch) {
        return;
      }

      setState((previous) => {
        if (previous.scopeKey !== agentId || previous.selectedId !== conversationId) {
          return { ...previous, readBusy: false };
        }

        return {
          ...previous,
          transcript: hiddenTranscriptStateOf(agentId, conversationId, result),
          readBusy: false,
        };
      });
    },
    [agentId],
  );

  const select = useCallback(
    (conversationId: string): void => {
      void readRecord(conversationId);
    },
    [readRecord],
  );

  const retryTranscript = useCallback((): void => {
    const selectedId = stateRef.current.selectedId;

    if (selectedId === null) {
      return;
    }

    void readRecord(selectedId);
  }, [readRecord]);

  const visible = state.scopeKey === agentId ? state : initialHiddenRecordsState(agentId);

  return {
    list: visible.list,
    transcript: visible.transcript,
    selectedId: visible.selectedId,
    listBusy: visible.listBusy,
    readBusy: visible.readBusy,
    refresh,
    select,
    retryTranscript,
  };
}
