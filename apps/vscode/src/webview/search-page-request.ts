/**
 * The search request message one panel document posts, and the one builder that
 * mints it.
 *
 * Extracted from the container so the document's message vocabulary has its own
 * seam: the builder is the single place the widening is clamped to what the host
 * authorized, and a second caller cannot reach around that clamp. The date bounds
 * travel exactly as the reader stated them and only when stated at all.
 */

import type { SearchPageRequest } from "@haruyuki/ui";

/** Webview to host: one search, named so its answer can be matched. */
export interface SearchPageRequestMessage {
  readonly kind: "search.page.request";
  /** This document's id for the request; unique within the page's lifetime. */
  readonly requestId: string;
  /** The query exactly as it was typed. */
  readonly query: string;
  /** `true` only when this document was authorized and the reader asked for it. */
  readonly allAgents: boolean;
  /**
   * The lower date bound, exactly as the reader stated it.
   *
   * Absent when the reader stated none: the shared request distinguishes a
   * missing bound from an empty string, and the engine drops a malformed frame
   * instead of answering it.
   */
  readonly startDate?: string;
  /** The upper date bound, exactly as the reader stated it; absent when none. */
  readonly endDate?: string;
}

/**
 * Build the request message for one search.
 *
 * The widening is `requested && authorized`: the body echoes the scope it was
 * handed, but a page that claimed a widening this document was not authorized
 * for must not reach the host, so the clamp is here rather than in a comment.
 *
 * @param requestId this document's id for the request
 * @param request what the body asked for
 * @param authorized whether the host stated this document may search every agent
 * @returns the one message shape this page posts
 */
export function searchPageRequestMessage(
  requestId: string,
  request: SearchPageRequest,
  authorized: boolean,
): SearchPageRequestMessage {
  return {
    kind: "search.page.request",
    requestId,
    query: request.query,
    allAgents: request.allAgents && authorized,
    // Only a bound the reader stated travels; a blank field is an absent bound.
    ...(request.startDate === undefined ? {} : { startDate: request.startDate }),
    ...(request.endDate === undefined ? {} : { endDate: request.endDate }),
  };
}
