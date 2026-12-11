/**
 * Reading one renderer payload as a search request.
 *
 * ## What this module owns
 *
 * The route's input contract: the fields a page may state, the bounds they have
 * to respect, and the one spelling the wire uses. It is pure and total -- any
 * object, including a malformed one, is either a request or `null` -- so the
 * route can refuse a bad payload before it looks at a claim, an engine or a
 * scope.
 *
 * ## Why a known field of the wrong type refuses the whole request
 *
 * Unknown members are ignored: a page may grow a field before this route knows
 * it, and dropping a request over a newer one would be a version check nobody
 * asked for. A *known* member of the wrong type is a caller bug, and reading it
 * with a fallback would be this route deciding something the page did not state
 * -- `all_agents: "yes"` coerced to `false` is a narrowing the reader never
 * asked for, and coerced to `true` is a widening nobody granted. `all_agents` is
 * therefore read strictly: only a literal boolean is accepted.
 *
 * ## What this module does not decide
 *
 * What a date means, whether it parses and whether the pair is ordered belong to
 * the shared action, which refuses an unusable bound before it is sent. Only the
 * transport's room is checked here, because a bound longer than the frame is a
 * caller bug that no far end can answer.
 */

import type { MessageSearchMode } from "./message-search-reading.js";
import { isRecord, readClaim, type MessageSearchClaim } from "./message-search-claim.js";
import { SEARCH_MODES } from "./message-search-reading.js";

/** Longest query this route forwards. */
const MAX_QUERY_CHARS = 4096;

/** Longest date bound this route forwards; the action owns what a date means. */
const MAX_DATE_CHARS = 64;

/** One decoded search request, in the spelling the capability documents. */
export interface MessageSearchIpcRequest {
  readonly query: string;
  readonly searchMode?: MessageSearchMode;
  readonly limit?: number;
  readonly startDate?: string;
  readonly endDate?: string;
  /** `true` only when the page stated the flag literally. */
  readonly allAgents: boolean;
  readonly claim: MessageSearchClaim;
}

/**
 * @param value the value to narrow
 * @returns `true` for one of the capability's three mode names
 */
function isSearchMode(value: unknown): value is MessageSearchMode {
  return typeof value === "string" && (SEARCH_MODES as readonly string[]).includes(value);
}

/**
 * Read one date bound.
 *
 * @param value the caller's value
 * @returns the value, or `null` when it could not have fitted the frame
 */
function readDate(value: unknown): string | null {
  return typeof value === "string" && value.length <= MAX_DATE_CHARS ? value : null;
}

/**
 * Decode one renderer payload into a search request.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readMessageSearchIpcRequest(raw: unknown): MessageSearchIpcRequest | null {
  if (!isRecord(raw)) return null;

  const query = raw["query"];

  if (typeof query !== "string" || query.trim() === "" || query.length > MAX_QUERY_CHARS) {
    return null;
  }

  const mode = raw["search_mode"];

  if (mode !== undefined && !isSearchMode(mode)) return null;

  const limit = raw["limit"];

  if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit))) return null;

  const startDate = raw["start_date"];
  const start = startDate === undefined ? undefined : readDate(startDate);

  if (start === null) return null;

  const endDate = raw["end_date"];
  const end = endDate === undefined ? undefined : readDate(endDate);

  if (end === null) return null;

  const allAgents = raw["all_agents"];

  if (allAgents !== undefined && typeof allAgents !== "boolean") return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  return {
    query,
    ...(mode === undefined ? {} : { searchMode: mode }),
    ...(limit === undefined ? {} : { limit }),
    ...(start === undefined ? {} : { startDate: start }),
    ...(end === undefined ? {} : { endDate: end }),
    allAgents: allAgents === true,
    claim,
  };
}
