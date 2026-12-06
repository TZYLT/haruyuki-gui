/**
 * The vector-space reset: the destructive settings action and its preview.
 *
 * ## Why this is not one more verb in the settings module
 *
 * The other nine vector-index verbs read or write one stored value and end in a
 * read-back. This one is a preview/confirm pair over a *set* of spaces: asking
 * for it without `confirm` resolves the target and deletes nothing, and the call
 * that does delete has to name the set the reader was shown. That pair is a
 * different shape, and keeping it beside the module rather than inside it keeps
 * both under the source-file limit.
 *
 * ## The rules this module keeps
 *
 * - **A preview sends no destructive intent.** The request carries no `confirm`
 *   field at all, and a reply that claims a removal for a preview is unreadable
 *   rather than trusted.
 * - **The confirmed set is the caller's.** The caller supplies the ids the
 *   preview returned; this module forwards them verbatim and never derives a set
 *   of its own from the target.
 * - **A changed target is a fact, not a failure.** The engine refuses the whole
 *   call with `embedding_space_reset_target_changed` and nothing deleted. The two
 *   id sets it answers are decoded and handed back as their own arm, so a page can
 *   say "the target changed; preview again" instead of drawing a generic refusal.
 * - **A model target needs a model id.** Without one the request names nothing to
 *   match, so it is refused before it is sent, and a model id on any other target
 *   is refused as well: the contract allows it only for `model`.
 * - **An empty target is stated.** `nothing_deleted` is decoded and enforced
 *   against the counts, because "removed 0" and "there was nothing to remove" are
 *   different sentences.
 *
 * No wire id appears below: the request names the capability, and the send path
 * resolves the wire. The reply's field names are the contract's own.
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import { asRecord, readCount, readText } from "./recall-evidence.js";
import { boundedId, type EmbeddingDecoded } from "./embedding-settings-codec.js";
import {
  bindScope,
  failure,
  malformed,
  mutationRefusal,
  sendCommand,
  type EmbeddingCommandPort,
  type EmbeddingFailure,
  type EmbeddingScope,
} from "./embedding-settings.js";

/* What the page sees ------------------------------------------------------- */

/** Which stored spaces the reset addresses. */
export type EmbeddingSpaceResetTarget = "current" | "model" | "all";

/** One stored space the engine matched, with the model it recorded. */
export interface EmbeddingSpaceResetFact {
  readonly spaceId: string;
  /** The model id the space's own metadata recorded, or `null` when unreadable. */
  readonly model: string | null;
}

/** What one preview or confirm answered. */
export interface EmbeddingSpaceResetReading {
  /** Every space the target addressed before the call, in the engine's order. */
  readonly matched: readonly EmbeddingSpaceResetFact[];
  /** Spaces this call removed; zero for a preview. */
  readonly removedSpaces: number;
  /** Spaces the engine could not fully remove; a retry finishes the cleanup. */
  readonly failedSpaces: number;
  /** The ids of those spaces. */
  readonly failedSpaceIds: readonly string[];
  /** True when the target addressed nothing, or nothing was removed. */
  readonly nothingDeleted: boolean;
  /** Spaces still stored for this agent after the call. */
  readonly remainingSpaces: number;
  /** Whether the space the current settings address exists after the call. */
  readonly currentSpaceExists: boolean;
  /** True when the space the current settings address was removed. */
  readonly requiresRebuild: boolean;
  /** True when a destructive call still needs `confirm: true`. */
  readonly requiresConfirmation: boolean;
  /** The engine's own words for what a confirmed call would delete. */
  readonly preview: string | null;
}

/**
 * One answer to the reset.
 *
 * The `target-changed` arm is deliberately not folded into the failure arm: the
 * engine deleted nothing and stated the two id sets, and a page that reduced that
 * to "refused" would have dropped the only actionable part of the answer.
 */
export type EmbeddingSpaceResetAnswer =
  | { readonly ok: true; readonly value: EmbeddingSpaceResetReading }
  | {
      readonly ok: false;
      readonly kind: "target-changed";
      /** The ids the confirm named. */
      readonly expectedSpaces: readonly string[];
      /** The ids the target addresses now. */
      readonly currentSpaces: readonly string[];
      readonly message: string;
      readonly engineText: string;
    }
  | { readonly ok: false; readonly kind: "failed"; readonly error: EmbeddingFailure };

/** The reset requests a settings page sends. */
export interface EmbeddingSpaceResetRequest {
  readonly target: EmbeddingSpaceResetTarget;
  /** Required for `model`, refused for the other targets. */
  readonly model?: string;
  /** `true` is the destructive call; absent or `false` asks for the preview. */
  readonly confirm?: boolean;
  /** The preview's matched ids, forwarded verbatim; required when confirming. */
  readonly expectedSpaces?: readonly string[];
}

/* The command port --------------------------------------------------------- */

/** The one action this module publishes. */
export interface EmbeddingSpaceResetActions {
  /**
   * Preview or confirm one reset.
   *
   * The action never rejects: every path, including the engine's changed-target
   * refusal and a port that threw, settles as an arm of
   * {@link EmbeddingSpaceResetAnswer}.
   */
  readonly resetSpace: (
    scope: EmbeddingScope,
    request: EmbeddingSpaceResetRequest,
  ) => Promise<EmbeddingSpaceResetAnswer>;
}

/** The engine's changed-target token, as the contract spells it. */
export const EMBEDDING_SPACE_RESET_TARGET_CHANGED = "embedding_space_reset_target_changed";

/** The most ids one confirm may carry; the contract's own boundary. */
export const EMBEDDING_SPACE_RESET_MAX_EXPECTED = 100;

/* Request validation ------------------------------------------------------- */

/** The targets the contract declares. */
const RESET_TARGETS: ReadonlySet<string> = new Set(["current", "model", "all"]);

/** One validated request, ready for the wire. */
interface TypedResetRequest {
  readonly target: EmbeddingSpaceResetTarget;
  readonly model: string | null;
  readonly confirm: boolean;
  readonly expectedSpaces: readonly string[] | null;
}

/** The result of typing one caller request. */
type TypedReset =
  | { readonly ok: true; readonly request: TypedResetRequest }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/** Read one space id the engine answered, or `null` when it is not one. */
function spaceIdOf(value: unknown, label: string): string | null {
  const id = boundedId(value, label);

  return id.ok ? id.value : null;
}

/** Read one id list the engine answered. */
function decodeIdList(value: unknown, label: string): EmbeddingDecoded<readonly string[]> {
  if (!Array.isArray(value)) return { ok: false, problem: "space" };

  const ids: string[] = [];

  for (const entry of value) {
    const id = spaceIdOf(entry, label);

    if (id === null) return { ok: false, problem: "space" };

    ids.push(id);
  }

  return { ok: true, value: ids };
}

/**
 * Type one caller request.
 *
 * Nothing is defaulted: a model target without an id would match the spaces of
 * every recorded model or of none, and either answer is worse than a refusal.
 *
 * @param request the caller's request
 * @returns the wire-shaped request, or the refusal
 */
function typeRequest(request: EmbeddingSpaceResetRequest): TypedReset {
  if (request === null || typeof request !== "object") {
    return { ok: false, error: failure("invalid-input", "a reset request is required") };
  }

  if (typeof request.target !== "string" || !RESET_TARGETS.has(request.target)) {
    return {
      ok: false,
      error: failure("invalid-input", "a reset target is current, model or all"),
    };
  }

  if (request.confirm !== undefined && typeof request.confirm !== "boolean") {
    return { ok: false, error: failure("invalid-input", "the confirmation flag takes a boolean") };
  }

  const confirm = request.confirm === true;

  let model: string | null = null;

  if (request.model !== undefined) {
    const typed = boundedId(request.model, "a model id");

    if (!typed.ok) return { ok: false, error: failure("invalid-input", typed.message) };

    if (request.target !== "model") {
      return {
        ok: false,
        error: failure("invalid-input", "a model id is only meaningful for the model target"),
      };
    }

    model = typed.value;
  }

  if (request.target === "model" && model === null) {
    return {
      ok: false,
      error: failure("invalid-input", "a model target requires a model id"),
    };
  }

  let expectedSpaces: readonly string[] | null = null;

  if (request.expectedSpaces !== undefined) {
    if (!Array.isArray(request.expectedSpaces)) {
      return {
        ok: false,
        error: failure("invalid-input", "the expected spaces are a list of space ids"),
      };
    }

    if (request.expectedSpaces.length > EMBEDDING_SPACE_RESET_MAX_EXPECTED) {
      return {
        ok: false,
        error: failure(
          "invalid-input",
          `a confirm may name at most ${String(EMBEDDING_SPACE_RESET_MAX_EXPECTED)} space ids`,
        ),
      };
    }

    const ids: string[] = [];

    for (const entry of request.expectedSpaces) {
      const typed = boundedId(entry, "an expected space id");

      if (!typed.ok) return { ok: false, error: failure("invalid-input", typed.message) };

      ids.push(typed.value);
    }

    expectedSpaces = ids;
  }

  // The engine refuses a confirm without them at its own parse boundary; this is
  // the same rule stated before a frame leaves, so the caller sees why.
  if (confirm && (expectedSpaces === null || expectedSpaces.length === 0)) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        "a confirmed reset has to name the space ids the preview returned",
      ),
    };
  }

  return { ok: true, request: { target: request.target, model, confirm, expectedSpaces } };
}

/** The wire body for one typed request; an absent field is left out. */
function bodyOf(request: TypedResetRequest): CapabilityInput<"settings.resetRecallSpace"> {
  return {
    target: request.target,
    ...(request.model === null ? {} : { model: request.model }),
    ...(request.confirm ? { confirm: true } : {}),
    ...(request.expectedSpaces === null ? {} : { expected_spaces: [...request.expectedSpaces] }),
  };
}

/* Reply decoding ----------------------------------------------------------- */

/** Read one matched-space fact list. */
function decodeFacts(value: unknown): EmbeddingDecoded<readonly EmbeddingSpaceResetFact[]> {
  if (!Array.isArray(value)) return { ok: false, problem: "space" };

  const facts: EmbeddingSpaceResetFact[] = [];

  for (const entry of value) {
    const record = asRecord(entry);

    if (record === null) return { ok: false, problem: "space" };

    const spaceId = spaceIdOf(record["space_id"], "a matched space id");

    if (spaceId === null) return { ok: false, problem: "space" };

    const model = record["model"];

    if (model !== null && model !== undefined && typeof model !== "string") {
      return { ok: false, problem: "space" };
    }

    facts.push({ spaceId, model: typeof model === "string" ? model : null });
  }

  return { ok: true, value: facts };
}

/** Read the booleans and counts every reply carries. */
type ResetCounts = Omit<
  EmbeddingSpaceResetReading,
  "matched" | "failedSpaceIds" | "requiresConfirmation" | "preview"
>;

/** The result of reading the shared reply fields. */
type CountsOutcome =
  | { readonly ok: true; readonly counts: ResetCounts }
  | { readonly ok: false; readonly problem: "payload" };

/** Read the six members every reset reply states. */
function countsOf(record: Record<string, unknown>): CountsOutcome {
  const removedSpaces = readCount(record["removed_spaces"]);
  const failedSpaces = readCount(record["failed_spaces"]);
  const remainingSpaces = readCount(record["remaining_spaces"]);
  const nothingDeleted = record["nothing_deleted"];
  const currentSpaceExists = record["current_space_exists"];
  const requiresRebuild = record["requires_rebuild"];

  if (
    removedSpaces === null ||
    failedSpaces === null ||
    remainingSpaces === null ||
    typeof nothingDeleted !== "boolean" ||
    typeof currentSpaceExists !== "boolean" ||
    typeof requiresRebuild !== "boolean"
  ) {
    return { ok: false, problem: "payload" };
  }

  return {
    ok: true,
    counts: {
      removedSpaces,
      failedSpaces,
      remainingSpaces,
      nothingDeleted,
      currentSpaceExists,
      requiresRebuild,
    },
  };
}

/** The outcome of decoding one successful reply. */
type ReadingOutcome =
  | { readonly ok: true; readonly reading: EmbeddingSpaceResetReading }
  | { readonly ok: false; readonly error: EmbeddingFailure };

/**
 * Decode one successful reply.
 *
 * @param record the reply record
 * @param confirming whether this answer belongs to the destructive call
 * @returns the reading, or the failure that replaced it
 */
function readingOf(record: Record<string, unknown>, confirming: boolean): ReadingOutcome {
  const facts = decodeFacts(record["matched"]);

  if (!facts.ok) return { ok: false, error: malformed(facts.problem) };

  const failedIds = decodeIdList(record["failed_space_ids"], "a failed space id");

  if (!failedIds.ok) return { ok: false, error: malformed(failedIds.problem) };

  const counts = countsOf(record);

  if (!counts.ok) return { ok: false, error: malformed(counts.problem) };

  const { removedSpaces, failedSpaces, nothingDeleted } = counts.counts;

  // A preview deleted nothing by definition; a reply that says otherwise is not
  // an answer this build can read, and a page must not draw it as a removal.
  if (!confirming && removedSpaces !== 0) {
    return { ok: false, error: malformed("payload") };
  }

  if (removedSpaces + failedSpaces > facts.value.length) {
    return { ok: false, error: malformed("payload") };
  }

  // "Nothing was deleted" is the count's own statement; two spellings that
  // disagree would leave the page choosing which one to believe.
  if (nothingDeleted !== (removedSpaces === 0 && failedSpaces === 0)) {
    return { ok: false, error: malformed("payload") };
  }

  const requiresConfirmation = record["requires_confirmation"];
  const preview = record["preview"];

  if (requiresConfirmation !== undefined && typeof requiresConfirmation !== "boolean") {
    return { ok: false, error: malformed("payload") };
  }

  if (preview !== undefined && preview !== null && typeof preview !== "string") {
    return { ok: false, error: malformed("payload") };
  }

  return {
    ok: true,
    reading: {
      matched: facts.value,
      ...counts.counts,
      failedSpaceIds: failedIds.value,
      requiresConfirmation: requiresConfirmation === true,
      preview: typeof preview === "string" ? preview : null,
    },
  };
}

/** The failure for a changed-target refusal this build cannot read. */
function changedTargetFailure(): EmbeddingSpaceResetAnswer {
  return { ok: false, kind: "failed", error: malformed("payload") };
}

/**
 * Decode the engine's changed-target refusal.
 *
 * Both id lists are required facts: the engine refuses the whole call and deleted
 * nothing, and a reader needs the confirmed set beside the set the target
 * addresses now to decide whether to preview again.
 *
 * @param record the refusal record
 * @returns the changed-target arm, or the failure that replaced it
 */
function changedTargetOf(record: Record<string, unknown>): EmbeddingSpaceResetAnswer {
  const removedSpaces = record["removed_spaces"];

  if (removedSpaces !== undefined && removedSpaces !== 0) return changedTargetFailure();

  const expected = decodeIdList(record["expected_spaces"], "an expected space id");

  if (!expected.ok) return changedTargetFailure();

  const current = decodeIdList(record["current_spaces"], "a current space id");

  if (!current.ok) return changedTargetFailure();

  return {
    ok: false,
    kind: "target-changed",
    expectedSpaces: expected.value,
    currentSpaces: current.value,
    message:
      "the target changed between the preview and the confirm; nothing was deleted, so preview it again",
    engineText: EMBEDDING_SPACE_RESET_TARGET_CHANGED,
  };
}

/* The factory -------------------------------------------------------------- */

/**
 * Build the reset action over one scoped channel.
 *
 * The returned object captures the port and nothing else: no target is cached, no
 * preview is remembered and no command is retried, so the caller's confirmed set
 * is the only set this module ever sends.
 *
 * @param port the engine client surface (or a shell adapter) for one agent
 * @returns the reset action
 */
export function createEmbeddingSpaceResetActions(
  port: EmbeddingCommandPort,
): EmbeddingSpaceResetActions {
  /** The capability this module names; the wire id stops at the send path. */
  const capability: CapabilityName = "settings.resetRecallSpace";

  return {
    async resetSpace(scope, request) {
      const bound = bindScope(port, scope);

      if (!bound.ok) return { ok: false, kind: "failed", error: bound.error };

      const typed = typeRequest(request);

      if (!typed.ok) return { ok: false, kind: "failed", error: typed.error };

      const outcome = await sendCommand(
        port,
        capability,
        bodyOf(typed.request),
        bound.runtime,
        false,
      );

      if (!outcome.ok) return { ok: false, kind: "failed", error: outcome.error };

      const record = asRecord(outcome.data);

      if (record === null) {
        return { ok: false, kind: "failed", error: malformed("payload") };
      }

      if (record["success"] === false) {
        const engineText = readText(record["error"]);

        if (engineText === EMBEDDING_SPACE_RESET_TARGET_CHANGED) {
          return changedTargetOf(record);
        }

        return {
          ok: false,
          kind: "failed",
          error: mutationRefusal(engineText, "the engine refused to reset the vector space"),
        };
      }

      const reading = readingOf(record, typed.request.confirm);

      return reading.ok
        ? { ok: true, value: reading.reading }
        : { ok: false, kind: "failed", error: reading.error };
    },
  };
}
