/**
 * The recall index's state vocabulary and the rules that turn a command answer
 * into a sentence.
 *
 * ## The one rule this file exists for
 *
 * A command answer is not a result. The measured engine behaviour includes a
 * cancel that is refused while the build keeps running, an enable that writes
 * the switch but leaves a running build alone, and a disable whose acknowledgement
 * says nothing about the build. So the surface never derives a state from an
 * acknowledgement: it re-reads the status and draws that. The functions here
 * encode the sentence that belongs beside the authoritative read, and the
 * cancel branch is written so the read wins in every combination -- including
 * the case where the request said it cancelled and the read still says running.
 *
 * ## Why the status key is state, not a render-time comparison only
 *
 * A render can happen between a scope prop changing and the effect that starts
 * the new read. Comparing the state's scope key with the prop's lets the hook
 * mask the previous agent's status during that frame, so a reader never sees one
 * agent's index under another agent's id. The state also carries the key so a
 * late answer can be discarded against the scope it was requested for, not
 * against whatever the prop says now.
 *
 * ## Why notices are a closed union
 *
 * A notice is a sentence with a tone, and the panel switches on the kind. A free
 * string would make every branch a guess and let an untranslated engine sentence
 * become UI copy; the union keeps the engine's own words in one field and every
 * other sentence in the copy map.
 */

import type {
  RecallAck,
  RecallBuildPhase,
  RecallFailure,
  RecallReadResult,
  RecallScope,
  RecallStatusView,
} from "./types.js";

/** One command the panel can send. */
export type RecallCommandKind = "enable" | "disable" | "build" | "cancel";

/** What the panel is waiting for, if anything. */
export type RecallBusy = "read" | RecallCommandKind;

/** The authoritative read, as a drawable state. */
export type RecallReadState =
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly status: RecallStatusView }
  | { readonly kind: "error"; readonly error: RecallFailure };

/** A sentence shown beside the authoritative read. */
export type RecallNotice =
  | { readonly kind: "enabled" }
  | { readonly kind: "disabled" }
  | { readonly kind: "enable-started-build" }
  | { readonly kind: "build-started" }
  | { readonly kind: "build-not-started"; readonly reason: string | null }
  | { readonly kind: "cancel-outcome"; readonly phase: RecallBuildPhase | null }
  | { readonly kind: "cancel-read-failed" }
  | { readonly kind: "action-failed"; readonly message: string | null };

/** The state a panel draws, before any copy is applied. */
export interface RecallIndexState {
  /** The scope this state was read for. */
  readonly scopeKey: string;
  /** The last authoritative read. */
  readonly read: RecallReadState;
  /** The request in flight, or `null`. */
  readonly busy: RecallBusy | null;
  /** The sentence that belongs beside the read, or `null`. */
  readonly notice: RecallNotice | null;
  /** Whether the inline cancel confirmation is open. */
  readonly cancelArmed: boolean;
}

/**
 * The key that identifies one read scope.
 *
 * Separate fields rather than a concatenation a caller could collide: both ids
 * are engine-generated and contain no separator this function introduces, and a
 * test pins distinct scopes to distinct keys.
 *
 * @param scope the scope a status belongs to
 * @returns a stable key
 */
export function scopeKeyOf(scope: RecallScope): string {
  return `${scope.agentId}\u0000${scope.conversationId}`;
}

/**
 * The state before the first read.
 *
 * @param scopeKey the scope being read
 * @returns a loading state for that scope
 */
export function initialRecallIndexState(scopeKey: string): RecallIndexState {
  return { scopeKey, read: { kind: "loading" }, busy: "read", notice: null, cancelArmed: false };
}

/**
 * Convert a read answer into a drawable state.
 *
 * @param result the host's answer
 * @returns a ready or error state
 */
export function readStateOf(result: RecallReadResult): RecallReadState {
  return result.ok
    ? { kind: "ready", status: result.status }
    : { kind: "error", error: result.error };
}

/**
 * Whether the surface has nothing to draw but the build affordance.
 *
 * "Empty" means every signal agrees there is no index yet: the switch is off,
 * there is no space, and no build has run. A disabled switch over an existing
 * space is not empty -- the vectors are still on disk and the reader can turn
 * the switch back on without a rebuild.
 *
 * @param status an authoritative status
 * @returns whether the empty block belongs on screen
 */
export function isIndexEmpty(status: RecallStatusView): boolean {
  return !status.enabled && status.space === null && status.build === null;
}

/**
 * Whether the status reports a build in flight.
 *
 * @param status an authoritative status
 * @returns whether the cancel and progress controls belong on screen
 */
export function isBuildRunning(status: RecallStatusView): boolean {
  return status.build?.phase === "running";
}

/**
 * The sentence that belongs beside a read after a command settled.
 *
 * The cancel branch is intentionally written before any acknowledgement check:
 * whatever the request said, the re-read decides. A request that reported
 * success while the read still says `running` produces the "still running"
 * sentence, and a request that reported refusal while the read says `cancelled`
 * produces the cancelled sentence. If the re-read failed, the only honest answer
 * is that the outcome is unconfirmed.
 *
 * @param kind the command that was sent
 * @param ack what the request itself reported
 * @param read the authoritative read that followed
 * @returns the notice, or `null` when the command has no sentence
 */
export function commandNotice(
  kind: RecallCommandKind,
  ack: RecallAck,
  read: RecallReadResult,
): RecallNotice | null {
  if (kind === "cancel") {
    if (!read.ok) {
      return { kind: "cancel-read-failed" };
    }

    return { kind: "cancel-outcome", phase: read.status.build?.phase ?? null };
  }

  if (!ack.ok) {
    return { kind: "action-failed", message: ack.error?.message ?? null };
  }

  switch (kind) {
    case "enable":
      return ack.started === true ? { kind: "enable-started-build" } : { kind: "enabled" };
    case "disable":
      return { kind: "disabled" };
    case "build":
      return ack.started === false
        ? { kind: "build-not-started", reason: ack.reason ?? null }
        : { kind: "build-started" };
  }
}

/**
 * Whether a notice is a cancellation warning that a later read can settle.
 *
 * Two notices belong to the moment a cancel was attempted rather than to the
 * index's lasting state: "the read still says running" and "the read failed, so
 * the outcome is unconfirmed". Once a later read reaches a definitive build
 * phase, both sentences describe an older read and would contradict the status
 * drawn beside them. Every other notice is left alone -- in particular an
 * `action-failed`, which is a real refusal and stays until the reader dismisses
 * it or another command replaces it.
 *
 * @param notice the notice currently shown
 * @returns whether a definitive read may clear it
 */
export function isTransientCancelNotice(notice: RecallNotice | null): boolean {
  if (notice === null) {
    return false;
  }

  return (
    (notice.kind === "cancel-outcome" && notice.phase === "running") ||
    notice.kind === "cancel-read-failed"
  );
}

/**
 * What a status read should do to the notice already on screen.
 *
 * A manual refresh is not a command, so it has no sentence of its own. It does
 * carry the answer to the only question a cancellation warning was asking,
 * though: when the read succeeds and the build is no longer running, the warning
 * is stale and is dropped. A read that still says `running` keeps the warning,
 * because retrying is still the right next step; a failed read keeps it too,
 * because nothing definitive arrived. A real error notice is never touched.
 *
 * @param previous the notice on screen
 * @param result the read that just answered
 * @returns the notice to show beside the new read
 */
export function noticeAfterRead(
  previous: RecallNotice | null,
  result: RecallReadResult,
): RecallNotice | null {
  if (!result.ok || !isTransientCancelNotice(previous)) {
    return previous;
  }

  return result.status.build?.phase === "running" ? previous : null;
}
