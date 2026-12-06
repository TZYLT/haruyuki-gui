/**
 * The vector-space reset: the section's state machine and its hook.
 *
 * ## Why this is its own module
 *
 * The reset is a preview/confirm pair over a *set* of stored spaces, not one more
 * row in the section's table. Its state has a set captured at preview time, a
 * changed-target outcome the engine can answer, and a native confirmation between
 * the two calls; keeping that beside the nine-verb hook keeps both readable.
 *
 * ## The rules this module keeps
 *
 * - **A preview deletes nothing.** The request carries no confirmation flag, and
 *   the set it answers is what the section draws.
 * - **The confirmed ids are the drawn ids.** The matched ids are captured once,
 *   when the preview arrives, and the confirm sends that capture verbatim. Nothing
 *   here re-derives a set from the target, so a space that appeared after the
 *   preview cannot silently become part of what the reader confirmed.
 * - **The reader's selection is not reset by an answer.** A refusal, a changed
 *   target and a declined confirmation all keep the target and model the reader
 *   chose, so re-previewing is one click and the engine's words stay beside them.
 * - **No confirmation, no deletion.** The destructive call is issued only after
 *   the host's own confirmation returned `true`; a host that answers nothing, a
 *   declined modal and a cancel all leave the engine untouched.
 * - **A changed target is not a deletion.** The engine's refusal carries the two
 *   id sets; the section draws both and says nothing was deleted.
 * - **Answers are fenced.** An answer for an older scope, connection generation or
 *   reset attempt is dropped, the same way the nine-verb hook drops one.
 */

import { useCallback, useMemo, useReducer, useRef } from "react";

import type {
  EmbeddingActions,
  EmbeddingFailure,
  EmbeddingResetReadingView,
  EmbeddingResetTargetView,
  EmbeddingScope,
} from "./embedding-state.js";

/* Shapes ------------------------------------------------------------------- */

/** One preview, with the ids the confirm has to name. */
export interface EmbeddingResetPreview {
  readonly reading: EmbeddingResetReadingView;
  /** The exact ids the engine matched, captured once and sent verbatim. */
  readonly ids: readonly string[];
}

/** Where the two-call flow stands. */
export type EmbeddingResetPhase = "idle" | "previewing" | "previewed" | "confirming";

/** What the section says about the last step it took. */
export type EmbeddingResetNoticeKind =
  "declined" | "refused" | "failed" | "stale" | "model-required";

/** One notice: a sentence and the branch it came from. */
export interface EmbeddingResetNotice {
  readonly kind: EmbeddingResetNoticeKind;
  /** The engine's own words when it answered with a sentence. */
  readonly message: string;
}

/** The two id sets a changed-target refusal states. */
export interface EmbeddingResetChange {
  readonly expectedSpaces: readonly string[];
  readonly currentSpaces: readonly string[];
}

/** Everything the reset block draws. */
export interface EmbeddingResetState {
  readonly target: EmbeddingResetTargetView;
  readonly model: string;
  readonly phase: EmbeddingResetPhase;
  readonly preview: EmbeddingResetPreview | null;
  /** What a confirmed call did, as the engine reported it. */
  readonly result: EmbeddingResetReadingView | null;
  /** Set only when the engine refused because the target changed. */
  readonly changed: EmbeddingResetChange | null;
  readonly notice: EmbeddingResetNotice | null;
  readonly error: EmbeddingFailure | null;
}

/** One transition of the reset block. */
export type EmbeddingResetAction =
  | { readonly type: "target"; readonly target: EmbeddingResetTargetView }
  | { readonly type: "model"; readonly model: string }
  | { readonly type: "previewStarted" }
  | { readonly type: "previewLoaded"; readonly preview: EmbeddingResetPreview }
  | { readonly type: "confirmStarted" }
  | { readonly type: "confirmSettled"; readonly reading: EmbeddingResetReadingView }
  | { readonly type: "changed"; readonly change: EmbeddingResetChange }
  | { readonly type: "failed"; readonly error: EmbeddingFailure }
  | { readonly type: "notice"; readonly notice: EmbeddingResetNotice }
  | { readonly type: "cancel" }
  | { readonly type: "noticeCleared" };

/** The state before the reader asked anything. */
export const INITIAL_EMBEDDING_RESET_STATE: EmbeddingResetState = Object.freeze({
  target: "current",
  model: "",
  phase: "idle",
  preview: null,
  result: null,
  changed: null,
  notice: null,
  error: null,
});

/** A state with no answer drawn; the reader's selection is kept. */
function clearAnswer(state: EmbeddingResetState): EmbeddingResetState {
  return {
    ...state,
    phase: "idle",
    preview: null,
    result: null,
    changed: null,
    notice: null,
    error: null,
  };
}

/**
 * One transition.
 *
 * Kept pure and exported so the rules can be tested without rendering. The one
 * invariant every branch keeps: `target` and `model` change only on the two
 * transitions the reader owns.
 *
 * @param state the current state
 * @param action the transition
 * @returns the next state
 */
export function embeddingResetReducer(
  state: EmbeddingResetState,
  action: EmbeddingResetAction,
): EmbeddingResetState {
  switch (action.type) {
    case "target":
      return action.target === state.target
        ? state
        : clearAnswer({ ...state, target: action.target });
    case "model":
      return action.model === state.model ? state : clearAnswer({ ...state, model: action.model });
    case "previewStarted":
      return {
        ...state,
        phase: "previewing",
        preview: null,
        result: null,
        changed: null,
        notice: null,
        error: null,
      };
    case "previewLoaded":
      return { ...state, phase: "previewed", preview: action.preview, notice: null, error: null };
    case "confirmStarted":
      return { ...state, phase: "confirming", notice: null, error: null };
    case "confirmSettled":
      // The engine's answer is the record; the preview is spent.
      return {
        ...state,
        phase: "idle",
        preview: null,
        result: action.reading,
        changed: null,
        notice: null,
        error: null,
      };
    case "changed":
      // Nothing was deleted, so no result is kept; the two sets are the answer.
      return {
        ...state,
        phase: "idle",
        preview: null,
        result: null,
        changed: action.change,
        notice: null,
        error: null,
      };
    case "failed":
      // The preview is kept when there was one: the reader's confirmation is
      // still the same set, so retrying costs no second preview.
      return {
        ...state,
        phase: state.preview === null ? "idle" : "previewed",
        error: action.error,
      };
    case "notice":
      return { ...state, notice: action.notice };
    case "cancel":
      return clearAnswer(state);
    case "noticeCleared":
      return { ...state, notice: null };
  }
}

/* The hook ----------------------------------------------------------------- */

/** What the reset block calls; every method resolves. */
export interface EmbeddingResetController {
  readonly state: EmbeddingResetState;
  readonly selectTarget: (target: EmbeddingResetTargetView) => void;
  readonly setModel: (model: string) => void;
  /** Ask the engine what the target matches; deletes nothing. */
  readonly preview: () => void;
  /** Confirm the preview with the host, then delete exactly the drawn set. */
  readonly confirm: () => Promise<void>;
  /** Drop the preview; sends nothing. */
  readonly cancel: () => void;
  readonly dismissNotice: () => void;
  /** True while either call is in flight. */
  readonly busy: boolean;
}

/** What a caller may pass beside the scope, the verbs and the generation. */
export interface EmbeddingResetOptions {
  /**
   * Called after a confirmed call that removed or failed to remove a space, so
   * the surrounding section re-reads the list and the config. Not called for a
   * preview, a refusal or a changed target, because none of those changed state.
   */
  readonly onApplied?: (reading: EmbeddingResetReadingView) => void;
}

/** The model id a request carries, or `null` for the other targets. */
export function resetModelOf(state: EmbeddingResetState): string | null {
  return state.target === "model" && state.model.trim() !== "" ? state.model.trim() : null;
}

/** The generation as a non-negative integer, the way the page normalizes it. */
function generationOf(generation: number): number {
  return Number.isFinite(generation) && generation >= 0 ? Math.trunc(generation) : 0;
}

/**
 * Drive the two-call flow for one scope.
 *
 * @param scope the pair the section describes
 * @param actions the host's verbs
 * @param generation the host's connection generation
 * @param options the re-read hook, when the caller wants one
 * @returns the state and the verbs the block calls
 */
export function useEmbeddingReset(
  scope: EmbeddingScope,
  actions: EmbeddingActions,
  generation: number,
  options: EmbeddingResetOptions = {},
): EmbeddingResetController {
  const [state, dispatch] = useReducer(embeddingResetReducer, INITIAL_EMBEDDING_RESET_STATE);
  const scopeKey = JSON.stringify([scope.agentId, scope.conversationId]);
  const served = generationOf(generation);
  const attempts = useRef(0);
  const current = useRef({ scopeKey, generation: served });
  const onApplied = useRef(options.onApplied);

  current.current = { scopeKey, generation: served };
  onApplied.current = options.onApplied;

  /**
   * The attempt a call issued now belongs to.
   *
   * The whole confirm flow shares one attempt: the host's confirmation can stay
   * open across a re-render, and an answer from before the scope changed must not
   * be folded into the state on screen.
   */
  const begin = useCallback((): number => {
    attempts.current += 1;

    return attempts.current;
  }, []);

  /** Whether an answer still belongs to the scope, generation and attempt shown. */
  const live = useCallback(
    (issued: number): boolean =>
      issued === attempts.current &&
      current.current.scopeKey === scopeKey &&
      current.current.generation === served,
    [scopeKey, served],
  );

  /**
   * Classify one failed answer into the notice the block draws.
   *
   * The host's `code` is the classification: only a genuine engine refusal is
   * drawn as one, and a stale scope is its own sentence rather than "refused",
   * because the engine never saw the request.
   */
  const noticeOf = useCallback((error: EmbeddingFailure): EmbeddingResetNotice => {
    switch (error.code) {
      case "invalid-input":
      case "invalid-request":
      case "invalid-scope":
      case "scope-mismatch":
        return { kind: "stale", message: error.message };
      case "malformed-reply":
        return { kind: "failed", message: error.message };
      default:
        return { kind: "refused", message: error.message };
    }
  }, []);

  const preview = useCallback(() => {
    // A model target with no id matches nothing this page can name, so the
    // request is refused here even though the shared action would refuse it too.
    if (state.target === "model" && state.model.trim() === "") {
      dispatch({ type: "notice", notice: { kind: "model-required", message: "" } });
      return;
    }

    const issued = begin();
    const model = resetModelOf(state);

    dispatch({ type: "previewStarted" });

    void actions
      .resetSpace(
        scope,
        {
          target: state.target,
          // No `confirm` field at all: a preview is not a destructive intent.
          ...(model === null ? {} : { model }),
        },
        served,
      )
      .then((answer) => {
        if (!live(issued)) return;

        if (answer.ok) {
          // The capture is the contract between the two calls: the confirm names
          // these ids and nothing recomputes them later.
          dispatch({
            type: "previewLoaded",
            preview: {
              reading: answer.value,
              ids: answer.value.matched.map((fact) => fact.spaceId),
            },
          });
          return;
        }

        if (answer.kind === "target-changed") {
          dispatch({
            type: "changed",
            change: {
              expectedSpaces: answer.expectedSpaces,
              currentSpaces: answer.currentSpaces,
            },
          });
          return;
        }

        dispatch({ type: "failed", error: answer.error });
        dispatch({ type: "notice", notice: noticeOf(answer.error) });
      });
  }, [actions, begin, live, noticeOf, scope, state, served]);

  const confirm = useCallback(async (): Promise<void> => {
    const shown = state.preview;

    if (shown === null) return;

    const issued = begin();
    const model = resetModelOf(state);
    const target = state.target;

    let approved = false;

    try {
      approved = await actions.confirmResetSpace(
        scope,
        { target, model, matched: shown.reading.matched },
        served,
      );
    } catch {
      approved = false;
    }

    if (!live(issued)) return;

    if (!approved) {
      // A decline is not a failure: the reader answered, the engine was not
      // asked, and the preview stays so the reader can decide again.
      dispatch({ type: "notice", notice: { kind: "declined", message: "" } });
      return;
    }

    dispatch({ type: "confirmStarted" });

    const answer = await actions.resetSpace(
      scope,
      {
        target,
        ...(model === null ? {} : { model }),
        confirm: true,
        // The drawn set, verbatim: no filter, no re-sort, no re-derivation.
        expectedSpaces: shown.ids,
      },
      served,
    );

    if (!live(issued)) return;

    if (answer.ok) {
      dispatch({ type: "confirmSettled", reading: answer.value });

      if (answer.value.removedSpaces > 0 || answer.value.failedSpaces > 0) {
        onApplied.current?.(answer.value);
      }

      return;
    }

    if (answer.kind === "target-changed") {
      dispatch({
        type: "changed",
        change: { expectedSpaces: answer.expectedSpaces, currentSpaces: answer.currentSpaces },
      });
      return;
    }

    dispatch({ type: "failed", error: answer.error });
    dispatch({ type: "notice", notice: noticeOf(answer.error) });
  }, [actions, begin, live, noticeOf, scope, state, served]);

  return useMemo<EmbeddingResetController>(
    () => ({
      state,
      selectTarget(target) {
        dispatch({ type: "target", target });
      },
      setModel(model) {
        dispatch({ type: "model", model });
      },
      preview,
      confirm,
      cancel() {
        dispatch({ type: "cancel" });
      },
      dismissNotice() {
        dispatch({ type: "noticeCleared" });
      },
      busy: state.phase === "previewing" || state.phase === "confirming",
    }),
    [confirm, preview, state],
  );
}
