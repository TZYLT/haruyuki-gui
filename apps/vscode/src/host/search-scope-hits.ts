/**
 * What the host still proves about a search answer before it shows or opens it.
 *
 * ## Why an answer is re-checked at all
 *
 * A settled reading crosses two asynchronous seams before a reader can click a
 * row: the engine call that produced it, and the panel round trip that carried
 * it. The host's binding, its home and its child activation can all move across
 * those seams, and a click can arrive after any of them. The reading is
 * therefore re-checked against the facts in force at the moment it is used, and
 * the scope it was asked under is part of the check: a result from an agent the
 * applied scope does not cover is not a result this search may draw.
 *
 * ## Why there are two answers, not one
 *
 * A whole reading is re-checked as a unit: when the home, the activation or the
 * applied scope moved, every row describes an engine or a grant that is no
 * longer in force, and the whole answer is refused with one sentence rather than
 * narrowed into something that looks complete. A single hit is re-checked on its
 * own when a row is opened: the answer may be current while the row names an
 * agent outside the applied scope, or an id whose frame cannot be read, and
 * either is refused at that point without opening anything.
 *
 * ## Why a row outside the scope is dropped, not shown dimmed
 *
 * The page's reading already has one counter for rows the reader may not see.
 * An out-of-scope row is exactly that: this scope may not cover the agent it
 * names, so the row is subtracted and counted, never shown with a warning that
 * invites the click it must refuse. The result is that the reading a document
 * draws contains only hits the applied scope covers.
 *
 * ## Why the generation is compared, not stored per row
 *
 * Every row of one answer was produced under one activation. The answer is
 * re-checked against the activation in force; a row that survived is then as
 * current as the answer itself. Nothing here reads a clock or a row's own
 * timestamp.
 */

import type { SearchHitOpenOutcome, SearchHitRefusalReason } from "./search-hit-open.js";
import { sameSearchScope, searchScopeCovers, type SearchScope } from "./search-scope.js";

/* ------------------------------------------------------------------------- */
/* The facts a reading belongs to                                            */
/* ------------------------------------------------------------------------- */

/** The scope and activation one search answer was asked under. */
export interface SearchScopeAnswerContext {
  /** The scope the query was sent with. */
  readonly scope: SearchScope;
  /** The engine home the query was sent to. */
  readonly home: string;
  /** The child activation the query was sent under. */
  readonly generation: number;
}

/** The scope and activation in force now. */
export interface SearchScopeFacts {
  /** The applied scope, or `null` when the panel has no binding. */
  readonly scope: SearchScope | null;
  /** The home in force, or `null` when the host has none. */
  readonly home: string | null;
  /** The activation in force, or `null` when the host has none. */
  readonly generation: number | null;
}

/** The three ids a result row carries, as the engine reported them. */
export interface SearchScopeHitTarget {
  /** The agent the message's conversation belongs to. */
  readonly agentId: string;
  /** The conversation the message is in. */
  readonly conversationId: string;
  /** The message the row showed. */
  readonly messageId: string;
}

/** The reading fields this re-check reads and answers. */
export interface SearchScopeReading {
  /** The rows a search settled on, in the engine's order. */
  readonly hits: readonly unknown[];
  /** Rows the check dropped because this reader may not see them. */
  readonly hidden: number;
  /** Rows that could not be attributed to an agent and a conversation. */
  readonly unattributed: number;
}

/** Why one row or one answer cannot be used. */
export type ScopedReadingRefusalReason = "stale" | "scope-changed";

/** What a whole reading's re-check produced. */
export type SearchScopeReadingFilter<R extends SearchScopeReading> =
  | { readonly status: "kept"; readonly reading: R }
  | {
      readonly status: "refused";
      readonly reason: ScopedReadingRefusalReason;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/** Why one result cannot be opened. */
export type ScopedHitRefusalReason = "unreadable" | "stale" | "scope-changed" | "out-of-scope";

/** What one hit's re-check produced. */
export type SearchScopeHitVerdict =
  | { readonly ok: true; readonly target: SearchScopeHitTarget }
  | {
      readonly ok: false;
      readonly reason: ScopedHitRefusalReason;
      /** The host's own sentence; never empty. */
      readonly message: string;
    };

/* ------------------------------------------------------------------------- */
/* Reading ids                                                               */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns the non-blank string, or `null` */
function readId(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

/**
 * Read the triple one result row of a settled reading names.
 *
 * The row is the shared action's decoded hit, whose ids live under `triple`;
 * reading the engine's raw record here would be a second decode with its own
 * rules. A row whose triple is missing or blank answers `null` -- never a
 * partially filled triple.
 *
 * @param value one element of a reading's `hits`
 * @returns the triple, or `null` when the row cannot prove one
 */
export function readSearchScopeResultTarget(value: unknown): SearchScopeHitTarget | null {
  if (!isRecord(value)) return null;

  const triple = value["triple"];

  if (!isRecord(triple)) return null;

  return readTargetRecord(triple);
}

/**
 * Read the triple one open frame names.
 *
 * An open frame is not a reading row: the document posts the three ids at the
 * frame's top level (the same words the search page's own request family uses),
 * so this reads that shape and nothing beneath it.
 *
 * @param value whatever the open frame carried
 * @returns the triple, or `null` when it names none
 */
export function readSearchScopeHit(value: unknown): SearchScopeHitTarget | null {
  return isRecord(value) ? readTargetRecord(value) : null;
}

/**
 * @param record a record that should name the triple
 * @returns the triple, or `null` when any id is missing or blank
 */
function readTargetRecord(record: Record<string, unknown>): SearchScopeHitTarget | null {
  const agentId = readId(record["agentId"]);
  const conversationId = readId(record["conversationId"]);
  const messageId = readId(record["messageId"]);

  if (agentId === null || conversationId === null || messageId === null) return null;

  return { agentId, conversationId, messageId };
}

/* ------------------------------------------------------------------------- */
/* The sentences                                                             */
/* ------------------------------------------------------------------------- */

/** The sentence for a reading produced under an activation the host has left. */
const STALE_READING_TEXT =
  "The engine home or connection changed after this search ran, so its results are no longer " +
  "about the engine this panel is showing. Search again.";

/** The sentence for a reading produced under a scope that has since changed. */
const RESCOPED_READING_TEXT =
  "The search scope changed after this search ran, so its results no longer describe the scope " +
  "in force. Search again.";

/** The sentence for an open whose ids this build cannot read. */
const UNREADABLE_HIT_TEXT =
  "The result did not name an agent, a conversation and a message this host can read, so " +
  "nothing was opened.";

/** The sentence for an open captured under an activation the host has left. */
const STALE_HIT_TEXT =
  "The engine home or connection changed after this search ran, so this result is no longer " +
  "proven and nothing was opened.";

/** The sentence for an open captured under a scope that has since changed. */
const RESCOPED_HIT_TEXT =
  "The search scope changed after this search ran, so this result is no longer in the scope " +
  "this search covers, and nothing was opened.";

/**
 * The sentence one out-of-scope row shows when it is opened.
 *
 * @param target the row's triple
 * @returns the host's sentence naming the row and what the scope covers
 */
function outOfScopeText(target: SearchScopeHitTarget): string {
  return (
    `The result names agent ${target.agentId}, conversation ${target.conversationId}, ` +
    `message ${target.messageId}, but the applied search scope does not cover agent ` +
    `${target.agentId}, so nothing was opened.`
  );
}

/* ------------------------------------------------------------------------- */
/* The re-checks                                                             */
/* ------------------------------------------------------------------------- */

/**
 * Whether the answer still describes the engine and activation in force.
 *
 * @param context the answer's activation @param facts the activation in force
 * @returns whether they are the same activation
 */
function sameActivation(context: SearchScopeAnswerContext, facts: SearchScopeFacts): boolean {
  return facts.home === context.home && facts.generation === context.generation;
}

/**
 * Whether the answer still describes the scope in force.
 *
 * @param context the answer's scope @param facts the scope in force
 * @returns whether they cover the same agents
 */
function sameAppliedScope(context: SearchScopeAnswerContext, facts: SearchScopeFacts): boolean {
  return facts.scope !== null && sameSearchScope(context.scope, facts.scope);
}

/**
 * Re-check one settled reading against the facts in force.
 *
 * A stale or re-scoped answer is refused whole: every row of it belongs to an
 * engine or a grant that is no longer in force, and handing a document the rows
 * would paint results under a scope the reader is no longer in. A current answer
 * keeps the rows the applied scope covers, drops the rest, and counts both the
 * dropped and the unattributable rows in the reading's own counters.
 *
 * @param reading the reading a search settled to
 * @param context the scope and activation the search was sent under
 * @param facts the scope and activation in force now
 * @returns the reading to draw, or the refusal with the host's sentence
 */
export function filterSearchScopeReading<R extends SearchScopeReading>(
  reading: R,
  context: SearchScopeAnswerContext,
  facts: SearchScopeFacts,
): SearchScopeReadingFilter<R> {
  if (!sameActivation(context, facts)) {
    return { status: "refused", reason: "stale", message: STALE_READING_TEXT };
  }

  if (!sameAppliedScope(context, facts)) {
    return { status: "refused", reason: "scope-changed", message: RESCOPED_READING_TEXT };
  }

  const hits: unknown[] = [];
  let outOfScope = 0;
  let unattributed = 0;

  for (const row of reading.hits) {
    const target = readSearchScopeResultTarget(row);

    if (target === null) {
      unattributed += 1;

      continue;
    }

    if (!searchScopeCovers(context.scope, target.agentId)) {
      outOfScope += 1;

      continue;
    }

    hits.push(row);
  }

  return {
    status: "kept",
    reading: {
      ...reading,
      hits,
      hidden: reading.hidden + outOfScope,
      unattributed: reading.unattributed + unattributed,
    },
  };
}

/**
 * Re-check one result before anything is opened.
 *
 * The four questions are asked in the order a reader would ask them: is this a
 * requestable row at all, is the answer still about the engine in force, is it
 * still about the scope in force, and does that scope cover the agent the row
 * names. The row is handed back only when all four answers agree.
 *
 * @param hit whatever a document posted as the row to open
 * @param context the scope and activation the search was sent under
 * @param facts the scope and activation in force now
 * @returns the target to open, or the refusal with the host's sentence
 */
export function checkSearchScopeHit(
  hit: unknown,
  context: SearchScopeAnswerContext,
  facts: SearchScopeFacts,
): SearchScopeHitVerdict {
  const target = readSearchScopeHit(hit);

  if (target === null) {
    return { ok: false, reason: "unreadable", message: UNREADABLE_HIT_TEXT };
  }

  if (!sameActivation(context, facts)) {
    return { ok: false, reason: "stale", message: STALE_HIT_TEXT };
  }

  if (!sameAppliedScope(context, facts)) {
    return { ok: false, reason: "scope-changed", message: RESCOPED_HIT_TEXT };
  }

  if (!searchScopeCovers(context.scope, target.agentId)) {
    return { ok: false, reason: "out-of-scope", message: outOfScopeText(target) };
  }

  return { ok: true, target };
}

/* ------------------------------------------------------------------------- */
/* The opening gate                                                          */
/* ------------------------------------------------------------------------- */

/** What one gated open needs. */
export interface ScopedHitOpenPorts {
  /** The scope and activation in force, read at call time. */
  readonly facts: () => SearchScopeFacts;
  /** The committed opener, called only after the re-check passes. */
  readonly open: (target: SearchScopeHitTarget) => Promise<SearchHitOpenOutcome>;
}

/**
 * Read the facts in force, treating a throwing port as "nothing is known".
 *
 * Unknown facts are not permissive: an unreadable home or activation compares
 * unequal to every captured answer, so the gate refuses rather than opens.
 *
 * @param ports the ports the open is gated through
 * @returns the facts, or an empty set when the port failed
 */
function safeFacts(ports: ScopedHitOpenPorts): SearchScopeFacts {
  try {
    return ports.facts();
  } catch {
    return { scope: null, home: null, generation: null };
  }
}

/**
 * Re-check one row and then hand it to the committed opener.
 *
 * The opener is called at most once and only for a row the gate proved. A
 * refusal is reported in the committed opener's own outcome shape, so the caller
 * does not need a second failure type: the page's failure family already draws
 * a refusal's sentence verbatim.
 *
 * @param hit whatever a document posted as the row to open
 * @param context the scope and activation the search was sent under
 * @param ports the facts in force and the committed opener
 * @returns what the open did
 */
export async function openScopedSearchHit(
  hit: unknown,
  context: SearchScopeAnswerContext,
  ports: ScopedHitOpenPorts,
): Promise<SearchHitOpenOutcome> {
  const verdict = checkSearchScopeHit(hit, context, safeFacts(ports));

  if (!verdict.ok) {
    const reason: SearchHitRefusalReason =
      verdict.reason === "unreadable" ? "unreadable" : "unverifiable";

    return { status: "refused", reason, message: verdict.message };
  }

  return ports.open(verdict.target);
}
