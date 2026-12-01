/**
 * The usage section's channels and the shape both of them answer with.
 *
 * Kept out of the settings file because the provider is different: settings is
 * the page's verbs against the engine, while usage is one held aggregate the
 * main process already read.
 */

import type { UsageAggregateState } from "@haruyuki/core";

/**
 * The usage section's two channels: one read and one refresh.
 *
 * A pair rather than one verb channel, because the two answer different
 * questions. `state` reads what the main process already holds, so a page that
 * mounts after a read finished draws on its first render. `refresh` asks the
 * engine, so a failed read can be retried and a number is never re-derived in
 * the renderer.
 *
 * The `state` channel also carries the main process's own pushes: the held
 * answer changes when a turn ends, and a page that only asked once would keep
 * drawing the previous turn's total. The push payload is the same state shape
 * the read answers with, so the renderer narrows one thing rather than two.
 */
export const USAGE_CHANNELS = {
  state: "bridge:control.usage.state",
  refresh: "bridge:control.usage.refresh",
} as const;

/**
 * Why a usage channel answered without a reading.
 *
 * `not-bound` is the honest answer before the window has a conversation: the
 * aggregate is per agent, and a request naming an agent the window is not
 * showing is refused rather than answered about a stranger.
 *
 * `untrusted-sender` says the request did not come from a window this process
 * tracks at all. It is its own code because the reader's situation differs: the
 * page cannot fix it by binding a conversation, and the shell cannot attribute
 * the request to anyone.
 */
export type UsageRefusalCode =
  | "usage-unavailable"
  | "usage-bad-payload"
  | "usage-not-bound"
  | "usage-untrusted-sender";

/** The reply both usage channels give: a held state, or the reason there is none. */
export type UsageStateReply =
  | { readonly ok: true; readonly state: UsageAggregateState }
  | { readonly ok: false; readonly code: UsageRefusalCode };
