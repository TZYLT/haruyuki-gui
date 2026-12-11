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
 *
 * Why a second page is appended rather than replacing the first
 *   "Load more" reads exactly one more page; the rows already drawn stay where
 *   they were, and a page that adds no new id ends the paging instead of drawing
 *   the same records twice. A host that does not read the trailing cursor keeps
 *   answering with the first page, which that rule turns into "no more" rather
 *   than into an endless list.
 *
 * Why an entry's target is resolved here
 *   A host that routed to this panel states which record it wanted on the
 *   injection. The row it names depends on the pages read so far, so the lookup
 *   runs after each page, follows the cursor while the row may still be further
 *   down, and reports the reason when the pages end without it. The record is
 *   then read through the same read-only verb a click uses, so a landing cannot
 *   reach anything the panel itself could not.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import {
  appendedHiddenListState,
  HIDDEN_PAGE_STALLED,
  hiddenListStateOf,
  hiddenTranscriptStateOf,
  initialHiddenRecordsState,
  nextCursorOf,
  type HiddenListState,
  type HiddenRecordsState,
  type HiddenTargetState,
  type HiddenTranscriptState,
} from "./hidden-records-state.js";
import { resolveHiddenTarget } from "./provenance.js";
import type {
  HiddenListResult,
  HiddenOriginFilter,
  HiddenReadResult,
  HiddenRecordsActions,
  RecallFailure,
} from "./types.js";

/** How many pages a landing reads before it reports the record as missing. */
const LANDING_MAX_PAGES = 4;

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
  /** The cursor for the next page, or `null` when the list ended. */
  readonly nextCursor: string | null;
  /** Whether an additional page is being read. */
  readonly loadingMore: boolean;
  /** Why the last "load more" added nothing, or `null`. */
  readonly loadMoreFailure: RecallFailure | null;
  /** Which origins the list shows. */
  readonly originFilter: HiddenOriginFilter;
  /** The record an entry asked for, or `none` when this mount is not a landing. */
  readonly target: HiddenTargetState;
  /** Re-read the list and restart at its first page. Keeps a successful record on screen. */
  readonly refresh: () => void;
  /** Select and read one hidden conversation. */
  readonly select: (conversationId: string) => void;
  /** Read the selected record again after a failure. */
  readonly retryTranscript: () => void;
  /** Read the next page and append it. */
  readonly loadMore: () => void;
  /** Show one origin group, or every record. */
  readonly setOriginFilter: (filter: HiddenOriginFilter) => void;
}

/** The refusal the panel draws when an injected action itself rejected. */
const HIDDEN_ACTION_REJECTED = "HIDDEN_ACTION_REJECTED";

/**
 * The value identity of one landing request.
 *
 * A host may rebuild its actions object on every render; the request itself is
 * the five values it names, so two renders of the same request are one landing
 * and a changed value is a new one.
 *
 * @param target the injected target, if any
 * @returns a stable key for that request
 */
function landingKey(target: HiddenRecordsActions["target"]): string {
  if (target === undefined) return "";

  return JSON.stringify([
    target.conversationId ?? null,
    target.runId ?? null,
    target.origin ?? null,
    target.startedAt ?? null,
    target.endedAt ?? null,
  ]);
}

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
 * @param actions the host's two read-only actions and the entry's target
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
  const moreEpoch = useRef(0);
  const hostGenerationRef = useRef(generation);
  const landingPages = useRef(0);
  const [seenLandingKey, setSeenLandingKey] = useState(() => landingKey(actions.target));

  actionsRef.current = actions;
  stateRef.current = state;
  hostGenerationRef.current = generation;

  // A new target on the same mount is a new request: the previous landing's
  // answer must not be drawn as this entry's result.
  const currentLandingKey = landingKey(actions.target);

  if (seenLandingKey !== currentLandingKey) {
    setSeenLandingKey(currentLandingKey);
    landingPages.current = 0;
    setState((previous) => ({ ...previous, target: { kind: "none" } }));
  }

  /**
   * Read one page and fold it in.
   *
   * @param epoch the list epoch this request belongs to
   * @param after the cursor to ask for, or `null` for the first page
   * @param mode whether the page replaces the list or extends it
   */
  const loadPage = useCallback(
    async (epoch: number, after: string | null, mode: "replace" | "append"): Promise<void> => {
      let result: HiddenListResult;

      try {
        // The first page is asked for with the two arguments every host has
        // always received; only a later page names its cursor.
        result =
          after === null
            ? await actionsRef.current.list(agentId, hostGenerationRef.current)
            : await actionsRef.current.list(agentId, hostGenerationRef.current, after);
      } catch (error) {
        result = { ok: false, error: rejected(error) };
      }

      if (mode === "replace") {
        if (listEpoch.current !== epoch) return;

        setState((previous) => {
          if (previous.scopeKey !== agentId) return previous;

          const list = hiddenListStateOf(agentId, result);
          const selected =
            previous.selectedId !== null &&
            list.kind === "ready" &&
            list.conversations.some((conversation) => conversation.id === previous.selectedId);

          return {
            ...previous,
            list,
            listBusy: false,
            nextCursor: nextCursorOf(result),
            loadMoreFailure: null,
            selectedId: selected ? previous.selectedId : null,
            transcript: selected ? previous.transcript : { kind: "idle" },
          };
        });

        return;
      }

      if (moreEpoch.current !== epoch) return;

      setState((previous) => {
        if (previous.scopeKey !== agentId) return previous;

        const appended = appendedHiddenListState(agentId, previous.list, result);
        const stalled = appended.failure?.code === HIDDEN_PAGE_STALLED;
        // A page that added rows moves the cursor on; a transport failure keeps
        // the old one so "load more" can retry the same page; a stalled cursor
        // would ask for that page forever, so the list ends here.
        const nextCursor =
          appended.added > 0
            ? nextCursorOf(result)
            : appended.failure === null || !stalled
              ? previous.nextCursor
              : null;

        return {
          ...previous,
          list: appended.list,
          loadingMore: false,
          nextCursor,
          loadMoreFailure: appended.failure,
        };
      });
    },
    [agentId],
  );

  useEffect(() => {
    const epoch = listEpoch.current + 1;
    listEpoch.current = epoch;
    moreEpoch.current += 1;
    readEpoch.current += 1;
    landingPages.current = 0;
    setState(initialHiddenRecordsState(agentId));

    if (agentId !== "") {
      void loadPage(epoch, null, "replace");
    }

    return () => {
      // No answer may cross an agent or connection boundary, in either direction.
      listEpoch.current += 1;
      moreEpoch.current += 1;
      readEpoch.current += 1;
    };
  }, [agentId, generation, loadPage]);

  const refresh = useCallback((): void => {
    if (agentId === "" || stateRef.current.listBusy) {
      return;
    }

    const epoch = listEpoch.current + 1;
    listEpoch.current = epoch;
    moreEpoch.current += 1;
    landingPages.current = 0;
    setState((previous) => ({ ...previous, listBusy: true, loadMoreFailure: null }));
    void loadPage(epoch, null, "replace");
  }, [agentId, loadPage]);

  const loadMore = useCallback((): void => {
    const current = stateRef.current;

    if (agentId === "" || current.listBusy || current.loadingMore || current.nextCursor === null) {
      return;
    }

    const epoch = moreEpoch.current + 1;
    moreEpoch.current = epoch;
    setState((previous) => ({ ...previous, loadingMore: true, loadMoreFailure: null }));
    void loadPage(epoch, current.nextCursor, "append");
  }, [agentId, loadPage]);

  const setOriginFilter = useCallback((filter: HiddenOriginFilter): void => {
    setState((previous) => ({ ...previous, originFilter: filter }));
  }, []);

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

  // The landing lookup: run after every page, and keep reading while the row may
  // still be further down. Once an answer is drawn -- a row or a reason -- this
  // effect stops acting on it.
  useEffect(() => {
    const landing = actionsRef.current.target;

    if (landing === undefined || agentId === "") return;
    if (state.scopeKey !== agentId) return;
    if (state.target.kind === "selected" || state.target.kind === "missing") return;

    const conversations =
      state.list.kind === "ready"
        ? state.list.conversations
        : state.list.kind === "empty"
          ? []
          : null;

    if (conversations === null) return;

    const resolution = resolveHiddenTarget(landing, conversations, state.nextCursor !== null);

    if (resolution.kind === "selected") {
      setState((previous) => ({
        ...previous,
        target: {
          kind: "selected",
          conversationId: resolution.conversationId,
          matchedBy: resolution.matchedBy,
        },
      }));
      void readRecord(resolution.conversationId);

      return;
    }

    if (resolution.kind === "pending" && state.nextCursor !== null) {
      if (landingPages.current < LANDING_MAX_PAGES) {
        landingPages.current += 1;
        loadMore();

        return;
      }

      setState((previous) => ({ ...previous, target: { kind: "missing", miss: "no-run" } }));

      return;
    }

    if (resolution.kind === "missing") {
      setState((previous) => ({ ...previous, target: { kind: "missing", miss: resolution.miss } }));
      return;
    }

    // Pending with no cursor is a miss: the pages exist and none held the row.
    setState((previous) => ({ ...previous, target: { kind: "missing", miss: "no-run" } }));
  }, [agentId, loadMore, readRecord, seenLandingKey, state]);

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
    nextCursor: visible.nextCursor,
    loadingMore: visible.loadingMore,
    loadMoreFailure: visible.loadMoreFailure,
    originFilter: visible.originFilter,
    target: visible.target,
    refresh,
    select,
    retryTranscript,
    loadMore,
    setOriginFilter,
  };
}
