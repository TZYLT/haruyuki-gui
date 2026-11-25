/**
 * The stores the shell owns for the window's lifetime.
 *
 * Why they are module scope
 *   Each one is written by the bridge before any component mounts: the live feed
 *   takes content frames, the approval and queue sets take selector answers, and a
 *   store a component built for itself would never see the reply to its own
 *   question. They are built once, beside the sources they read.
 *
 * Why they share one file
 *   The order in this file is the order the window needs them: the layout the frame
 *   shows, the conversation pair everything below is scoped by, then the per-scope
 *   stores. Reading them together is how a reviewer checks that the tree subscribes
 *   to stores that already exist rather than building a second copy.
 */

import type { LayoutDoc } from "@haruyuki/protocol";

import { APPROVALS_INSTANCE_ID } from "./approvals-host.js";
import { createApprovalsStore } from "./approvals.js";
import { shellBridge } from "./boot.js";
import type { ConversationIdentity } from "./conversation-feed-host.js";
import { DEFAULT_LAYOUT } from "./default-layout.js";
import { reportDiagnostic } from "./diagnostics.js";
import { createLiveFeedStore } from "./live-feed-store.js";
import { QUEUE_COUNT_INSTANCE_ID } from "./queue-count-host.js";
import { createQueueCountStore } from "./queue-count.js";
import { createSubagentsStore, SUBAGENTS_INSTANCE_ID } from "./subagents.js";
import { createTopicBoundariesStore } from "./topics.js";

/**
 * The latest layout the frame should show.
 *
 * A tiny external store rather than React state because the value arrives from
 * the bridge before the frame mounts (and again after every save); a frame that
 * subscribed through props would need the whole Shell to re-render for a
 * revision bump.
 *
 * Exported as a live binding for the same reason it was a module local in the
 * entry point: its readers already treat it as one current value, and a getter
 * would only add a call to every read.
 */
export let layoutView: { readonly doc: LayoutDoc; readonly revision: number } = {
  doc: DEFAULT_LAYOUT,
  revision: 0,
};
const layoutListeners = new Set<() => void>();

/** Replace the view and wake the frame; identical docs only move the revision. */
export function publishLayout(doc: LayoutDoc, revision: number): void {
  layoutView = { doc, revision };
  for (const listener of layoutListeners) listener();
}

/** @param listener called after each layout push @returns unsubscribe */
export function subscribeLayout(listener: () => void): () => void {
  layoutListeners.add(listener);

  return () => {
    layoutListeners.delete(listener);
  };
}

/**
 * The conversation pair the runtime resolved, once the status channel reports it.
 *
 * A tiny external store, like `layoutView`, because the status arrives after mount and
 * the subtree that reads history is an already-built element: a prop threaded from above
 * would make every route re-render to carry two strings. `undefined` means no ready
 * status has arrived, so the boot URL's pair (if any) still stands; `null` is the
 * runtime's settled answer that there is no conversation to read.
 */
export let runtimeConversationIdentity: ConversationIdentity | null | undefined = undefined;
const runtimeConversationListeners = new Set<() => void>();

/** Replace the pair and wake the feed host. */
export function publishRuntimeConversation(identity: ConversationIdentity | null): void {
  runtimeConversationIdentity = identity;
  for (const listener of runtimeConversationListeners) listener();
}

/** @param listener called after each pair update @returns unsubscribe */
export function subscribeRuntimeConversation(listener: () => void): () => void {
  runtimeConversationListeners.add(listener);

  return () => {
    runtimeConversationListeners.delete(listener);
  };
}

/**
 * The live conversation: the frames the engine is still sending.
 *
 * Built once per document, beside the identity it reads, so the bridge can write
 * into it before any component has mounted and the page can subscribe to it
 * afterwards.
 */
export const liveFeed = createLiveFeedStore(
  () => runtimeConversationIdentity?.conversationId ?? null,
  reportDiagnostic,
);

/**
 * The requests the engine is holding a turn for.
 *
 * Built once per document, beside the live feed and for the same reason: the
 * bridge writes `session.view` frames into it before any component has mounted,
 * and a store the frame built for itself would never see a subscription's first
 * answer. The set is scoped by agent, so this holds the frames and the boundary
 * decides which agent they are for.
 */
export const approvals = createApprovalsStore({
  bridge: shellBridge ?? null,
  instanceId: APPROVALS_INSTANCE_ID,
  log: (code) => console.debug("approvals", code),
});

/** The queued turns the window is showing, built once; see `queue-count.ts`. */
export const queueCount = createQueueCountStore({
  bridge: shellBridge ?? null,
  instanceId: QUEUE_COUNT_INSTANCE_ID,
  log: (code) => console.debug("queuedCount", code),
});

/**
 * The subagent runs of the conversation on screen, built once; see
 * `subagents.ts`.
 *
 * Built here rather than inside the frame because its answers are `session.result`
 * frames the bridge hands to `onSessionView` in the terminal wiring, which runs
 * before any component exists: a store the boundary built for itself would never
 * see the answer to its own question.
 */
export const subagents = createSubagentsStore({
  bridge: shellBridge ?? null,
  instanceId: SUBAGENTS_INSTANCE_ID,
  log: (code) => console.debug("subagents", code),
});

/** The topic boundaries of the conversation on screen, built once; see `topics.ts`. */
export const topics = createTopicBoundariesStore({
  bridge: shellBridge ?? null,
  log: (code) => console.debug("topics", code),
});
