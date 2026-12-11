/**
 * Reading the two date bounds a reader types into the shared search form.
 *
 * ## What is proven here, and what is deliberately not
 *
 * Two things are checked before a search is sent: every non-blank bound reads
 * as a date, and a readable pair is ordered. Both are the shared request
 * builder's own rules -- the engine ignores a bound it cannot parse, which
 * silently widens the search to everything -- so a form that skipped them would
 * spend a round trip to learn a fact it can state at once.
 *
 * The value is never converted. No clock, no locale and no timezone rule lives
 * here: the engine's `start_date` / `end_date` spelling is forwarded exactly as
 * typed, which is what the request type documents. A pair that agrees exactly is
 * a legal one-instant window, and only the engine decides whether an endpoint
 * falls inside a range.
 *
 * `Date.parse` is the readability rule because it is the engine's own: a bound
 * the backend cannot read is the bound this form must refuse rather than send.
 */

/** Longest bound the form forwards; mirrors the shared request's ceiling. */
export const MAX_SEARCH_DATE_CHARS = 64;

/** Why a pair of date inputs cannot be sent. */
export type SearchDateProblem =
  /** A non-blank bound is not a date. */
  | "unreadable"
  /** Both bounds are readable and the start is later than the end. */
  | "reversed";

/** One readable pair; a blank field is absent rather than empty. */
export interface SearchDateRange {
  /** The lower bound, unchanged, when the reader stated one. */
  readonly startDate?: string;
  /** The upper bound, unchanged, when the reader stated one. */
  readonly endDate?: string;
}

/** What reading the form's two date fields produced. */
export type SearchDateReading =
  | { readonly ok: true; readonly range: SearchDateRange }
  | { readonly ok: false; readonly problem: SearchDateProblem };

/** One read bound: absent for a blank field, or the value to forward. */
type BoundReading =
  { readonly ok: true; readonly value: string | undefined } | { readonly ok: false };

/**
 * Read one field.
 *
 * A blank field is an absent bound, not an empty string: the request type
 * distinguishes the two and the host must not send a bound nobody stated. A
 * value longer than the transport's room or one `Date.parse` cannot read is
 * refused here, because the engine would ignore it.
 *
 * @param value the raw field value
 * @returns the value to forward, absent, or a refusal
 */
function readBound(value: string): BoundReading {
  const trimmed = value.trim();

  if (trimmed === "") return { ok: true, value: undefined };
  if (trimmed.length > MAX_SEARCH_DATE_CHARS) return { ok: false };
  if (Number.isNaN(Date.parse(trimmed))) return { ok: false };

  return { ok: true, value: trimmed };
}

/**
 * Read the two date fields as one request range.
 *
 * The order check runs only when both bounds are present: a half-open range
 * cannot be reversed, and inventing the missing end would be a clock rule this
 * module does not own.
 *
 * @param start the lower field's raw value
 * @param end the upper field's raw value
 * @returns the range to send, or the one problem that stops it
 */
export function readSearchDateRange(start: string, end: string): SearchDateReading {
  const lower = readBound(start);
  const upper = readBound(end);

  if (!lower.ok || !upper.ok) return { ok: false, problem: "unreadable" };

  const startDate = lower.value;
  const endDate = upper.value;

  if (
    startDate !== undefined &&
    endDate !== undefined &&
    Date.parse(startDate) > Date.parse(endDate)
  ) {
    return { ok: false, problem: "reversed" };
  }

  return {
    ok: true,
    range: {
      ...(startDate === undefined ? {} : { startDate }),
      ...(endDate === undefined ? {} : { endDate }),
    },
  };
}
