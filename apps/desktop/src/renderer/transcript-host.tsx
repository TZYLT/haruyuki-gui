/**
 * The transcript panel's host: which run is open, and what that run's own
 * messages are.
 *
 * Why the open and selected ids live here
 *   The page draws the panel but does not own it: `conversation.tsx` renders
 *   whatever `transcript` element it is handed, outside its scroller, and owns no
 *   open/closed state. Keeping the ids in this component is what makes closing
 *   the panel a plain state change rather than a route change, which is why the
 *   reading position underneath does not move.
 *
 * Why the fetch goes through the conversation-history channel
 *   The message-list answer is parsed into blocks in the main process, and the
 *   renderer may not value-import `@haruyuki/core` (its transport reaches
 *   `node:module`, so a value import throws before React renders). Reusing the one
 *   history route means there is one reader of a message page and one parse, not a
 *   second reader written for this panel.
 *
 * Why the run's own `conversationId`, never the parent's
 *   A subagent's transcript is the message list of the conversation that run
 *   owns. A run whose `conversationId` is `null` has no conversation of its own,
 *   so there is nothing to read: the panel says so in words (`unavailable`).
 *   Falling back to the conversation the reader was already reading would show
 *   them the parent's messages under the subagent's name, which is worse than an
 *   empty panel because it is not empty. That rule lives in
 *   {@link requestForRun}, which is the only place a request is built here.
 *
 * Why the owner agent is the run's parent
 *   The entity carries `parentAgentId` and no child agent id, and the engine
 *   resolves a conversation's owner from the pair. Passing the parent's id is the
 *   only pair the entity itself can justify; a refusal because the conversation
 *   belongs to another agent is a real answer and is shown as one, never retried
 *   with a guessed id.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import type { Block, SubagentEntity } from "@haruyuki/protocol";
import { TranscriptOverlay, type TranscriptRun } from "@haruyuki/ui";

import { CONVERSATION_HISTORY_CHANNEL, type ConversationHistoryReply } from "../shared/bridge.js";

/** The slice of `window.haruyuki` this module uses. */
export interface TranscriptBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** Props of {@link TranscriptHost}. */
export interface TranscriptHostProps {
  /** The preload bridge, or `null` when it did not load. */
  readonly bridge: TranscriptBridge | null;
  /** Every run of the conversation on screen. */
  readonly runs: readonly SubagentEntity[];
  /** The run the anchor asked to open. */
  readonly selectedId: string | null;
  /** Close the panel. The page underneath is not remounted and does not scroll. */
  readonly onClose: () => void;
}

/** One run's messages, as this host holds them. */
interface Reading {
  readonly state: "loading" | "ready" | "empty" | "error" | "unavailable";
  readonly blocks: readonly Block[];
  readonly errorText: string | null;
}

/** The reading before any request has been made. */
const LOADING: Reading = Object.freeze({ state: "loading", blocks: [], errorText: null });

/** The reading for a run with no conversation of its own. */
const UNAVAILABLE: Reading = Object.freeze({
  state: "unavailable",
  blocks: [],
  errorText: null,
});

/**
 * Read one history reply out of an untrusted value.
 *
 * The value crossed `ipcRenderer.invoke`, so a main process built a version
 * earlier may answer with a shape this renderer has not seen. A malformed reply is
 * an error the panel can show, not a crash.
 *
 * @param value an untrusted answer
 * @returns the reply, or `null` when it is not one
 */
export function readHistoryReply(value: unknown): ConversationHistoryReply | null {
  if (typeof value !== "object" || value === null) return null;

  const record = value as {
    readonly blocks?: unknown;
    readonly hasMore?: unknown;
    readonly cursor?: unknown;
    readonly error?: unknown;
  };

  if (!Array.isArray(record.blocks)) return null;
  if (typeof record.hasMore !== "boolean") return null;

  const cursor = record.cursor;
  const error = record.error;

  return {
    blocks: record.blocks as readonly Block[],
    hasMore: record.hasMore,
    cursor: typeof cursor === "string" ? cursor : null,
    error: typeof error === "string" ? error : null,
  };
}

/**
 * The request one run's transcript is read with, or `null` when there is nothing
 * to read.
 *
 * This is the only place this module builds a request, and the only place the
 * "never fall back to the parent conversation" rule can live: a run with no
 * `conversationId` produces no request at all. A fallback here would show the
 * reader the conversation they were already reading and call it the subagent's.
 *
 * @param run the run being opened
 * @returns the request body, or `null` when the run has no conversation
 */
export function requestForRun(
  run: SubagentEntity,
): { readonly agentId: string; readonly conversationId: string } | null {
  if (run.conversationId === null || run.conversationId === "") return null;

  // The entity carries the parent's agent id and no child one, so the parent is
  // the owner this side can justify. An agent the engine does not accept is its
  // refusal to report, not a reason to guess another id.
  const agentId = run.parentAgentId;

  if (agentId === null || agentId === "") return null;

  return { agentId, conversationId: run.conversationId };
}

/**
 * The label one run is drawn with.
 *
 * The engine's description when it wrote one, then its type, then the id: a
 * chooser that showed nothing but ids would make the reader match opaque strings.
 *
 * @param run one run
 * @returns the text the chooser and the single-run heading show
 */
export function labelOf(run: SubagentEntity): string {
  const description = run.description?.trim() ?? "";
  if (description !== "") return description;

  const type = run.type?.trim() ?? "";
  if (type !== "") return type;

  return run.subagentId;
}

/**
 * Hold the open transcript and read the selected run's messages.
 *
 * @param props the bridge, the runs, the requested id and the close handler
 * @returns the reading of the selected run
 */
function useTranscriptReading(
  bridge: TranscriptBridge | null,
  run: SubagentEntity | null,
): Reading {
  const [reading, setReading] = useState<Reading>(LOADING);

  /** Bumped on every run change, so a late answer cannot fill another run. */
  const generation = useRef(0);

  const request = useMemo(() => (run === null ? null : requestForRun(run)), [run]);

  useEffect(() => {
    generation.current += 1;
    const asked = generation.current;

    if (run === null) {
      setReading(UNAVAILABLE);

      return;
    }

    // A run with no conversation of its own has nothing to read, and this is a
    // sentence rather than an empty panel because "no conversation" and "nothing
    // was said" are different facts.
    if (request === null || bridge === null) {
      setReading(bridge === null ? LOADING : UNAVAILABLE);

      return;
    }

    setReading(LOADING);

    void bridge
      .invoke(CONVERSATION_HISTORY_CHANNEL, request)
      .then((raw) => {
        if (asked !== generation.current) return;

        const reply = readHistoryReply(raw);

        if (reply === null) {
          setReading({
            state: "error",
            blocks: [],
            errorText: "the history channel returned an unexpected response",
          });

          return;
        }

        if (reply.error !== null) {
          // The engine's own sentence, untouched: it is the only text with a
          // chance of saying why this conversation could not be read.
          setReading({ state: "error", blocks: [], errorText: reply.error });

          return;
        }

        setReading({
          state: reply.blocks.length === 0 ? "empty" : "ready",
          blocks: reply.blocks,
          errorText: null,
        });
      })
      .catch((error: unknown) => {
        if (asked !== generation.current) return;

        setReading({
          state: "error",
          blocks: [],
          errorText: error instanceof Error ? error.message : "the history request failed",
        });
      });

    return () => {
      // A late answer from this generation must not overwrite the next one.
      generation.current += 1;
    };
  }, [bridge, request, run]);

  return reading;
}

/**
 * Render the transcript panel for the run the anchor opened.
 *
 * Only the selected run is read, on purpose: opening one child's transcript is one
 * request. When several runs exist the chooser switches the selection, and the
 * reading follows it.
 *
 * @param props the bridge, the runs, the requested id and the close handler
 * @returns the overlay element
 */
export function TranscriptHost({
  bridge,
  runs,
  selectedId,
  onClose,
}: TranscriptHostProps): ReactElement | null {
  // The selection the host renders from: the id the anchor asked for, unless that
  // run is no longer in the list -- a fresh `subagents` reading replaces the rows,
  // and a panel left pointing at a row the engine stopped reporting would draw
  // nothing under a heading.
  const [picked, setPicked] = useState<string | null>(selectedId);

  useEffect(() => {
    setPicked(selectedId);
  }, [selectedId]);

  const selected = useMemo(
    () => runs.find((run) => run.subagentId === picked) ?? null,
    [picked, runs],
  );

  const reading = useTranscriptReading(bridge, selected);

  const onSelect = useCallback((subagentId: string) => {
    setPicked(subagentId);
  }, []);

  const panelRuns = useMemo<readonly TranscriptRun[]>(
    () =>
      selected === null
        ? []
        : [
            {
              subagentId: selected.subagentId,
              label: labelOf(selected),
              state: reading.state,
              ...(reading.state === "ready" ? { blocks: reading.blocks } : {}),
              ...(reading.errorText === null ? {} : { errorText: reading.errorText }),
            },
          ],
    [reading, selected],
  );

  // The chooser's own list: every run, with the selected one carrying the reading
  // and the rest untouched. A run that was not read draws as `unavailable` rather
  // than `loading` because this host does not fetch it until it is selected --
  // claiming "loading" would promise a request nobody made.
  const allRuns = useMemo<readonly TranscriptRun[]>(
    () =>
      runs.map((run) => {
        if (run.subagentId === selected?.subagentId) {
          const panelRun = panelRuns[0];

          if (panelRun !== undefined) return panelRun;
        }

        return {
          subagentId: run.subagentId,
          label: labelOf(run),
          state: lookAheadState(run),
        };
      }),
    [panelRuns, runs, selected],
  );

  // No panel before the anchor asks for one. This is also what keeps the page
  // exactly as it was: the element is absent, not hidden.
  if (selectedId === null) return null;

  return (
    <TranscriptOverlay
      runs={allRuns}
      selectedId={selected?.subagentId ?? ""}
      onSelect={onSelect}
      onClose={onClose}
    />
  );
}

/**
 * What a run this host has not read yet should say.
 *
 * A run with no conversation of its own is already knowable without a request, so
 * it says so; anything else is a request this host would make on selection, and
 * `loading` is the honest description of a panel that will read it when asked.
 *
 * @param run one run of the chooser
 * @returns the state to draw it with
 */
function lookAheadState(run: SubagentEntity): TranscriptRun["state"] {
  return run.conversationId === null || run.conversationId === "" ? "unavailable" : "loading";
}
