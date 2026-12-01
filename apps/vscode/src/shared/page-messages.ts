/**
 * What a panel document and its host say to each other about pages.
 *
 * Two facts live here, and both are about a page rather than about a frame:
 *
 * - A page's params. The host writes them on the document it fills, next to the
 *   page id, because a page opened at a section has to land there on its first
 *   paint: a message that arrived afterwards would scroll the reader's screen
 *   under them.
 * - A page's request for another page. A document draws one page in one editor
 *   tab, so "open a page" means a new tab, and only the extension side can make
 *   one. The request therefore leaves as a message and the host answers it with
 *   the page command this shell already has.
 *
 * Why the spelling is shared rather than written twice
 *   A kind or an attribute name that the writer and the reader spell separately
 *   is a message nobody receives, and the failure looks like a command that did
 *   nothing. The webview bundle and the extension bundle both import this
 *   module, so the two cannot disagree.
 *
 * Why the page id is checked here
 *   The request comes from a document, and a document is not trusted to name a
 *   page this build can draw. The check is the same one the page command makes
 *   -- `declarationOf` reads the one table of offered pages -- so a request and a
 *   palette pick cannot be accepted by two different lists.
 */

import type { PageId } from "@haruyuki/ui";

import { isJsonValue } from "./json-value.js";
import { declarationOf } from "./panel-pages.js";

/**
 * The message kind a document posts when it asks for another page.
 *
 * The host answers it by running the page command, so this is a request for the
 * same thing the palette and the sidebar row ask for.
 */
export const PAGE_OPEN_KIND = "page.open";

/**
 * The document attribute that carries a page's params.
 *
 * A sibling of the page id attribute rather than a message, for the reason the
 * page id is one: both are read before the bundle runs, so a page opened at a
 * section never draws its ordinary first view and then jumps.
 */
export const PAGE_PARAMS_ATTRIBUTE = "data-page-params";

/**
 * One page a document asked its host to show.
 *
 * The id is a catalogue id and the params are the page's own, which is the pair
 * `openPage` in the page contract takes -- so a request carries nothing the
 * contract does not already name.
 */
export interface OpenPageRequest {
  /** The page to show, checked against the pages this build offers. */
  readonly pageId: PageId;
  /** The params it is shown with; empty when the request named none. */
  readonly params: Readonly<Record<string, unknown>>;
}

/**
 * Read one value as a plain params record.
 *
 * An absent value is the empty record, because a request or a document that
 * names no params is a page with none rather than an unreadable message. An
 * array, a string or a number is not a params record at all, and reading one as
 * an empty record would quietly drop what the caller meant.
 *
 * A record is not enough either: the document carries those values as JSON and a
 * re-open compares them by the same encoding, so a value JSON cannot carry is
 * refused here rather than left to throw in the panel host, where the failure
 * would name neither the page nor the params.
 *
 * @param value one untrusted params value
 * @returns the record, or `null` when the value is not one
 */
function plainParamsOf(value: unknown): Record<string, unknown> | null {
  if (value === undefined) return {};
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  return isJsonValue(value) ? (value as Record<string, unknown>) : null;
}

/**
 * Whether one untrusted value may be carried as a page's params.
 *
 * The same rule {@link readOpenPageRequest} applies, exposed because the page
 * command has to tell a request whose params cannot travel from an id that is not
 * a page: those are two different refusals, logged under two codes, and a second
 * copy of the rule in the command would be a second answer to whether a record
 * fits.
 *
 * @param value the candidate
 * @returns whether it is a params record this shell can carry
 */
export function isPageParams(value: unknown): value is Record<string, unknown> {
  return plainParamsOf(value) !== null;
}

/**
 * Read one value as a request for a page.
 *
 * A bare page id is accepted because that is what the command palette and a
 * sidebar row pass; an object is accepted because that is what a document
 * posts. Everything else -- an id this build does not offer, a params value that
 * is not a record JSON can carry, a kind from another family -- is `null`, which
 * the caller refuses rather than guessing at.
 *
 * @param raw whatever arrived: a command argument or a document message
 * @returns the request, or `null` when the value is not one
 */
export function readOpenPageRequest(raw: unknown): OpenPageRequest | null {
  const record: unknown = typeof raw === "string" ? { pageId: raw } : raw;

  if (typeof record !== "object" || record === null) return null;

  const candidate = record as {
    readonly kind?: unknown;
    readonly pageId?: unknown;
    readonly params?: unknown;
  };

  // A bare id carries no kind; a message must carry this one, or it belongs to
  // another family and reading its `pageId` would be a second vocabulary.
  if (candidate.kind !== undefined && candidate.kind !== PAGE_OPEN_KIND) return null;

  const declaration = declarationOf(candidate.pageId);

  if (declaration === undefined) return null;

  const params = plainParamsOf(candidate.params);

  if (params === null) return null;

  return { pageId: declaration.id, params };
}

/**
 * Whether one message is a page request at all.
 *
 * Deliberately the kind alone: the host decides what to do with the message and
 * the page command is the one place that refuses a page this build cannot draw,
 * so a reader that pre-empted that refusal would be a second place a reader has
 * to look to learn why nothing opened.
 *
 * @param raw one message from a document
 * @returns whether it belongs to this family
 */
export function isPageOpenRequest(raw: unknown): boolean {
  if (typeof raw !== "object" || raw === null) return false;

  return (raw as { readonly kind?: unknown }).kind === PAGE_OPEN_KIND;
}

/**
 * The message a document posts to ask for another page.
 *
 * @param pageId the page it wants
 * @param params the params it wants it with, when it named any
 * @returns the message to post
 */
export function openPageRequestMessage(
  pageId: string,
  params?: Record<string, unknown>,
): Record<string, unknown> {
  return params === undefined
    ? { kind: PAGE_OPEN_KIND, pageId }
    : { kind: PAGE_OPEN_KIND, pageId, params };
}

/**
 * One params record as the attribute value the document carries.
 *
 * JSON rather than a hand-written form because the record is the page's own and
 * this module has no business knowing its keys. The caller escapes the result
 * for the attribute it lands in.
 *
 * @param params the record to write
 * @returns the encoded value
 */
export function encodePageParams(params: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(params);
}

/**
 * Read one document's params attribute back.
 *
 * Absent, empty or unparseable is the empty record: a document is written by
 * this shell and a page still has to render when the value is not what it was.
 * A page with no params draws its ordinary first view, which is the honest
 * answer to a document that named none.
 *
 * @param raw the attribute value, or `null` when the document has none
 * @returns the params, empty when there are none to read
 */
export function readPageParamsAttribute(
  raw: string | null | undefined,
): Readonly<Record<string, unknown>> {
  if (raw === null || raw === undefined || raw === "") return {};

  try {
    const parsed: unknown = JSON.parse(raw);

    return plainParamsOf(parsed) ?? {};
  } catch {
    // A malformed value is not a reason to refuse the page: it opens at its
    // first view, which is what a document with no params meant.
    return {};
  }
}
