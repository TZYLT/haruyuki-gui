/**
 * One page's draft lifecycle: read it, follow it, write it, clear what was sent.
 *
 * Why this is a module rather than more code in the page
 *   The conversation page is the largest component in this package and the draft
 *   was the part of it that is not about drawing a conversation. The lifecycle
 *   has its own rules -- three states, a debounced write, one writer, a clear
 *   that must not eat a later keystroke -- and every one of them is testable
 *   without a page, so it lives where it can be read as one thing. The page keeps
 *   a single call and hands the result to the composer.
 *
 * Why the key is the host's mapping
 *   The engine gives every agent its own implicit conversation called `default`,
 *   so a conversation id alone names two different conversations in a host that
 *   scopes its files by owner. The store must be keyed by the same string the
 *   host itself writes: it restores a draft by publishing `share.set(key,
 *   text)`, and a private pair key would make that write invisible to every
 *   page. So the in-memory slot comes from the host's `draftKeyOf`, and a host
 *   that injects nothing gets `conversationId`, exactly the slot its snapshots
 *   already use.
 *
 * Why the draft key is injected
 *   What a draft is stored under is a host decision: the desktop and the editor
 *   have different draft files, and one of them needs a scoped key for its
 *   unowned `default`. The page never learns that mapping. It calls the verbs it
 *   already had -- `readDraft(key)` and `writeDraft(key, text)` -- and keys its
 *   own store with whatever `draftKeyOf` returned, so memory, disk and the
 *   host's own snapshot writes agree by construction.
 *
 * Why a send clears only the version it submitted
 *   The acknowledgement arrives after the keystroke. By then the reader may have
 *   typed again -- in this panel before the box was disabled, in another panel,
 *   or through a command that rewrote the draft. Clearing on arrival would throw
 *   that away, so the clear compares both the text and a write generation: the
 *   same characters typed again after the send are a different version and are
 *   kept. A failed, refused or cancelled send clears nothing at all, and neither
 *   does a compaction, because the box is read-only and nothing was submitted.
 *
 * Why the attachment memory is a port with a view count
 *   Attachments for a conversation are held in memory for as long as somebody is
 *   looking at that conversation, and released when the last view closes. The
 *   module that owns that memory is somebody else's, and its retain is an
 *   idempotent retained-set rather than a counter: this page keeps the count, so
 *   two panels of one conversation retain the pair once and the last one to close
 *   releases it once. Closing one panel therefore never clears the attachments
 *   the other is still showing.
 *
 * Why the writes are closures with stable identity
 *   The page passes them to the composer and to a subscription; a method that
 *   needed its receiver would break the first time one was destructured, and a
 *   fresh closure every render would resubscribe on every keystroke.
 */

import { useCallback, useEffect, useRef } from "react";

import {
  adoptDraft,
  conversationDraftKey,
  draftCarryKey,
  draftSlotKey,
  type DraftKeyOf,
  type DraftScope,
} from "./draft-scope.js";
import type { DraftShare, DraftValue } from "./draft-share.js";
import { useDraft } from "./use-draft.js";

export { conversationDraftKey, type DraftKeyOf, type DraftPair } from "./draft-scope.js";

/** How long a keystroke waits before the draft is written, in milliseconds. */
export const DRAFT_WRITE_DELAY_MS = 500;

/**
 * The pair an attachment memory is held for.
 *
 * Both halves are required: a memory the page cannot name is a memory it has no
 * right to release, because another page -- possibly another agent's -- may be
 * the one holding it.
 */
export interface AttachmentKey {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * What the page calls when a view of a conversation opens and closes.
 *
 * `retain` is an idempotent retained-set, not a counter: the host adds the pair to
 * the memory it keeps, and a repeat for a pair it already holds changes nothing.
 * The page therefore calls it once -- when the first view of a pair opens -- and
 * calls `release` once, when the last view of that pair closes. Views in between
 * neither retain nor release, which is what keeps closing one panel of a
 * conversation from clearing the attachments the other panel is showing.
 *
 * A host that keeps attachments in memory implements both against its own store;
 * a host without one simply never injects a port, and every call here is skipped.
 */
export interface AttachmentMemoryPort {
  retain(key: AttachmentKey): void;
  release(key: AttachmentKey): void;
}

/** One debounced draft write, waiting for its timer to come due. */
interface PendingWrite {
  readonly persistKey: string;
  readonly text: string;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** Options of {@link useWorkspaceDraft}. */
export interface WorkspaceDraftOptions {
  /** The renderer's shared drafts. */
  readonly share: DraftShare;
  /**
   * The agent that owns the conversation, when this page can name it.
   *
   * It does not decide the draft's key -- the host's mapping does -- but this is
   * the owner a scoped mapping keys an implicit `default` conversation by, and
   * the pair the attachment memory and the carry rules name. Omitted or `null`
   * keeps the unnamed path, which is what the editor's panel renders.
   */
  readonly agentId?: string | null;
  /** The conversation, or `null` before one exists. */
  readonly conversationId: string | null;
  /**
   * Whether this page is only a mirror of another view.
   *
   * The focused view is the one writer; the others read. A locked page ignores
   * `set` rather than writing a second cursor into one text.
   */
  readonly locked: boolean;
  /** Read the stored draft for a persistence key; `null` when there is none. */
  readonly readDraft: (persistKey: string) => Promise<string | null>;
  /** Write one draft for a persistence key; the caller debounces. */
  readonly writeDraft: (persistKey: string, text: string) => Promise<void>;
  /**
   * The host's key mapping for a draft; the conversation id when omitted.
   *
   * The in-memory slot is this same key, so a host that publishes its own draft
   * snapshots under a conversation id -- or under a scoped key of its own -- is
   * read by the page with no second mapping to keep in step.
   */
  readonly draftKeyOf?: DraftKeyOf;
  /**
   * Whether the host writes drafts itself from committed edits.
   *
   * In that mode the host also publishes the clear after a send, so the page
   * must not write drafts and must not clear on its own: two writers of one file
   * is the arrangement this module exists to avoid.
   */
  readonly liveDrafts?: boolean;
  /** Test seam: the delay before a draft write. */
  readonly delayMs?: number;
  /** The attachment memory to retain for each open view, when the host has one. */
  readonly attachments?: AttachmentMemoryPort;
}

/** What the page reads and calls. */
export interface WorkspaceDraft {
  /** The draft in the box: text, `null` for a completed read of none, or unread. */
  readonly value: DraftValue;
  /** The key this draft is stored under in memory, for callers that need it. */
  readonly memoryKey: string;
  /** Read the current draft rather than this render's snapshot. */
  readonly read: () => DraftValue;
  /** The write generation, bumped by every edit, so a clear can name one version. */
  readonly version: () => number;
  /** Record the reader's text. Ignored while the page is a mirror. */
  readonly set: (next: string) => void;
  /** Empty the box and its stored draft, whatever it holds. */
  readonly clear: () => void;
  /**
   * Clear the box only if it still holds the version that was sent.
   *
   * @param submitted the text the send was started from
   * @param submittedVersion the write generation at that moment
   */
  readonly clearSubmitted: (
    submitted: string,
    submittedVersion: number,
    source?: "message" | "command",
  ) => void;
  /** Whether the box still holds the text a command was typed into. */
  readonly stillHolds: (submitted: string) => boolean;
}

/**
 * One view of one draft: the lifecycle described in the module header.
 *
 * @param options the shared store, the scope, the lock and the host's verbs
 * @returns the draft, the three write paths and the identity helpers
 */
export function useWorkspaceDraft(options: WorkspaceDraftOptions): WorkspaceDraft {
  const { share, conversationId, locked, readDraft, writeDraft } = options;
  const agentId = options.agentId ?? null;
  const liveDrafts = options.liveDrafts === true;
  const delayMs = options.delayMs ?? DRAFT_WRITE_DELAY_MS;
  const draftKeyOf = options.draftKeyOf ?? conversationDraftKey;

  const scope: DraftScope = { agentId, conversationId };
  const memoryKey = draftSlotKey(scope, draftKeyOf);

  // The subscription is this page's read of the shared draft: one store, read
  // during render and woken after a write, so two panels cannot disagree.
  const value = useDraft(share, memoryKey);

  /**
   * Where this draft is stored, or `null` while there is no conversation.
   *
   * For a conversation this is the same string as {@link memoryKey}: the store
   * slot is the host's key, which is what keeps the host's own snapshot writes
   * visible to every page of the draft. Only a page with no conversation yet
   * has a slot and no stored key.
   */
  const persistKey = conversationId === null ? null : memoryKey;

  /**
   * The version of the text, bumped by the reader's own edits and clears.
   *
   * A send captures it and a clear compares it, so "the version I submitted" is
   * a value rather than a hope that nobody typed the same words again.
   */
  const generation = useRef(0);

  /** The last text written, and the key it was written under. */
  const lastWritten = useRef<{ readonly persistKey: string; readonly text: string } | null>(null);

  /** The one write waiting out the debounce. */
  const pending = useRef<PendingWrite | null>(null);

  /** The scope this page read last, so a scope change can carry text forward. */
  const previousScope = useRef<DraftScope | null>(null);

  /**
   * Write one draft now.
   *
   * Deduplicated against the last write, so a flush followed by the timer that
   * was already due cannot write the same text twice. A transport that rejects
   * or throws is a draft that did not reach the disk, not a page that stops
   * working: the reader still has the text on screen.
   *
   * The store is checked first, so a write that was superseded by a keystroke
   * never writes the older text over it.
   *
   * @param key the persistence key the text belongs to
   * @param text the whole text of the box
   */
  const writeNow = useCallback(
    (key: string, text: string): void => {
      if (share.get(memoryKey) !== text) return;

      const previous = lastWritten.current;

      if (previous !== null && previous.persistKey === key && previous.text === text) return;

      lastWritten.current = { persistKey: key, text };

      try {
        void writeDraft(key, text).catch(() => {
          // A draft that cannot be written is a lost draft, not a lost message:
          // the reader still has it on screen.
        });
      } catch {
        // The rethrow case: a transport that throws instead of rejecting. This
        // also runs from a cleanup, where a throw would abort the conversation
        // switch that is already under way.
      }
    },
    [memoryKey, share, writeDraft],
  );

  /**
   * Write whatever the debounce is holding, now.
   *
   * Called when this page stops being the writer for that text: a conversation
   * switch, the page being hidden, or the page going away. Cancelling instead is
   * how a reader who typed and moved on lost the sentence they had just typed.
   *
   * The store is read again rather than trusting the queued string: an edit that
   * landed after the write was scheduled is the one that has to reach the disk,
   * and a slot that was cleared since (a confirmed send) is a draft that must not
   * be written back. `writeNow` repeats that check for the slot, so a pending
   * write that lost the race writes nothing at all.
   */
  const flushPending = useCallback((): void => {
    const current = pending.current;

    if (current === null) return;

    pending.current = null;
    clearTimeout(current.timer);

    const latest = current.persistKey === memoryKey ? share.get(memoryKey) : undefined;

    writeNow(current.persistKey, typeof latest === "string" ? latest : current.text);
  }, [memoryKey, share, writeNow]);

  /**
   * Schedule one draft write; a fast typist must not queue a timer per key.
   *
   * A pending write for another key is flushed rather than cancelled: the
   * debounce exists to spare the disk, not to decide which conversation's last
   * keystroke survives.
   *
   * @param key the persistence key the text belongs to
   * @param text the whole text of the box
   */
  const scheduleWrite = useCallback(
    (key: string, text: string): void => {
      const current = pending.current;

      if (current !== null) {
        if (current.persistKey === key) clearTimeout(current.timer);
        else flushPending();
      }

      const entry: PendingWrite = {
        persistKey: key,
        text,
        timer: setTimeout(() => {
          // A timer that was superseded or flushed must not write its own text
          // over the newer one: only the entry still in the ref may speak.
          if (pending.current !== entry) return;

          pending.current = null;
          writeNow(entry.persistKey, entry.text);
        }, delayMs),
      };

      pending.current = entry;
    },
    [delayMs, flushPending, writeNow],
  );

  const set = useCallback(
    (next: string): void => {
      // The unfocused panel is a reader, not a writer: a programmatic change must
      // not become the second writer the two panels would then have to merge.
      if (locked) return;

      generation.current += 1;
      share.set(memoryKey, next);

      if (persistKey === null) return;

      if (liveDrafts) void writeDraft(persistKey, next).catch(() => undefined);
      else scheduleWrite(persistKey, next);
    },
    [liveDrafts, locked, memoryKey, persistKey, scheduleWrite, share, writeDraft],
  );

  /**
   * Drop the draft, now and on disk.
   *
   * One implementation, two callers: a message that left, and a command the page
   * consumed instead. Written now, not through the debounce: that delay exists to
   * spare a fast typist one disk write per key, and it is exactly wrong here -- a
   * reader who sends and closes the window within it would have the clear
   * cancelled with the page, and next launch would hand back the sent sentence.
   */
  const clear = useCallback((): void => {
    const outstanding = pending.current;

    if (outstanding !== null && outstanding.persistKey === persistKey) {
      // Cancelled, not flushed: the sentence is being cleared because it was sent,
      // and writing it a moment before the clear would only put it on disk twice.
      pending.current = null;
      clearTimeout(outstanding.timer);
    }

    generation.current += 1;
    share.clear(memoryKey);

    if (persistKey === null) return;

    lastWritten.current = { persistKey, text: "" };

    void writeDraft(persistKey, "").catch(() => {
      // A clear that cannot be written leaves the sent text behind on disk.
      // Nothing can be done about it from here, and it is not worth shouting
      // over the send that already succeeded.
    });
  }, [memoryKey, persistKey, share, writeDraft]);

  /**
   * Clear only the version that was sent.
   *
   * Two facts make a draft "the one that was submitted": the same text, and the
   * same write generation. The text alone is not enough -- a reader can delete a
   * sentence and type the same words again while the engine is answering, and
   * those words are a new draft the reader has not sent. A host that writes
   * drafts itself publishes its own clear for messages. Composer commands
   * that settle in the page still clear the captured draft version here.
   *
   * @param submitted the text the send was started from
   * @param submittedVersion the generation captured at that moment
   */
  const clearSubmitted = useCallback(
    (
      submitted: string,
      submittedVersion: number,
      source: "message" | "command" = "message",
    ): void => {
      if (liveDrafts && source === "message") return;

      if (share.get(memoryKey) !== submitted) return;

      if (generation.current !== submittedVersion) return;

      clear();
    },
    [clear, liveDrafts, memoryKey, share],
  );

  const read = useCallback((): DraftValue => share.get(memoryKey), [memoryKey, share]);
  const stillHolds = useCallback(
    (submitted: string): boolean => share.get(memoryKey) === submitted,
    [memoryKey, share],
  );
  const version = useCallback((): number => generation.current, []);

  // One read per scope, before the box shows anything: a page that filled itself
  // a moment later would show the reader their own text arriving twice.
  useEffect(() => {
    const previous = previousScope.current;

    previousScope.current = { agentId, conversationId };

    if (conversationId === null || persistKey === null) return;

    lastWritten.current = null;

    // Text typed before this page knew where it belonged follows it into the
    // new slot, but only into a slot nobody has read: a stored draft that landed
    // first is a fact, and the reader's own text wins inside `hydrate`.
    if (previous !== null) {
      const carried = draftCarryKey(previous, { agentId, conversationId }, draftKeyOf);

      if (carried !== null) adoptDraft(share, carried, memoryKey);
    }

    // The slot a conversation that did not exist yet left behind, for this
    // owner. A new page on the same conversation picks it up exactly as it did
    // when the key was the bare `UNCONNECTED_DRAFT_KEY`.
    adoptDraft(share, draftSlotKey({ agentId, conversationId: null }, draftKeyOf), memoryKey);

    let cancelled = false;

    void readDraft(persistKey)
      .then((stored) => {
        // `stored` is `null` about as often as it is text: the read completed and
        // there is no draft. It is handed over unchanged, because the store keeps
        // "none stored" apart from "not read yet".
        if (cancelled) return;

        share.hydrate(memoryKey, stored);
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
  }, [agentId, conversationId, memoryKey, persistKey, readDraft, share]);

  // A write due within the debounce must not be dropped by the page going away:
  // the reader closed the panel, not their sentence.
  useEffect(() => () => flushPending(), [flushPending]);

  // The last moment to write. Closing the window destroys the renderer, so a
  // debounce that has not come due yet would go with it; the panel closing on its
  // own is covered above, the window closing is covered here. Both events a page
  // can rely on are used: `pagehide` for the unload and `visibilitychange` for a
  // window that is hidden before it is torn down. The write goes out over the
  // host's existing draft channel immediately -- no second channel and no
  // synchronous one -- and the reply may never arrive, which is why the main
  // process also drains the draft store before it quits.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const submit = (): void => flushPending();
    const onHidden = (): void => {
      if (document.visibilityState === "hidden") submit();
    };

    window.addEventListener("pagehide", submit);
    document.addEventListener("visibilitychange", onHidden);

    return () => {
      window.removeEventListener("pagehide", submit);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [flushPending]);

  // The attachment memory is held for exactly as long as somebody is looking at
  // this pair. The key only exists once both halves are known; a page that cannot
  // name its owner has no memory to retain or release.
  const attachments = options.attachments;
  const hasAttachments = attachments !== undefined;
  const attachmentsRef = useRef<AttachmentMemoryPort | undefined>(attachments);

  // The port is read by an effect that runs once per view, so a host that hands
  // a new object is followed without the view being torn down and re-retained.
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);

  const attachmentAgentId = agentId;
  const attachmentConversationId = conversationId;

  useEffect(() => {
    const port = attachmentsRef.current;

    if (!hasAttachments || port === undefined) return;

    if (attachmentAgentId === null || attachmentConversationId === null) return;

    const key: AttachmentKey = {
      agentId: attachmentAgentId,
      conversationId: attachmentConversationId,
    };

    retainView(share, key, port);

    return () => releaseView(share, key);
  }, [attachmentAgentId, attachmentConversationId, hasAttachments, share]);

  return { value, memoryKey, read, version, set, clear, clearSubmitted, stillHolds };
}

/**
 * One view's registration in a pair's attachment memory.
 *
 * The port is the one that retained: a later view of the same pair may have been
 * handed a different object, and releasing through the object that did not
 * retain would free nothing.
 */
interface AttachmentView {
  readonly port: AttachmentMemoryPort;
  count: number;
}

/**
 * Open views, per store and per pair.
 *
 * A `WeakMap` keyed by the share, exactly as the reload receipts are: the count
 * belongs to the process's one store, and a store that is gone takes its counts
 * with it rather than keeping pages alive.
 */
const viewsByShare = new WeakMap<DraftShare, Map<string, AttachmentView>>();

/**
 * Register one view and retain its pair when it is the first one.
 *
 * The port's retain is an idempotent retained-set, so the pair is retained once
 * and the count here is what decides when it is let go. A second view of the same
 * pair shares that memory; it neither calls retain again nor makes the first
 * view's close release anything.
 *
 * @param share the store the views share
 * @param key the pair being viewed
 * @param port the host's memory
 */
function retainView(share: DraftShare, key: AttachmentKey, port: AttachmentMemoryPort): void {
  let views = viewsByShare.get(share);

  if (views === undefined) {
    views = new Map();
    viewsByShare.set(share, views);
  }

  const id = `${key.agentId}\u0000${key.conversationId}`;
  const held = views.get(id);

  if (held !== undefined) {
    held.count += 1;

    return;
  }

  views.set(id, { port, count: 1 });
  port.retain(key);
}

/**
 * Unregister one view and release the pair when the last one is gone.
 *
 * A release for a pair this module never retained is ignored rather than passed
 * on: a host that wired its port late must not be told to free memory this page
 * did not ask it to hold.
 *
 * @param share the store the views share
 * @param key the pair the view was showing
 */
function releaseView(share: DraftShare, key: AttachmentKey): void {
  const views = viewsByShare.get(share);

  if (views === undefined) return;

  const id = `${key.agentId}\u0000${key.conversationId}`;
  const held = views.get(id);

  if (held === undefined) return;

  held.count -= 1;

  if (held.count > 0) return;

  views.delete(id);

  if (views.size === 0) viewsByShare.delete(share);

  held.port.release(key);
}
