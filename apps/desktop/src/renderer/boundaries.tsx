/**
 * The conversation boundaries around the frame.
 *
 * Why this is a module rather than part of the entry point
 *   These components are the two things whose nesting order is a decision: the feed
 *   wraps the frame, and the scoped hosts wrap the pages inside it so one conversation
 *   reads history, approvals, queue counts and live frames from the same pair. Keeping
 *   that order in one file is what makes it reviewable; `main.tsx` only places the
 *   result.
 */

import { useMemo, useSyncExternalStore, type ReactElement, type ReactNode } from "react";

import type { ContentUpdateBody } from "@haruyuki/protocol";
import { LiveFeedProvider, type LiveFeedValue } from "@haruyuki/ui";

import { ApprovalsHost } from "./approvals-host.js";
import { ConversationFeedHost } from "./conversation-feed-host.js";
import { ConversationTransportHost } from "./conversation-transport-host.js";
import { boot, shellBridge } from "./boot.js";
import type { createLiveFeedStore } from "./live-feed-store.js";
import { QueueCountHost } from "./queue-count-host.js";
import { SessionFactsHost } from "./session-facts-host.js";
import {
  approvals,
  liveFeed,
  queueCount,
  runtimeConversationIdentity,
  subagents,
  subscribeRuntimeConversation,
  topics,
} from "./stores.js";

/** Validate a pushed failure instead of trusting a channel payload. */
/**
 * Hand the conversation feed the pair that is known right now.
 *
 * It sits inside `RuntimeGate`, next to the frame it wraps, because the pair is
 * published only after the status arrives: subscribing here re-renders the feed and
 * not the frame. The boot URL's pair is the starting value, so a window created after
 * the runtime already resolved the pair paints history on its first page instead of
 * waiting for a status round-trip for a fact the URL carried.
 *
 * @param props the subtree that may read history
 * @returns the feed provider
 */
export function ConversationFeedBoundary({ children }: { children: ReactNode }): ReactElement {
  const live = useSyncExternalStore(
    subscribeRuntimeConversation,
    () => runtimeConversationIdentity,
  );

  const resolved = live === undefined ? boot.identity : live;

  return (
    <ConversationFeedHost bridge={shellBridge ?? null} identity={resolved}>
      {/* Inside the feed, so both read the same resolved identity: a page whose
          history shows one conversation and whose sends go to another would be
          reading its own answer. The approval set is scoped by the agent, and
          the queue count by the conversation. */}
      <ApprovalsHost store={approvals} agentId={resolved?.agentId ?? null}>
        <QueueCountHost store={queueCount} conversationId={resolved?.conversationId ?? null}>
          <ConversationTransportHost
            bridge={shellBridge ?? null}
            conversationId={resolved?.conversationId ?? null}
          >
            {/* The live half, inside both, so a frame and a send agree about
                which conversation the page is showing. The session facts sit
                inside it for the same reason and one of their own: the turn-end
                edge they re-read on is the live feed's own `streaming` flag. */}
            <LiveFeedBoundary live={liveFeed}>
              <SessionFactsHost
                bridge={shellBridge ?? null}
                subagents={subagents}
                topics={topics}
                agentId={resolved?.agentId ?? null}
                conversationId={resolved?.conversationId ?? null}
              >
                {children}
              </SessionFactsHost>
            </LiveFeedBoundary>
          </ConversationTransportHost>
        </QueueCountHost>
      </ApprovalsHost>
    </ConversationFeedHost>
  );
}

/**
 * Provide the live conversation to the page.
 *
 * A boundary rather than a value threaded through props: the page reads it with a
 * hook, and the frames arrive on a store the composition root owns, so the two
 * have no component in common to pass it through.
 *
 * @param props the store and the subtree
 * @returns the provider element
 */
function LiveFeedBoundary({
  live,
  children,
}: {
  readonly live: ReturnType<typeof createLiveFeedStore>;
  readonly children: ReactNode;
}): ReactElement {
  const snapshot = useSyncExternalStore(live.subscribe, live.getSnapshot);

  const value = useMemo<LiveFeedValue>(
    () => ({
      blocks: snapshot.blocks,
      streaming: snapshot.streaming,
      late: snapshot.late,
      apply: (body: ContentUpdateBody) => live.apply(body),
      reset: () => live.reset(),
    }),
    [live, snapshot],
  );

  return <LiveFeedProvider value={value}>{children}</LiveFeedProvider>;
}
