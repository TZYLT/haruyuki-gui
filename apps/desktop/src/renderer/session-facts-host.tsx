/**
 * The session-facts boundary: the one place the four coupled facts are published.
 *
 * Why one boundary and not three
 *   `subagents`, `topicBoundaries`, `onOpenTranscript` and `transcript` only make
 *   sense together: a panel with no verb to open it, or an anchor over a reading
 *   that came from another conversation, are the failures this seam exists to
 *   prevent. Publishing them from one component means one render reads one
 *   conversation and one set of answers, so they cannot disagree. It also means
 *   `sessionFactsOf` is called once, which is the single place the
 *   "omit-don't-pass-empty" rule is enforced.
 *
 * Why the stores are passed in rather than built here
 *   The bridge writes into the subagent store before any component exists: the
 *   first control frame can arrive while the shell is still mounting. A store built
 *   in this component would be written into by nobody, and the frames would land on
 *   the module-scope instance and never reach the page.
 *
 * Why a turn end is the second moment anything is asked
 *   A subagent run and a topic marker are both written by a turn. Neither is pushed
 *   to the renderer -- `entity.subagents` is on-demand by protocol, and the topic
 *   index is a capability the main process has to issue -- so a turn end is the moment the answer to
 *   both can have changed. The signal is the live feed's `streaming` flag going
 *   true to false, which is the same edge the page uses to decide a turn is over:
 *   reading it here means this boundary and the page cannot disagree about when a
 *   turn ended.
 *
 *   Nothing is polled and nothing is asked per delta: a conversation switch asks
 *   once, and a turn end asks once more.
 *
 * Why the transcript is closed rather than repaired
 *   When a fresh subagent reading no longer contains the open run, the panel closes.
 *   Keeping it open over a row the engine stopped reporting would leave a heading
 *   with nothing under it, and the reading underneath has not moved either way.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  FrameSessionFactsProvider,
  hasInFlightTools,
  sessionFactsOf,
  useConversationFeed,
  useLiveFeed,
} from "@haruyuki/ui";

import type { SubagentsStore } from "./subagents.js";
import { subscribeTopicBoundariesChanged, type TopicBoundariesStore } from "./topics.js";
import { TranscriptHost, type TranscriptBridge } from "./transcript-host.js";

/** Props of {@link SessionFactsHost}. */
export interface SessionFactsHostProps {
  /** The preload bridge, or `null` when it did not load. */
  readonly bridge: TranscriptBridge | null;
  /** The window's subagent store; written into by the bridge, published here. */
  readonly subagents: SubagentsStore;
  /** The window's topic store; asked by this boundary, published here. */
  readonly topics: TopicBoundariesStore;
  /** The agent owning the conversation on screen, or `null` before one is known. */
  readonly agentId: string | null;
  /** The conversation on screen, or `null` before one is known. */
  readonly conversationId: string | null;
  /** The subtree the facts are provided to; the frame lives here. */
  readonly children: ReactNode;
}

/**
 * Publish the session facts of the conversation on screen.
 *
 * @param props the stores, the conversation pair and the subtree
 * @returns the provider element
 */
export function SessionFactsHost({
  bridge,
  subagents,
  topics,
  agentId,
  conversationId,
  children,
}: SessionFactsHostProps): ReactElement {
  const reading = useSyncExternalStore(
    (listener) => subagents.subscribe(listener),
    () => subagents.get(),
  );

  const boundaries = useSyncExternalStore(
    (listener) => topics.subscribe(listener),
    () => topics.get(),
  );

  const known = agentId !== null && conversationId !== null;

  // Asking once per conversation. Both stores treat "same conversation" as a
  // refresh that keeps what is on screen, so re-running this after a re-render
  // costs one request and shows no flicker.
  useEffect(() => {
    if (agentId === null || conversationId === null) {
      subagents.clear();
      topics.clear();

      return () => {
        subagents.clear();
        topics.clear();
      };
    }

    subagents.watch(conversationId);
    topics.watch(agentId, conversationId);

    return () => {
      // Released on unmount so a closed window is not answered into, and cleared
      // on a pair change so the next conversation does not inherit this one's
      // reading. `watch` already retires the question still in flight.
      subagents.clear();
      topics.clear();
    };
  }, [agentId, conversationId, subagents, topics]);

  // The turn-end edge. "Over" means no text still growing *and* no tool call still
  // running, and that second half is the fix for a defect a real run reported: the
  // agent marks a topic as a tool call, so reading the index when the text stops
  // returns the index from before the mark, and the divider then only appeared
  // after a restart. Text stops growing well before the turn does.
  //
  // Both halves are read from the same live feed the page draws from, so this
  // cannot disagree with what is on screen.
  const { streaming, blocks } = useLiveFeed();
  const feed = useConversationFeed();
  const busy = streaming || hasInFlightTools(blocks);
  const wasBusy = useRef(busy);
  const lastLiveCount = useRef(blocks.length);
  const summaryKey = feed.blocks
    .filter((block) => block.type === "summary")
    .map((block) => block.id)
    .join("\u0000");
  const lastSummaryKey = useRef(summaryKey);

  useEffect(() => {
    if (!known) return;

    return subscribeTopicBoundariesChanged((changedConversationId) => {
      if (changedConversationId === null || changedConversationId === conversationId) {
        topics.refresh();
      }
    });
  }, [known, conversationId, topics]);

  useEffect(() => {
    if (lastSummaryKey.current === summaryKey) return;
    lastSummaryKey.current = summaryKey;
    if (known && summaryKey !== "") {
      topics.refresh();
    }
  }, [known, summaryKey, topics]);

  useEffect(() => {
    const ended = wasBusy.current && !busy;
    const settledWithoutEdge =
      !busy && !wasBusy.current && blocks.length > lastLiveCount.current && blocks.length > 0;

    wasBusy.current = busy;
    lastLiveCount.current = blocks.length;

    if ((!ended && !settledWithoutEdge) || !known) return;

    subagents.refresh();
    topics.refresh();
    void feed.reload?.();

    const timer = setTimeout(() => {
      topics.refresh();
    }, 800);

    return () => clearTimeout(timer);
  }, [known, busy, blocks.length, subagents, topics, feed.reload]);

  const openId = useTranscriptSelection(reading === null ? null : reading, conversationId);

  const value = useMemo(
    () =>
      sessionFactsOf({
        ...(reading === null ? {} : { subagents: reading }),
        ...(boundaries === null ? {} : { topicBoundaries: boundaries }),
        // The verb is only supplied when there is a run to open: an anchor over an
        // empty reading draws nothing, and a verb with nothing behind it is the
        // clickable line this seam exists to prevent.
        ...(reading === null || reading.length === 0 ? {} : { onOpenTranscript: openId.open }),
        ...(openId.selectedId === null || reading === null || reading.length === 0
          ? {}
          : {
              transcript: (
                <TranscriptHost
                  bridge={bridge}
                  runs={reading}
                  selectedId={openId.selectedId}
                  onClose={openId.close}
                />
              ),
            }),
      }),
    [boundaries, bridge, openId, reading],
  );

  return <FrameSessionFactsProvider value={value}>{children}</FrameSessionFactsProvider>;
}

/** What the transcript selection is, and the three verbs over it. */
interface TranscriptSelection {
  /** The run whose panel is open, or `null` when no panel is. */
  readonly selectedId: string | null;
  /** Open one run's panel. */
  readonly open: (subagentId: string) => void;
  /** Close the panel without touching the page underneath. */
  readonly close: () => void;
}

/**
 * Hold the open transcript's run id for one conversation.
 *
 * @param runs the current reading, or `null` while nothing has been read
 * @param conversationId the conversation on screen
 * @returns the selection and its verbs
 */
function useTranscriptSelection(
  runs: readonly { readonly subagentId: string }[] | null,
  conversationId: string | null,
): TranscriptSelection {
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // A different conversation shows no panel: the run it named belongs to the page
  // the reader left, and carrying the id over would open a transcript over a
  // reading that has nothing to do with it.
  useEffect(() => {
    setSelectedId(null);
  }, [conversationId]);

  // A run the engine stopped reporting closes the panel rather than leaving a
  // heading with nothing under it.
  useEffect(() => {
    if (selectedId === null || runs === null) return;

    if (!runs.some((run) => run.subagentId === selectedId)) setSelectedId(null);
  }, [runs, selectedId]);

  const open = useCallback((subagentId: string) => {
    setSelectedId(subagentId);
  }, []);

  const close = useCallback(() => {
    setSelectedId(null);
  }, []);

  return useMemo(() => ({ selectedId, open, close }), [close, open, selectedId]);
}
