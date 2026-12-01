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
 *
 * Why the draft lives in the shared store
 *   The same conversation can be open in two panels, and there is one unsent
 *   sentence, not two. A page-local `useState` gave each panel its own copy: one
 *   panel showed a draft the other did not, and which one the send button used
 *   depended on which panel the reader happened to press. The store is keyed by
 *   conversation, so a keystroke in one panel is visible in the other on the next
 *   frame, and the page only decides what to draw.
 *
 * Why only the focused panel may write
 *   Two writers on one text either have to merge two cursors (a guess about
 *   where the other one was) or overwrite each other (typing eats typing). One
 *   writer is the only arrangement that cannot lose a keystroke silently. The
 *   other panels stay readable, and when focus moves the new one starts writing
 *   at the next keystroke; there is nothing to confirm, because the reader's act
 *   of moving focus is the decision.
 *
 * Why the box is not seeded while the read is in flight
 *   The read is asynchronous. Seeding the store with the box's current text
 *   would mark the conversation as known and make the stored draft lose -- so a
 *   reader who did nothing would still lose their sentence. The store's own
 *   `hydrate` writes only into an unread slot, and the composer sketches the
 *   unread state rather than pretending it is empty.
 */

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import type { Block } from "@haruyuki/protocol";

import {
  availabilityFromSupport,
  parseComposerInput,
  resolveComposerInput,
  type CommandSupport,
} from "../conversation-commands.js";
import type { ContextLimitTransport, ReloadTransport } from "../conversation-transport.js";
import {
  createDraftShare,
  useDraft,
  useOptionalDraftShare,
  type DraftShare,
  type DraftValue,
} from "../drafts/index.js";
import { createScrollFollower, type ScrollFollower } from "../scroll-follow.js";
import { useComposerState, type ComposerController, type SendOutcome } from "../use-composer.js";
import { useLiveFeed, type LiveFeedReading } from "../live-feed.js";
import {
  holdRetired,
  NO_BLOCK_IDS,
  pruneRetired,
  publishRetired,
  retiredFor,
  subscribeRetired,
  unionOf,
} from "../live-commit-boundary.js";

import { useConversationReload } from "./conversation-command-run.js";
import { useCommandDescriptions } from "./conversation-local-actions.js";
import { useLocalActionCall } from "./conversation-local-call.js";
/** How long a keystroke waits before the draft is written, in milliseconds. */
export const DRAFT_WRITE_DELAY_MS = 500;

/**
 * The store key a page uses before it has a conversation to key a draft by.
 *
 * It is not a conversation id and never goes to disk: a page whose conversation
 * has not been created yet still accepts text, and that text is handed to the
 * conversation when it appears. The value is not shaped like an engine id on
 * purpose, so it cannot collide with one.
 */
export const UNCONNECTED_DRAFT_KEY = "\u0000unconnected";

/** One debounced draft write, waiting for its timer to come due. */
interface PendingWrite {
  readonly conversationId: string;
  readonly text: string;
  readonly timer: ReturnType<typeof setTimeout>;
}

/**
 * A subscriber that never fires.
 *
 * The fallback for a host that keeps one conversation: it supplies no `read` and
 * no `subscribe`, and its own boundary already re-renders this page whenever that
 * one conversation changes. `useSyncExternalStore` requires a stable function, so
 * this is a module constant rather than an inline arrow.
 *
 * @returns an unsubscribe that has nothing to do
 */
function subscribeToNothing(): () => void {
  return () => undefined;
}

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
  readonly liveDrafts?: boolean;
  /**
   * Whether this instance is the focused one, from the page's `active` prop.
   *
   * Only the focused instance writes. Absent means the page has not been taught
   * to pass it; the box then stays writable, because locking an instance on a
   * missing fact would make every page that has not been updated read-only.
   */
  readonly active?: boolean;
  /**
   * Whether a compaction of this conversation is in flight.
   *
   * Derived by the caller from the compaction phase, not owned here: the page
   * must not learn the store's vocabulary. While true the box is read-only for
   * the same reason an unfocused one is -- the reader should not send a message
   * into the history that is being compacted -- and it says nothing, because
   * the panel above the composer is already saying what is happening.
   */
  readonly compactionBusy?: boolean;
  /**
   * Ask for a compaction of this conversation, when the page is wired to one.
   *
   * The page only reports that the reader typed the command. Finding the
   * conversation's owner, calling the command layer and drawing the panel all
   * belong to the host: this page knows a conversation id and nothing else.
   * Absent means the entry is not wired yet; the command then sends nothing
   * rather than falling back to a message the engine would read as prose.
   */
  readonly onCompaction?: () => void;
  /**
   * The page contract's own verb for opening another page, when the host wired
   * it.
   *
   * `/context` and `/usage` are local actions: they put a page in front of the
   * reader instead of sending anything, and they carry the section they want
   * through the params record `openPage` already takes -- the frame persists it
   * and the page reads it back as `props.params`, so naming a section needs no
   * new contract field. Absent means the page has not been taught to pass
   * `openPage` yet; the command then sends nothing and keeps the draft, rather
   * than falling back to a message the engine would read as prose.
   */
  readonly openPage?: (pageId: string, params?: Record<string, unknown>) => void;
  /**
   * The phase of a commit that is being written, or `undefined`.
   *
   * A commit rewrites the conversation on disk and hands the engine's ids to the
   * messages it kept, so the reader's own send keeps a *local* id (`user-msg-...`)
   * that no read will ever serve. A page that merges by id alone therefore draws
   * the sentence twice -- once from history, once from the live store -- and
   * brings back messages the fold removed.
   *
   * The snapshot is taken when the commit *starts*, not when its receipt arrives:
   * a message that finished while the engine was writing is new content, and a
   * snapshot taken at the receipt would retire it. The value is the phase object,
   * whose identity the store changes once per transition.
   */
  readonly compactionCommitting?: unknown;
  /**
   * One per authoritative compaction read that landed, or `undefined`.
   *
   * The page bumps this only after the `reload()` a commit's receipt asked for
   * has settled with a page that differs from what was on screen. It is the read's
   * completion, not a history array identity: a paging request, a loading state or
   * a reload the feed short-circuited all change `history` without being the read
   * a commit is waiting for.
   */
  readonly compactionRead?: number;
  readonly reload?: ReloadTransport;
  /**
   * The context-window write `/context-limit` performs, when the host wired one.
   *
   * The page owns the grammar and the floor; the host owns the engine call and the
   * store writeback. Absent is a real state -- a shell with no settings route --
   * and the command then says it is not available here instead of sending the
   * line as a message the engine would read as prose.
   */
  readonly contextLimit?: ContextLimitTransport;
  /**
   * The renderer's one draft share, when the caller wants to pass it directly.
   *
   * Normally the share arrives through {@link useOptionalDraftShare} -- the
   * shell provides one above every page -- so a page needs no prop for it. This
   * option exists for a test or a host that wires the share itself, and it wins
   * over the provided one when both are present.
   */
  readonly drafts?: DraftShare;
  /** The element the conversation scrolls in, once it exists. */
  readonly scrollRef?: RefObject<HTMLElement | null>;
  /** Test seam: the delay before a draft write. */
  readonly draftDelayMs?: number;
}

/** Everything the page renders from. */
export interface ConversationLive {
  /**
   * The draft in the box: text, `null` when a completed read found none, or
   * `undefined` when nothing has been read or typed yet.
   *
   * The page hands this straight to the composer, which draws the three states
   * differently. A page that wrote `draft ?? ""` here would report a failed read
   * as an empty box and lose the distinction the store exists to keep.
   */
  readonly draft: DraftValue;
  /** Replace the draft and schedule its write. Ignored while locked. */
  readonly setDraft: (next: string) => void;
  /**
   * Whether this instance is read-only because another one has the focus or a
   * compaction of this conversation is in flight.
   */
  readonly locked: boolean;
  /** The composer's state machine. */
  readonly composer: ComposerController;
  /** The blocks to draw, history first and the arriving turn after it. */
  readonly blocks: readonly Block[];
  /** Whether a turn is currently growing. */
  readonly streaming: boolean;
  /**
   * Whether new content will scroll into view on its own.
   *
   * The page draws its "jump to latest" affordance whenever this is false, which
   * is exactly "the reader is not at the bottom". Whether there is anything new
   * below is a different question, and the tab title answers it.
   */
  readonly following: boolean;
  /** Scroll to the bottom and follow again. */
  readonly jumpToLatest: () => void;
  /** Send what is in the box, or run the one command it holds. */
  readonly submit: () => void;
  readonly sendAsMessage: () => void;
  readonly commandIssue: CommandIssue | null;
  /**
   * The line the last setting command left, or `null`.
   *
   * Two commands answer here, because neither opens a page the reader can watch:
   * `/context-limit` states the window that now applies once the host says the
   * engine took it, or the engine's own words when it refused, and `/context
   * pending` states what the report said -- or why no report was read. A refusal
   * the page decided itself leaves the text where it was typed.
   */
  readonly contextLimitReceipt: string | null;
  readonly reloadState: ReturnType<typeof useConversationReload>["state"];
  readonly reloadSupport: CommandSupport;
  readonly openCommandMenuSignal: number;
  /**
   * What the command menu says about each row, in the reader's language.
   *
   * The copy sits beside the command table rather than in the page, so a command
   * added there arrives with its description instead of waiting for a second
   * list to catch up. A page hands this straight to the composer.
   */
  readonly commandDescriptions: ReturnType<typeof useCommandDescriptions>;
  /** Whether the page has a conversation to send into at all. */
  readonly ready: boolean;
}

type CommandIssue = "unknown-command" | "invalid-params" | "unsupported" | "unconfirmed";

/**
 * Merge the history and the live turn into one list.
 *
 * A live block whose id already exists replaces it where it stands; anything new
 * is appended. Appending a replacement would draw the same paragraph twice, once
 * as history and once as it grows.
 *
 * @param history the blocks read from the engine
 * @param live the blocks of the turn in flight
 * @param superseded the live ids a committed compaction's own read replaced; a
 *   block whose id is here and absent from `history` is dropped instead of
 *   appended. Blocks outside this set are always kept, so an answer that is still
 *   arriving, or one a second pane sent after the commit, survives the merge.
 * @returns one list in reading order
 */
/**
 * Whether a block has stopped growing.
 *
 * Not every block carries a status -- an image is finished the moment it exists --
 * so a missing one means settled, and only an explicit `streaming` is unfinished.
 *
 * @param block one block of the live turn
 * @returns true when no further frame can change it
 */
function isSettled(block: Block): boolean {
  return !("status" in block) || block.status === "complete";
}

export function mergeBlocks(
  history: readonly Block[],
  live: readonly Block[],
  superseded: ReadonlySet<string> = NO_BLOCK_IDS,
): readonly Block[] {
  if (live.length === 0) return history;
  // Nothing read yet: the live turn is the whole list, but a block a commit's
  // read has replaced is still gone -- the reader sent it, the fold rewrote it.
  if (history.length === 0) {
    return superseded.size === 0 ? live : live.filter((block) => !superseded.has(block.id));
  }

  const byId = new Map(live.map((block) => [block.id, block] as const));
  const merged: Block[] = [];

  for (const block of history) merged.push(byId.get(block.id) ?? block);

  const seen = new Set(history.map((block) => block.id));

  for (const block of live) {
    if (seen.has(block.id)) continue;
    // A block the authoritative history has since replaced: it is not in the
    // list, but keeping the live copy would draw the same sentence again or
    // resurrect a message the fold removed.
    if (superseded.has(block.id)) continue;

    merged.push(block);
  }

  return merged;
}

/**
 * Build the page's live half.
 *
 * @param options the transport verbs, the conversation and the compaction seams
 * @param history the blocks the feed already holds
 * @returns the draft, the turn and the scroll state
 */
export function useConversationLive(
  options: ConversationLiveOptions,
  history: readonly Block[],
): ConversationLive {
  const feed = useLiveFeed();
  const conversationId = options.conversationId;
  const contextLimit = options.contextLimit;
  const commandDescriptions = useCommandDescriptions();

  // The live turn of the conversation this page draws, not of whichever one the
  // window happens to be showing. A host that keeps one conversation supplies no
  // `read`, and the flat fields it does supply are then that conversation's -- so
  // the fallback is the same value, not a second answer. A host that keeps a
  // bucket per conversation supplies the read, and two panes on two conversations
  // then draw two different turns instead of the window's one.
  const bucket = useSyncExternalStore(
    // A host that supplies no subscriber is redrawn by its own boundary, which
    // is what already re-renders this page today; subscribing is additive.
    feed.subscribe ?? subscribeToNothing,
    () => feed.read?.(conversationId) ?? feed,
  );
  const live: LiveFeedReading = feed.read === undefined ? feed : bucket;

  /**
   * The live ids a commit's authoritative read has replaced.
   *
   * The snapshot is taken when the commit starts and applied only when the read
   * it asks for has landed. Everything settled and on screen at that start belongs
   * to the history about to be read; a block that finishes afterwards is new
   * content and was never in the snapshot, so it survives.
   *
   * The snapshot is never taken from a clock: the store publishes one phase object
   * per transition and the page bumps one read generation per landed reload, so
   * both ends are identities rather than times.
   */
  const commitSnapshot = useRef<ReadonlySet<string> | null>(null);
  const snapshotFrom = useRef<unknown>(null);
  const appliedRead = useRef<unknown>(null);
  const [superseded, setSuperseded] = useState<ReadonlySet<string>>(NO_BLOCK_IDS);

  // A page can be switched from one conversation to another; a snapshot and the
  // ids it retired describe the previous one and must not leak into this one.
  useEffect(() => {
    commitSnapshot.current = null;
    snapshotFrom.current = null;
    appliedRead.current = null;
    setSuperseded(NO_BLOCK_IDS);
  }, [conversationId]);

  useEffect(() => {
    const committing = options.compactionCommitting;

    if (committing === undefined || committing === null || snapshotFrom.current === committing) {
      return;
    }

    snapshotFrom.current = committing;
    // Only what has finished: an answer still growing was not part of the fold,
    // and anything that finishes after this point is newer than it.
    commitSnapshot.current = new Set(live.blocks.filter(isSettled).map((block) => block.id));
  }, [live.blocks, options.compactionCommitting]);

  useEffect(() => {
    const read = options.compactionRead;

    if (read === undefined || appliedRead.current === read) return;

    appliedRead.current = read;

    const snapshot = commitSnapshot.current;

    // Nothing was armed, or a commit was cancelled before it wrote anything.
    if (snapshot === null) return;

    commitSnapshot.current = null;

    const present = new Set(history.map((block) => block.id));
    const next = new Set([...superseded].filter((id) => !present.has(id)));

    for (const id of snapshot) {
      // A folded-away id is retired; one the read kept is replaced by history
      // under its own id, which the merge already prefers.
      if (!present.has(id)) next.add(id);
    }

    if (next.size !== superseded.size || [...next].some((id) => !superseded.has(id))) {
      setSuperseded(next);
      // A second page on this conversation reads the same live store and needs
      // the same verdict; publishing it here is what keeps two panes agreeing
      // without either of them guessing from the history alone.
      publishRetired(conversationId, next);
    }
  }, [conversationId, history, options.compactionRead, superseded]);

  /*
   * One page drawing the conversation, for as long as it is mounted: the verdict
   * belongs to the conversation while somebody is looking at it, and the last
   * page to leave drops it.
   */
  useEffect(() => holdRetired(conversationId), [conversationId]);

  /* Keep the verdict inside the live store: an id it dropped draws nothing. */
  useEffect(() => {
    pruneRetired(conversationId, new Set(live.blocks.map((block) => block.id)));
  }, [conversationId, live.blocks]);

  /**
   * What another page on this conversation already retired.
   *
   * Only a page that ran the commit knows the boundary. A mirror page never sees
   * the phase, so it reads the verdict from here instead of inferring one from
   * the history: a message that arrived while the other page was writing is not
   * in that verdict and therefore survives.
   */
  const retiredElsewhere = useSyncExternalStore(subscribeRetired, () => retiredFor(conversationId));

  // Following, until the reader scrolls away: a page that opens at the newest
  // message should not offer to go there.
  const [following, setFollowing] = useState(true);

  const onCompaction = options.onCompaction;
  const openPage = options.openPage;

  // Read-only has two causes and one look: another instance holds the focus, or
  // a compaction is rewriting the history this box would send into. Neither adds
  // a sentence -- the panel above says what is happening, and a second line
  // would be a second place the wording lives.
  const locked = options.active === false || options.compactionBusy === true;

  /**
   * The share this page writes through.
   *
   * The normal path is the renderer's share, provided above every page by the
   * shell: it is what makes two panels of one conversation agree. The explicit
   * `drafts` option is the same seam for a test or a host that wires the share
   * itself, and it wins when both are present.
   *
   * With neither, the page falls back to a private share so it still draws and
   * still writes its own drafts. That is a degraded path, not a second design:
   * a private share is single-panel correct and silently stops a second panel
   * from agreeing, which is the failure the shared store exists to remove. A
   * shell that wants the shared behaviour provides the share.
   *
   * The private share is not disposed on unmount: a StrictMode mount runs the
   * cleanup and then mounts again with the same refs, so disposing there would
   * leave the second mount reading a dead store and its typed text
   * unrecoverable. Nothing outlives the component either way -- the share is
   * reachable only from this ref, so the collector takes it with the page, and
   * its listeners were detached by `useDraft` when the page went away.
   */
  const provided = useOptionalDraftShare();
  const privateShare = useRef<DraftShare | null>(null);
  const share = options.drafts ?? provided ?? (privateShare.current ??= createDraftShare());

  /** The key this page's text lives under until a conversation id exists. */
  const draftKey = conversationId ?? UNCONNECTED_DRAFT_KEY;

  // The subscription is this page's read of the shared draft. It re-renders the
  // page when any panel writes, which is the whole of the cross-panel sync.
  const draft = useDraft(share, draftKey);
  const [issue, setIssue] = useState<{
    readonly draftKey: string;
    readonly text: string;
    readonly kind: CommandIssue;
  } | null>(null);
  const [openCommandMenuSignal, setOpenCommandMenuSignal] = useState(0);
  const commandIssue = issue?.draftKey === draftKey && issue.text === draft ? issue.kind : null;

  /**
   * The last text written, together with the conversation it belongs to.
   *
   * The conversation is part of the record because a page can be switched from
   * one conversation to another: a bare string would let the same sentence
   * suppress the write in the second conversation.
   */
  const lastWritten = useRef<{
    readonly conversationId: string;
    readonly text: string;
  } | null>(null);

  /**
   * The one write waiting out the debounce: what it would write, and its timer.
   *
   * The payload is kept beside the timer so a write can be flushed before it is
   * cancelled. A page that moves to another conversation must not trade the old
   * conversation's keystroke for the new one's debounce.
   */
  const pending = useRef<PendingWrite | null>(null);

  /** The scroll follower, created once and kept: it holds the follow decision. */
  const follower = useRef<ScrollFollower | null>(null);

  const writeDraft = options.writeDraft;
  const draftDelayMs = options.draftDelayMs ?? DRAFT_WRITE_DELAY_MS;

  /**
   * Write one draft now.
   *
   * Deduplicated against the last write, so a flush followed by the timer that was
   * already due cannot write the same text twice. Failure-proof on purpose: a
   * transport that rejects, or one that throws before it returns a promise, is a
   * draft that did not reach the disk -- not a page that stops working, and not a
   * switch that has to be abandoned half-way.
   *
   * @param id the conversation the text belongs to
   * @param text the whole text of the box
   */
  const writeNow = useCallback(
    (id: string, text: string): void => {
      if (share.get(id) !== text) return;

      const previous = lastWritten.current;

      if (previous !== null && previous.conversationId === id && previous.text === text) return;

      lastWritten.current = { conversationId: id, text };

      try {
        void writeDraft(id, text).catch(() => {
          // A draft that cannot be written is a lost draft, not a lost message:
          // the reader still has it on screen, and shouting about a failed save
          // would bury the failure that matters.
        });
      } catch {
        // The rethrow case: a transport that throws instead of rejecting. Swallowed
        // here because this also runs from a cleanup, where a throw would abort the
        // conversation switch that is already under way.
      }
    },
    [share, writeDraft],
  );

  /**
   * Write whatever the debounce is holding, now.
   *
   * Called when this page stops being the writer for that text: a conversation
   * switch, or the page going away. Cancelling instead is how a reader who typed
   * and moved on lost the sentence they had just typed.
   */
  const flushPending = useCallback((): void => {
    const current = pending.current;

    if (current === null) return;

    pending.current = null;
    clearTimeout(current.timer);
    writeNow(current.conversationId, current.text);
  }, [writeNow]);

  /**
   * Schedule one draft write; a fast typist must not queue a timer per key.
   *
   * A pending write for another conversation is flushed rather than cancelled: the
   * debounce exists to spare the disk, not to decide which conversation's last
   * keystroke survives.
   *
   * @param id the conversation the text belongs to
   * @param text the whole text of the box
   */
  const scheduleWrite = useCallback(
    (id: string, text: string): void => {
      const current = pending.current;

      if (current !== null) {
        if (current.conversationId === id) clearTimeout(current.timer);
        else flushPending();
      }

      const entry: PendingWrite = {
        conversationId: id,
        text,
        timer: setTimeout(() => {
          // A timer that was superseded or flushed must not write its own text over
          // the newer one: only the entry still in the ref may speak.
          if (pending.current !== entry) return;

          pending.current = null;
          writeNow(entry.conversationId, entry.text);
        }, draftDelayMs),
      };

      pending.current = entry;
    },
    [draftDelayMs, flushPending, writeNow],
  );

  const setDraft = useCallback(
    (next: string): void => {
      // The unfocused panel is a reader, not a writer: a programmatic change must
      // not become the second writer the two panels would then have to merge.
      if (locked) return;

      share.set(draftKey, next);

      if (conversationId === null) return;

      if (options.liveDrafts === true) void writeDraft(conversationId, next).catch(() => undefined);
      else scheduleWrite(conversationId, next);
    },
    [conversationId, draftKey, locked, options.liveDrafts, scheduleWrite, share, writeDraft],
  );

  /**
   * Drop the draft, now and on disk.
   *
   * One implementation, two callers: a message that left, and a command the page
   * consumed instead. A second copy of this block in the command arm is exactly
   * how `/compact` would be left in the box -- the arm that forgets to duplicate
   * the debounce cancellation keeps a scheduled write alive, and the next Enter
   * fires the command again.
   *
   * Written now, not through `scheduleWrite`: that debounce exists to spare a
   * fast typist one disk write per key, and it is exactly wrong here. A reader
   * who sends and closes the window within the delay would have the clear
   * cancelled with the page, and the next launch would hand them back the
   * sentence they just sent.
   */
  const clearDraft = useCallback((): void => {
    const outstanding = pending.current;

    if (outstanding?.conversationId === conversationId) {
      // Cancelled, not flushed: the sentence is being cleared because it was sent,
      // and writing it a moment before the clear would only put it on disk twice.
      pending.current = null;
      clearTimeout(outstanding.timer);
    }

    share.clear(draftKey);

    // No conversation id is a page that has not been told what to store against
    // yet; there is no entry to clear in that case either.
    if (conversationId === null) return;

    lastWritten.current = { conversationId, text: "" };

    void writeDraft(conversationId, "").catch(() => {
      // A clear that cannot be written leaves the sent text behind on disk.
      // Nothing can be done about it from here, and it is not worth shouting
      // over the send that already succeeded.
    });
  }, [conversationId, draftKey, share, writeDraft]);

  const reload = useConversationReload(share, draftKey, options.reload, clearDraft);
  const reloadSupport = options.reload?.availability ?? "unknown";

  const composer = useComposerState({
    send: async (text) => {
      const submitted = share.get(draftKey);
      const outcome = await options.send(text);

      // The draft is cleared here rather than by the caller: this is the one
      // place that knows the message actually left, and clearing earlier would
      // destroy the text of a send that failed.
      if (
        outcome.kind !== "failed" &&
        options.liveDrafts !== true &&
        share.get(draftKey) === submitted
      )
        clearDraft();

      return outcome;
    },
    stop: options.stop,
  });

  // One read per conversation, before the box shows anything: a page that filled
  // itself a moment later would show the reader their own text arriving twice.
  useEffect(() => {
    if (conversationId === null) return;

    lastWritten.current = null;

    // Text typed before the conversation existed belongs to it now, and it is
    // the only copy: hand it over before the read, so a stored draft cannot win
    // over something the reader wrote on purpose.
    const waiting = share.get(UNCONNECTED_DRAFT_KEY);

    if (
      share.get(conversationId) === undefined &&
      waiting !== undefined &&
      waiting !== null &&
      waiting !== ""
    ) {
      share.hydrate(conversationId, waiting);
      share.clear(UNCONNECTED_DRAFT_KEY);
    }

    let cancelled = false;

    void options
      .readDraft(conversationId)
      .then((stored) => {
        // `stored` is `null` about as often as it is text: the read completed and
        // there is no draft. It is handed over unchanged, because the store keeps
        // "none stored" apart from "not read yet". A keystroke that landed while
        // this read was in flight wins inside `hydrate`, without a flag here.
        if (cancelled) return;

        share.hydrate(conversationId, stored);
      })
      .catch(() => {
        // A failed read leaves the slot unread, which is the truth, and the
        // composer marks the box as unread and keeps it typeable. Recording
        // `null` here would claim the conversation has no draft, and a later
        // successful read could then no longer fill the box.
      });

    return () => {
      cancelled = true;
    };
  }, [conversationId, options.readDraft, share]);

  // A write due within the debounce must not be dropped by the page going away: the
  // reader closed the panel, not their sentence. Kept in its own effect so that a
  // transport whose identity churns cannot turn the debounce into a write per render.
  useEffect(() => () => flushPending(), [flushPending]);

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
      setFollowing(created.state().following);
    };

    node.addEventListener("scroll", onScroll, { passive: true });

    // The follower holds the decision but never watches anything itself: growth
    // has to be reported to it. Without this, a following reader stayed where
    // they were while the answer grew below the fold -- the one thing "follow"
    // is supposed to do, not done.
    //
    // Two observers, because they answer two different questions and either one
    // alone leaves a hole:
    //
    // `ResizeObserver` on the content column catches growth that is not a DOM
    // change at all: an image finishing decode, a font arriving, a highlight pass
    // that changes line heights. It must watch the content rather than the
    // scroller, because the scroller is a fixed-height box whose own size never
    // changes when an answer grows -- watching it was why following still did
    // nothing after the report was wired at all.
    //
    // `MutationObserver` on the scroller's subtree catches the case the first one
    // cannot: the content column is whichever child the page drew this render, so
    // a fixed reference to "the first element child" goes stale the moment the
    // body switches between a skeleton, a state panel and the message list. A
    // subtree watch does not care which node is the column today.
    const report = (): void => {
      // `preservingAnchor` with no mutation is exactly the report: while
      // following it scrolls to the bottom, and while not following it leaves the
      // reader's place alone.
      created.preservingAnchor(() => undefined);
      setFollowing(created.state().following);
    };

    const Observer = node.ownerDocument.defaultView?.ResizeObserver;
    const reveal = node.ownerDocument.defaultView?.MutationObserver;
    const content = node.firstElementChild ?? node;

    const resize = typeof Observer === "function" ? new Observer(() => report()) : null;

    resize?.observe(content);

    const mutation = typeof reveal === "function" ? new reveal(() => report()) : null;

    mutation?.observe(node, { childList: true, characterData: true, subtree: true });

    return () => {
      node.removeEventListener("scroll", onScroll);
      resize?.disconnect();
      mutation?.disconnect();
      follower.current = null;
    };
  }, [options.scrollRef]);

  // Hoisted rather than written inline: the local-action caller lists it as a
  // dependency, so a fresh arrow on every render would be an input that can never
  // be seen as unchanged. It answers about the draft store and the key, nothing
  // else, so those two are the whole of its dependencies.
  const stillHolds = useCallback(
    (submitted: string): boolean => share.get(draftKey) === submitted,
    [draftKey, share],
  );

  // The local commands' caller: which action ran, and the line the last one left.
  // It owns the deferred clear because it owns the wait that decides it.
  const localCall = useLocalActionCall({
    conversationId,
    ...(contextLimit === undefined ? {} : { contextLimit }),
    clearDraft,
    openCommandMenu: () => setOpenCommandMenuSignal((count) => count + 1),
    ...(openPage === undefined ? {} : { openPage }),
    ...(onCompaction === undefined ? {} : { onCompaction }),
    stillHolds,
  });

  const submit = useCallback((): void => {
    // Nothing to send while the draft is unread or absent, and an unfocused or
    // compacting panel must not send at all: its box is the reader's mirror, not
    // a second writer racing the focused one.
    const raw = share.get(draftKey);
    if (!raw?.trim() || locked) return;
    if (composer.state === "sending" || composer.state === "streaming") return;

    const input = resolveComposerInput(raw, availabilityFromSupport({ reload: reloadSupport }));
    setIssue(null);
    switch (input.kind) {
      case "message":
        void composer.send(raw.trim());
        break;
      case "incomplete":
        setOpenCommandMenuSignal((count) => count + 1);
        break;
      case "unknown":
        setIssue({ draftKey, text: raw, kind: "unknown-command" });
        break;
      case "invalid-params":
        setIssue({ draftKey, text: raw, kind: "invalid-params" });
        break;
      case "unavailable":
        setIssue({
          draftKey,
          text: raw,
          kind: reloadSupport === "unsupported" ? "unsupported" : "unconfirmed",
        });
        break;
      case "command":
        if (input.definition.action.kind === "engine") {
          reload.run();
          break;
        }

        // The action, the words after its name, and the line it was typed into:
        // the caller runs it and waits out the one write that answers later.
        localCall.run(input.definition.action.localAction, input.params, raw);
        break;
    }
  }, [composer, draftKey, localCall.run, locked, reload.run, reloadSupport, share]);

  const sendAsMessage = useCallback((): void => {
    const raw = share.get(draftKey);
    if (locked || commandIssue !== "unknown-command" || raw === undefined || raw === null) return;
    if (issue?.text !== raw || parseComposerInput(raw).kind !== "unknown") return;
    if (composer.state === "sending" || composer.state === "streaming") return;

    setIssue(null);
    void composer.send(raw.trim());
  }, [commandIssue, composer, draftKey, issue, locked, share]);

  const jumpToLatest = useCallback((): void => {
    follower.current?.jumpToLatest();
    // The page moved to the bottom, so it is following again; the affordance has
    // nothing left to offer until the reader scrolls away.
    setFollowing(true);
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
  //
  // Keyed on the blocks themselves rather than their count. A streaming answer is
  // one block whose *text* grows: the message id is stable, the id is stable, and
  // the array length never changes until the next paragraph starts. A report that
  // waited for the length to change therefore missed almost every delta of an
  // answer -- the page sat still while the text printed below the fold, and moved
  // only when a new block happened to appear, which reads exactly like "cannot
  // keep up, then stops".
  //
  // A changed array identity is what the store produces when anything in it
  // changed (it keeps the same object when nothing did), so this is one effect run
  // per delta and no run for a re-render that changed nothing.
  useEffect(() => {
    follower.current?.preservingAnchor(() => undefined);
  }, [history, live.blocks]);

  return {
    draft,
    setDraft,
    locked,
    composer,
    blocks: mergeBlocks(history, live.blocks, unionOf(superseded, retiredElsewhere)),
    streaming: live.streaming,
    following,
    jumpToLatest,
    submit,
    sendAsMessage,
    commandIssue,
    contextLimitReceipt: localCall.receipt,
    reloadState: reload.state,
    reloadSupport,
    openCommandMenuSignal,
    commandDescriptions,
    ready: options.conversationId !== null,
  };
}
