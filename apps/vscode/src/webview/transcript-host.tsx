/**
 * The transcript seam inside a panel.
 *
 * Why the host owns open/closed state
 *   The page draws the overlay but does not decide whether one is open: the run
 *   list, the fetch and the selection are all facts about the session, and a page
 *   that owned an id would have to reconstruct the other three from it. So the
 *   ids live here, next to the store the runs are read from.
 *
 * Why nothing here remounts the page
 *   `onClose` only clears local state. The conversation page draws the overlay
 *   outside its own scroller, so the reading position underneath is untouched by
 *   opening or closing it, and a remount would scroll the reader back to wherever
 *   a fresh mount lands. The page's key does not move for either transition.
 *
 * Why the run's own conversation, and never the panel's
 *   A subagent's transcript is the message list of the conversation the *run*
 *   names. A run with no conversation of its own has nothing to read, and the
 *   panel says so in words rather than falling back: the fallback would show the
 *   reader the conversation already behind the overlay -- the one they were
 *   reading a moment ago -- and call it the subagent's. That is worse than an
 *   honest "unavailable", because it looks like a working transcript.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";

import type { Block, SubagentEntity } from "@haruyuki/protocol";

import { TranscriptOverlay, type TranscriptRun } from "@haruyuki/ui";

import type { ConversationFeedStore } from "./transport.js";

/** What one open transcript has resolved to so far. */
interface TranscriptReading {
  /** The run the reading belongs to; a stale answer is dropped against it. */
  readonly subagentId: string;
  readonly state: TranscriptRun["state"];
  readonly blocks?: readonly Block[];
  readonly errorText?: string;
}

/** Props of {@link usePanelTranscript}. */
export interface PanelTranscriptOptions {
  /** The runs on screen, as the panel read them. */
  readonly subagents: readonly SubagentEntity[] | undefined;
  /**
   * The history route the panel already has; the transcript reuses it.
   *
   * `null` when this host was mounted without one -- a test that mounts the page
   * host alone. An open transcript then reports that the read could not be made
   * rather than pretending a conversation exists.
   */
  readonly conversation: ConversationFeedStore | null;
}

/** What the page needs to draw the overlay, and the two verbs it calls. */
export interface PanelTranscript {
  /** Open one run's transcript. */
  readonly onOpenTranscript: (subagentId: string) => void;
  /** The overlay element, or `undefined` while none is open. */
  readonly transcript: ReactElement | undefined;
}

/**
 * Build the transcript element for the run the reader opened.
 *
 * @param options the runs and the history route
 * @returns the open verb and the element to draw
 */
export function usePanelTranscript(options: PanelTranscriptOptions): PanelTranscript {
  const { subagents, conversation } = options;

  const [openId, setOpenId] = useState<string | null>(null);
  const [reading, setReading] = useState<TranscriptReading | null>(null);

  /** The run the current reading was asked for, so a late answer is dropped. */
  const askedFor = useRef<string | null>(null);

  const open = subagents?.find((run) => run.subagentId === openId);

  useEffect(() => {
    if (openId === null || open === undefined) return;

    // A run with no conversation of its own has nothing to read. The state is
    // recorded rather than fetched, and the parent conversation is deliberately
    // not consulted: see this module's header.
    if (open.conversationId === null) {
      askedFor.current = openId;
      setReading({ subagentId: openId, state: "unavailable" });

      return;
    }

    if (conversation === null) {
      // No history route at all: the run does name a conversation, but this
      // document has nothing to read it with. Reported as a failure rather than
      // as "unavailable", which would blame the run for the host's gap.
      askedFor.current = openId;
      setReading({
        subagentId: openId,
        state: "error",
        errorText: "this panel has no history route to read the run's conversation",
      });

      return;
    }

    const target = open.conversationId;

    askedFor.current = openId;
    setReading({ subagentId: openId, state: "loading" });

    let live = true;

    void conversation.readTranscript(target).then((reply) => {
      // The reader may have closed the panel or opened another run while this
      // was in flight; neither the answer nor an error belongs on screen then.
      if (!live || askedFor.current !== openId) return;

      if (reply.error !== null) {
        setReading({ subagentId: openId, state: "error", errorText: reply.error });

        return;
      }

      setReading({
        subagentId: openId,
        state: reply.blocks.length === 0 ? "empty" : "ready",
        blocks: reply.blocks,
      });
    });

    return () => {
      live = false;
    };
  }, [conversation, open, openId]);

  const onOpenTranscript = useCallback((subagentId: string): void => {
    setOpenId(subagentId);
  }, []);

  const onClose = useCallback((): void => {
    // State only. The page is not remounted and its scroll position is not read
    // or written here, so closing returns the reader to the exact place they
    // left. See this module's header.
    setOpenId(null);
    setReading(null);
    askedFor.current = null;
  }, []);

  const transcript = useMemo<ReactElement | undefined>(() => {
    if (openId === null) return undefined;

    const run = subagents?.find((row) => row.subagentId === openId);

    if (run === undefined) return undefined;

    const current = reading?.subagentId === openId ? reading : undefined;

    // A transcript can only show runs the panel knows; the loop is over the
    // selected run alone, so the overlay draws no chooser for a panel that has
    // one run to show and no list of others to offer.
    const selected: TranscriptRun = {
      subagentId: run.subagentId,
      label: run.description ?? run.subagentId,
      state: current?.state ?? "loading",
      ...(current?.blocks === undefined ? {} : { blocks: current.blocks }),
      ...(current?.errorText === undefined ? {} : { errorText: current.errorText }),
    };

    return (
      <TranscriptOverlay
        runs={[selected]}
        selectedId={run.subagentId}
        onSelect={onOpenTranscript}
        onClose={onClose}
      />
    );
  }, [onClose, onOpenTranscript, openId, reading, subagents]);

  return { onOpenTranscript, transcript };
}
