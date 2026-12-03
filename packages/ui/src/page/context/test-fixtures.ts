/**
 * The one context reading both shells drive their page from.
 *
 * A shell test is only evidence about the body it mounts if the figures it hands
 * over are the ones the shared page was written against, and two per-shell
 * fixtures could agree on the few numbers each shell happens to assert while
 * disagreeing about the reading a reader is shown. One fixture makes the desktop
 * and the editor drawings comparable: both mount the same body from the same
 * forbidden-looking report, and both must print the same share.
 *
 * The figures are deliberately inconsistent with each other. The wire's own
 * `percentage` says 90 while `tokens / limit` is 30, so a shell that forwards the
 * field draws a different page from one that lets the body divide the two
 * figures it printed. The three parts sum to 110 rather than the reported 120,
 * which is what a real estimate looks like.
 *
 * It is data, not a page: no host imports it, and only tests read it.
 */

import type { ContextPageView } from "./contract.js";

/** One ready reading, as a host would have narrowed a pushed view. */
export const CONTEXT_VIEW_FIXTURE: ContextPageView = Object.freeze({
  tokens: 120,
  limit: 400,
  source: "agent-config",
  percentage: 90,
  parts: Object.freeze({ system: 40, tools: 10, messages: 60 }),
  estimated: true,
});

/** The share the body must print for {@link CONTEXT_VIEW_FIXTURE}: 120 / 400. */
export const CONTEXT_VIEW_FIXTURE_SHARE = "30%" as const;

/** The figure the body must print for the reported total. */
export const CONTEXT_VIEW_FIXTURE_TOKENS = "120 tokens" as const;

/** The figure the body must print for the ceiling. */
export const CONTEXT_VIEW_FIXTURE_LIMIT = "400 tokens" as const;
