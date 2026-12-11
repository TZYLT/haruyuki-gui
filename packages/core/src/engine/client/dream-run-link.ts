/**
 * Linking a recorded dream run to the hidden conversation it wrote into.
 *
 * ## Why a run needs a link at all
 *
 * The dream status reports a finished run as a run id, a status and two
 * instants; it names no conversation. The transcript a reader wants lives in a
 * hidden conversation whose provenance carries the run's own record, so the link
 * has to be read from the listing rather than assumed from the id. Two runs are
 * two conversations, and a surface that guessed would open the wrong night.
 *
 * ## The two ways a record is found
 *
 * - **By run id.** The hidden row's provenance block states the run id it was
 *   written for. That is an exact match and the only one that is not a search.
 * - **By origin and time, as a fallback.** A record whose block could not be read
 *   still has an origin word and a run start, so a dream row starting when the
 *   reference run started (within {@link DREAM_RUN_TIME_WINDOW_MS}) is the same
 *   run. A row with no origin word is never matched this way: without the engine
 *   saying it is a dream record, the time alone is a guess.
 *
 * ## Why the pages are walked here
 *
 * A run old enough to be off the first page is still a run whose transcript the
 * reader asked for. The walk follows the cursor the listing reports, stops when
 * the listing says there is no next page, and stops again on a cursor that did
 * not advance so a backend that ignores the cursor cannot make it loop.
 *
 * ## What a failure means
 *
 * `not-recorded` is a fact about the engine, stated as one: no hidden record in
 * the pages that exist matches this run. The record was not created, was deleted,
 * or is no longer hidden, and this module does not choose among those.
 */

import type {
  HiddenConversationView,
  HiddenListRequest,
  HiddenListSettled,
} from "./hidden-transcript.js";

/* ------------------------------------------------------------------------- */
/* Bounds and vocabulary                                                     */
/* ------------------------------------------------------------------------- */

/**
 * Longest id this module forwards; ids are opaque and are only bounded.
 *
 * Local rather than imported from the listing module: this module is reachable
 * from a type-only import of the dream surface, and a value import would pull
 * the listing's whole transport chain into a page bundle that only needs the
 * types.
 */
const DREAM_RUN_LINK_MAX_ID_CHARS = 256;

/** How far a record's start may sit from the reference run's start. */
export const DREAM_RUN_TIME_WINDOW_MS = 60_000;

/** How many listing pages one lookup walks before it reports "not recorded". */
export const DREAM_RUN_LINK_MAX_PAGES = 20;

/** The refusals this module decides on. */
export const DREAM_RUN_LINK_FAILURE_CODES = [
  /** The agent id or the run reference cannot address a record. */
  "invalid-request",
  /** The hidden listing answered with a failure; its sentence is carried. */
  "list-refused",
  /** No hidden record in the pages that exist matches the run. */
  "not-recorded",
] as const;

/** One classification a caller can branch on. */
export type DreamRunLinkFailureCode = (typeof DREAM_RUN_LINK_FAILURE_CODES)[number];

/** One failed lookup. */
export interface DreamRunLinkFailure {
  readonly code: DreamRunLinkFailureCode;
  /** A sentence for a reader; the listing's own text when it wrote one. */
  readonly message: string;
}

/* ------------------------------------------------------------------------- */
/* The reference and the answer                                              */
/* ------------------------------------------------------------------------- */

/** A finished run as the status reading reported it. */
export interface DreamRunReference {
  /** The engine's run id. Never empty in a request. */
  readonly runId: string;
  /** Milliseconds since the epoch, as the run record states it. */
  readonly startedAt: number;
  /** Milliseconds since the epoch, or `null` when the run never ended. */
  readonly endedAt: number | null;
}

/** One lookup request. */
export interface DreamRunLinkRequest {
  /** The agent whose hidden records are read. Never empty. */
  readonly agentId: string;
  /** The run to find a transcript for. */
  readonly run: DreamRunReference;
}

/** The listing the lookup walks. */
export interface DreamRunLinkPorts {
  readonly list: (request: HiddenListRequest) => Promise<HiddenListSettled>;
}

/** Which rule selected the conversation. */
export type DreamRunLinkMatch = "run-id" | "origin-and-time";

/** The answer to one lookup. */
export type DreamRunLinkSettled =
  | {
      readonly ok: true;
      /** The agent asked about; an answer for another one must be dropped. */
      readonly agentId: string;
      /** The conversation holding the run's transcript. */
      readonly conversationId: string;
      /** The rule that selected it. */
      readonly matchedBy: DreamRunLinkMatch;
    }
  | { readonly ok: false; readonly failure: DreamRunLinkFailure };

/* ------------------------------------------------------------------------- */
/* Reading a listing                                                         */
/* ------------------------------------------------------------------------- */

/** The sentence for a reference this module cannot use. */
const INVALID_REFERENCE = "The run or the agent id cannot be used to find a transcript.";

/** The sentence for a listing that refused. */
const LIST_REFUSED = "The hidden records could not be read.";

/** The sentence for a run no hidden record knows about. */
const NOT_RECORDED =
  "No hidden conversation records that run; it may have been deleted or may no longer be hidden.";

/** A non-empty string of at most `max` characters, or `null`. */
function boundedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/** An epoch-millisecond instant, or `null` when the value is not one. */
function instantOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Whether one row is the run the reference names, by id.
 *
 * `origin` must be the dream word, or `unknown` with a run block that names the
 * same id: the block is the engine's record of a run, while an origin word of
 * `reflection` states a different kind of record and is never overridden by an
 * id.
 *
 * @param row one hidden record
 * @param run the reference
 * @returns whether the row is that run
 */
function sameRun(row: HiddenConversationView, run: DreamRunReference): boolean {
  if (row.runId !== run.runId) return false;

  return row.origin === "dream" || (row.origin === "unknown" && row.runId !== null);
}

/**
 * How far a row's start sits from the reference run's start, or `null`.
 *
 * Only a row the engine called a dream record qualifies, and only with both
 * starts reported: a row that never stated when it started cannot be placed in
 * the window without inventing an instant.
 *
 * @param row one hidden record
 * @param run the reference
 * @returns the absolute distance in milliseconds, or `null` when it is not a match
 */
function distanceByOriginAndTime(
  row: HiddenConversationView,
  run: DreamRunReference,
): number | null {
  if (row.origin !== "dream" || row.startedAt === null) return null;

  const distance = Math.abs(row.startedAt - run.startedAt);

  return distance <= DREAM_RUN_TIME_WINDOW_MS ? distance : null;
}

/**
 * Pick the matching row from one page, preferring an exact run id.
 *
 * @param rows one page of hidden records
 * @param run the reference
 * @returns the match, or `null` when this page does not hold it
 */
function matchIn(
  rows: readonly HiddenConversationView[],
  run: DreamRunReference,
): { readonly row: HiddenConversationView; readonly matchedBy: DreamRunLinkMatch } | null {
  const byRunId = rows.find((row) => sameRun(row, run));

  if (byRunId !== undefined) return { row: byRunId, matchedBy: "run-id" };

  let nearest: { readonly row: HiddenConversationView; readonly distance: number } | null = null;

  for (const row of rows) {
    const distance = distanceByOriginAndTime(row, run);

    if (distance === null) continue;
    if (nearest === null || distance < nearest.distance) nearest = { row, distance };
  }

  return nearest === null ? null : { row: nearest.row, matchedBy: "origin-and-time" };
}

/**
 * Read the reference out of an untrusted request.
 *
 * @param value the caller's value
 * @returns the request, or `null` when it cannot address a lookup
 */
function requestOf(value: unknown): DreamRunLinkRequest | null {
  try {
    const request = value as Record<string, unknown> | null;

    if (request === null || typeof request !== "object") return null;

    const agentId = boundedText(request["agentId"], DREAM_RUN_LINK_MAX_ID_CHARS);
    const run = request["run"] as Record<string, unknown> | null;
    const runId =
      run === null || typeof run !== "object"
        ? null
        : boundedText(run["runId"], DREAM_RUN_LINK_MAX_ID_CHARS);
    const startedAt = run === null || typeof run !== "object" ? null : instantOf(run["startedAt"]);

    if (agentId === null || runId === null || startedAt === null) return null;

    const endedAt = run === null || typeof run !== "object" ? null : instantOf(run["endedAt"]);

    return { agentId, run: { runId, startedAt, endedAt } };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* The lookup                                                                */
/* ------------------------------------------------------------------------- */

/**
 * Find the hidden conversation that holds one run's transcript.
 *
 * @param ports the hidden listing the host injects
 * @param request the agent and the run to find
 * @returns the conversation and the rule that found it, or why none was found
 */
export async function resolveDreamRunTranscript(
  ports: DreamRunLinkPorts,
  request: DreamRunLinkRequest,
): Promise<DreamRunLinkSettled> {
  const checked = requestOf(request);

  if (checked === null) {
    return { ok: false, failure: { code: "invalid-request", message: INVALID_REFERENCE } };
  }

  let after: string | null = null;

  for (let page = 0; page < DREAM_RUN_LINK_MAX_PAGES; page += 1) {
    const listed = await ports.list({ agentId: checked.agentId, after });

    if (!listed.ok) {
      return {
        ok: false,
        failure: {
          code: "list-refused",
          message: listed.failure.message === "" ? LIST_REFUSED : listed.failure.message,
        },
      };
    }

    const match = matchIn(listed.conversations, checked.run);

    if (match !== null) {
      return {
        ok: true,
        agentId: checked.agentId,
        conversationId: match.row.id,
        matchedBy: match.matchedBy,
      };
    }

    // A cursor that names the page just read asks for it again: the listing
    // ignored it, so the walk stops here rather than reading the same page
    // until the page count runs out.
    if (listed.nextCursor === null || listed.nextCursor === after) break;

    after = listed.nextCursor;
  }

  return { ok: false, failure: { code: "not-recorded", message: NOT_RECORDED } };
}
