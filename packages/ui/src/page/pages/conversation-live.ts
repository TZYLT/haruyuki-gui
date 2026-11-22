/**
 * The conversation page's live half.
 *
 * Why this is a hook rather than more JSX in the page
 *   The page already draws five feed states and owns the "load older" control;
 *   adding a composer, a live turn and the follow logic inline would make one
 *   function that reads as three different screens. This file owns the one thing
 *   the live half actually is: what to send, what is arriving, and where the
 *   reader is looking.
 *
 * Why the blocks are merged here rather than in the page
 *   Two sources describe one conversation: the feed holds pages read from the
 *   engine, and the live store holds the turn that is still arriving. The page
 *   must draw them as one list, and deciding the merge point -- live blocks after
 *   history, a live block replaced in place -- is a rule, so it lives where it
 *   can be tested without a component.
 *
 * Why the draft is read before the first paint and written on a delay
 *   A page that mounted with an empty box and filled it a moment later would show
 *   the reader their own text appearing twice. Writing on every keystroke would
 *   put a file write behind each one.
 */

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";

import type { Block } from "@haruyuki/protocol";

import { createScrollFollower, type ScrollFollower } from "../scroll-follow.js";
import { useComposerState, type ComposerController, type SendOutcome } from "../use-composer.js";
import { useLiveFeed } from "../live-feed.js";

/** How long a keystroke waits before the draft is written, in milliseconds. */
export const DRAFT_WRITE_DELAY_MS = 500;

/** What the page must supply from its transport. */
export interface ConversationLiveOptions {
  /** The conversation whose draft and turns these are, or `null` before one exists. */
  readonly conversationId: string | null;
  /** Send one message. Never throws: a throw becomes a failed outcome. */
  readonly send: (text: string) => Promise<SendOutcome>;
  /** Ask the engine to stop the running turn. */
  readonly stop: () => void;
  /** Read a stored draft; `null` when the conversation has none. */
  readonly readDraft: (conversationId: string) => Promise<string | null>;
  /** Write one conversation's draft; the caller debounces. */
  readonly writeDraft: (conversationId: string, text: string) => Promise<void>;
  /** The element the conversation scrolls in, once it exists. */
  readonly scrollRef?: RefObject<HTMLElement | null>;
  /** Test seam: the delay before a draft write. */
  readonly draftDelayMs?: number;
}

/** Everything the page renders from. */
export interface ConversationLive {
  /** The text in the box. Controlled, because the draft is shared state. */
  readonly draft: string;
  /** Replace the draft and schedule its write. */
  readonly setDraft: (next: string) => void;
  /** The composer's state machine. */
  readonly composer: ComposerController;
  /** The blocks to draw, history first and the arriving turn after it. */
  readonly blocks: readonly Block[];
  /** Whether a turn is currently growing. */
  readonly streaming: boolean;
  /** Whether anything is below the fold, for the "jump to latest" affordance. */
  readonly hasUnseen: boolean;
  /** Scroll to the bottom and follow again. */
  readonly jumpToLatest: () => void;
  /** Send what is in the box, and clear it only once it left. */
  readonly submit: () => void;
  /** Whether the page has a conversation to send into at all. */
  readonly ready: boolean;
}

/**
 * Merge the history and the live turn into one list.
 *
 * A live block whose id already exists replaces it where it stands; anything new
 * is appended. Appending a replacement would draw the same paragraph twice, once
 * as history and once as it grows.
 *
 * @param history the blocks read from the engine
 * @param live the blocks of the turn in flight
 * @returns one list in reading order
 */
export function mergeBlocks(history: readonly Block[], live: readonly Block[]): readonly Block[] {
  if (live.length === 0) return history;
  if (history.length === 0) return live;

  const byId = new Map(live.map((block) => [block.id, block] as const));
  const merged: Block[] = [];

  for (const block of history) merged.push(byId.get(block.id) ?? block);

  const seen = new Set(history.map((block) => block.id));

  for (const block of live) {
    if (!seen.has(block.id)) merged.push(block);
  }

  return merged;
}

/**
 * Build the page's live half.
 *
 * @param options the transport verbs and the conversation
 * @param history the blocks the feed already holds
 * @returns the draft, the turn and the scroll state
 */
export function useConversationLive(
  options: ConversationLiveOptions,
  history: readonly Block[],
): ConversationLive {
  const t = history.length;
  const live = useLiveFeed();
  const [draft, setDraftState] = useState("");
  const [hasUnseen, setHasUnseen] = useState(false);

  /** The last text written per conversation, so a no-op change costs no file write. */
  const lastWritten = useRef<string | null>(null);

  /** The pending write's timer, so a fast typist cannot queue a timer per key. */
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null);

  /**
   * Whether the reader has typed since this conversation was opened.
   *
   * The stored draft is read asynchronously, and filling it in afterwards would
   * overwrite whatever was typed while that read was in flight -- which is the
   * reader's own text, deleted on purpose by nobody.
   */
  const touched = useRef(false);

  /** The scroll follower, created once and kept: it holds the follow decision. */
  const follower = useRef<ScrollFollower | null>(null);

  const conversationId = options.conversationId;

  /** Schedule one draft write; a fast typist must not queue a timer per key. */
  const scheduleWrite = useCallback(
    (text: string): void => {
      if (conversationId === null) return;

      if (pending.current !== null) clearTimeout(pending.current);

      pending.current = setTimeout(() => {
        pending.current = null;

        if (lastWritten.current === text) return;

        lastWritten.current = text;

        void options.writeDraft(conversationId, text).catch(() => {
          // A draft that cannot be written is a lost draft, not a lost message:
          // the reader still has it on screen, and shouting about a failed save
          // would bury the failure that matters.
        });
      }, options.draftDelayMs ?? DRAFT_WRITE_DELAY_MS);
    },
    [conversationId, options],
  );

  const setDraft = useCallback(
    (next: string): void => {
      touched.current = true;
      setDraftState(next);
      scheduleWrite(next);
    },
    [scheduleWrite],
  );

  const composer = useComposerState({
    send: async (text) => {
      const outcome = await options.send(text);

      // The draft is cleared here rather than by the caller: this is the one
      // place that knows the message actually left, and clearing earlier would
      // destroy the text of a send that failed.
      //
      // Written now, not through `scheduleWrite`: that debounce exists to spare a
      // fast typist one disk write per key, and it is exactly wrong here. A reader
      // who sends and closes the window within the delay would have the clear
      // cancelled with the page, and the next launch would hand them back the
      // sentence they just sent.
      if (outcome.kind !== "failed") {
        if (pending.current !== null) {
          clearTimeout(pending.current);
          pending.current = null;
        }

        setDraftState("");
        lastWritten.current = "";

        // No conversation id is a page that has not been told what to store
        // against yet; there is no entry to clear in that case either.
        if (conversationId !== null) {
          void options.writeDraft(conversationId, "").catch(() => {
            // A clear that cannot be written leaves the sent text behind on disk.
            // Nothing can be done about it from here, and it is not worth shouting
            // over the send that already succeeded.
          });
        }
      }

      return outcome;
    },
    stop: options.stop,
  });

  // One read per conversation, before the box shows anything: a page that filled
  // itself a moment later would show the reader their own text arriving twice.
  useEffect(() => {
    if (conversationId === null) return;

    lastWritten.current = null;
    touched.current = false;

    void options
      .readDraft(conversationId)
      .then((stored) => {
        const text = stored ?? "";

        // The reader may have typed while the read was in flight. Their text
        // wins: overwriting it would delete something they wrote on purpose, and
        // the stored draft is only ever the starting point of a box they had not
        // touched yet.
        if (touched.current) return;

        lastWritten.current = text;
        setDraftState(text);
      })
      .catch(() => {
        // No draft is the ordinary case for a new conversation, and a failure to
        // read one must not stop the page from opening.
      });
  }, [conversationId, options.readDraft]);

  // The follower, rebuilt only when the element it watches changes identity.
  useEffect(() => {
    const node = options.scrollRef?.current ?? null;

    if (node === null) return;

    const created = createScrollFollower(() => node);
    follower.current = created;

    const view = node.ownerDocument.defaultView;

    if (view === null) return;

    const onScroll = (): void => {
      created.onScroll();
      setHasUnseen(created.state().hasUnseen);
    };

    node.addEventListener("scroll", onScroll, { passive: true });

    // The follower holds the decision but never watches anything itself: growth
    // has to be reported to it. Without this, a following reader stayed where
    // they were while the answer grew below the fold -- the one thing "follow"
    // is supposed to do, not done.
    //
    // What to watch is the content, not the scroller. The scroller is a fixed
    // height box whose own size does not change when an answer grows; only its
    // `scrollHeight` does. An observer on the scroller therefore never fires, and
    // watching it was why following still did nothing after the report was wired.
    // The first element child is the content column, and its height does grow.
    const Observer = node.ownerDocument.defaultView?.ResizeObserver;
    const content = node.firstElementChild ?? node;
    const resize =
      typeof Observer === "function"
        ? new Observer(() => {
            // `preservingAnchor` with no mutation is exactly the report: while
            // following it scrolls to the bottom, and while not following it
            // leaves the reader's place alone.
            created.preservingAnchor(() => undefined);
            setHasUnseen(created.state().hasUnseen);
          })
        : null;

    resize?.observe(content);

    return () => {
      node.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      follower.current = null;
    };
  }, [options.scrollRef]);

  const submit = useCallback((): void => {
    const text = draft.trim();

    if (text === "") return;

    void composer.send(text);
  }, [composer, draft]);

  const jumpToLatest = useCallback((): void => {
    follower.current?.jumpToLatest();
    setHasUnseen(false);
  }, []);

  // The turn's own transitions, read from the frames rather than guessed from the
  // send: an answer that started is the engine's fact, and a send it accepted and
  // then never ran must not leave the stop button showing over nothing.
  // `null` until the first render settles, so a page mounted onto a turn that is
  // already growing adopts it once rather than being told twice. After that, only
  // a change drives the machine.
  const wasStreaming = useRef<boolean | null>(null);

  useEffect(() => {
    const previous = wasStreaming.current;

    wasStreaming.current = live.streaming;

    if (previous === null) {
      if (live.streaming) composer.turnStarted();

      return;
    }

    if (previous === live.streaming) return;

    if (live.streaming) composer.turnStarted();
    else composer.turnEnded();
  }, [composer, live.streaming]);

  // Following the tail has to survive the arrival itself: the block list grows
  // after the reader asked for the bottom, and a follower told about the growth
  // beforehand cannot know how tall the new content is.
  useEffect(() => {
    follower.current?.preservingAnchor(() => undefined);
  }, [t, live.blocks.length]);

  return {
    draft,
    setDraft,
    composer,
    blocks: mergeBlocks(history, live.blocks),
    streaming: live.streaming,
    hasUnseen,
    jumpToLatest,
    submit,
    ready: options.conversationId !== null,
  };
}
