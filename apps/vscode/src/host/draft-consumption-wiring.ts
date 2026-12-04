/**
 * Wiring one panel document to the draft its navigating commands carried.
 *
 * Why this is its own module
 *   The consumption itself is bookkeeping and takes its facts as ports. What the
 *   panel host has to supply is the concrete half: the live copy of the draft
 *   mirror, the activation this document is bound to, and which document the
 *   window currently shows. Keeping that half here leaves the page link to do
 *   what it alone does -- start the command, hear the answer, and let the
 *   document go -- instead of growing a second draft store beside its first.
 *
 * Why focus is read through a book of live documents
 *   A rebuild installs the successor document before the previous one is let go,
 *   so the closing document cannot answer "is another document showing this
 *   conversation" by looking at itself. Each document enters the book when it is
 *   built and leaves it when it is released, and the one the window reads as in
 *   front is the answer. A document that cannot say whether it is in front is
 *   read as focused, which is the state every page had before the flags existed.
 *
 * Why the book is keyed by the shared page map
 *   Every document of one window is handed the same map, and nothing else in the
 *   process is handed that object by accident. The book therefore lives exactly
 *   as long as the window it describes, without a second registry to close at
 *   shutdown and without a module-level singleton that two windows would share.
 *
 * What this module does not do
 *   It does not write a message, add a wire field or open a page. It hands the
 *   page link three verbs -- begin, settle, close -- and keeps the focus answer
 *   the consumption reads at disposal.
 */

import type { CommandReply, ConversationTarget } from "@haruyuki/core";

import {
  createConversationDraftConsumption,
  draftConsumptionOutcomeOf,
  type DraftConsumptionBinding,
  type DraftConsumptionFocus,
  type DraftConsumptionMirror,
  type DraftConsumptionReport,
} from "./conversation-draft-consumption.js";
import type { DraftActivation, PanelDraftSync } from "./draft-sync.js";

/** The mirror half this wiring uses; the rest of the sync is the link's own. */
export type DraftConsumptionSync = Pick<PanelDraftSync, "snapshot" | "clearIfUnchanged">;

/** One live document, as the focus question needs it. */
interface FocusBookEntry {
  /** The panel host's stable instance key; opaque here too. */
  readonly instance: string;
  /** The conversation this document shows now, or `null` before it knows. */
  readonly binding: () => DraftConsumptionBinding | null;
  /** Whether the window reads this document as the one in front. */
  readonly active: () => boolean;
  /** Build order: a rebuild's successor is later than the document it replaces. */
  readonly order: number;
}

/** The one book of one window, kept beside the page map every link shares. */
const BOOKS = new WeakMap<object, Map<string, FocusBookEntry>>();

/** Handed out in build order, so "the newest live document" needs no sorting. */
let built = 0;

/**
 * The book one window's page map names, made on first use.
 *
 * @param host the page map every document of one window shares
 * @returns that window's book
 */
function bookOf(host: object): Map<string, FocusBookEntry> {
  const known = BOOKS.get(host);

  if (known !== undefined) return known;

  const book = new Map<string, FocusBookEntry>();

  BOOKS.set(host, book);

  return book;
}

/**
 * The document the window reads as in front, in the words the consumption takes.
 *
 * A document that cannot answer whether it is in front is treated as in front:
 * the guard may then keep one draft too many, which is the harmless side of the
 * mistake. A document that cannot name a binding is skipped rather than
 * answered, because the question is about a conversation, not about a document.
 *
 * @param host the page map every document of one window shares
 * @returns the newest in-front document with a binding, or `null` when none is
 */
function focusedDocument(host: object): DraftConsumptionFocus | null {
  const book = BOOKS.get(host);

  if (book === undefined) return null;

  let winner: FocusBookEntry | null = null;

  for (const entry of book.values()) {
    if (!entry.active()) continue;
    if (entry.binding() === null) continue;
    if (winner === null || entry.order > winner.order) winner = entry;
  }

  if (winner === null) return null;

  const binding = winner.binding();

  return binding === null ? null : { instance: winner.instance, binding };
}

/** What one page link has to hand over to wire its own draft consumption. */
export interface LinkDraftOptions {
  /** The page map every document of this window shares; the book sits beside it. */
  readonly host: object;
  /** This document's stable instance id, as the panel host minted it. */
  readonly instance: string;
  /** The window's one live draft mirror. */
  readonly sync: DraftConsumptionSync;
  /** The pair this document shows, when its feed has confirmed one. */
  readonly identity: () => ConversationTarget | null;
  /** The activation this document is bound to, or `null` when it has none. */
  readonly activation: () => DraftActivation | null;
  /** Whether the window reads this document as the one in front. */
  readonly active: () => boolean;
  /** Diagnostic sink: codes and reasons, never draft text. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The three moments one document's link has to report. */
export interface LinkDraftConsumption {
  /**
   * Capture the draft a command is about to consume.
   *
   * Sent before the command runs: the answer may land after the document that
   * typed it is gone, and only this side still knows what the draft was.
   */
  begin(run: { readonly nonce: string; readonly path: string }): void;
  /**
   * Record how one command run ended, from the answer itself.
   *
   * A missing answer is `unknown`, never a success: a command whose receipt only
   * says the request arrived has not completed, and its draft is kept.
   */
  settle(nonce: string, reply: CommandReply | null): void;
  /**
   * Let this document go and consume what its successful commands captured.
   *
   * The document is released from the focus book in the same call, so a later
   * disposal cannot see a document that no longer exists.
   */
  close(): Promise<DraftConsumptionReport>;
}

/**
 * Build one document's draft consumption and enter it in its window's book.
 *
 * @param options the mirror, the document's own facts, and the sink
 * @returns the three moments, plus the document's place in the focus book
 */
export function createLinkDraftConsumption(options: LinkDraftOptions): LinkDraftConsumption {
  /** The binding this document trusts now: the pair plus the activation it is in. */
  function binding(): DraftConsumptionBinding | null {
    const identity = options.identity();
    const activation = options.activation();

    if (identity === null || activation === null) return null;

    return {
      home: activation.home,
      generation: activation.generation,
      agentId: identity.agentId,
      conversationId: identity.conversationId,
    };
  }

  /** The activation the host serves now, compared again at disposal. */
  function epoch(): DraftActivation | null {
    return options.activation();
  }

  // The mirror's two verbs are taken under the activation this document is bound
  // to, not under the host's current one: the captured key and the clear have to
  // name the same home even after the window rebound to a new conversation.
  const mirror: DraftConsumptionMirror = {
    snapshot: (target) => options.sync.snapshot(target, options.activation()),
    clearIfUnchanged: (target, version, text) =>
      options.sync.clearIfUnchanged(target, version, text, options.activation()),
  };

  const consumption = createConversationDraftConsumption({
    instance: options.instance,
    mirror,
    binding,
    epoch,
    focused: () => focusedDocument(options.host),
    log: options.log,
  });

  const book = bookOf(options.host);
  const order = ++built;

  book.set(options.instance, {
    instance: options.instance,
    binding,
    active: options.active,
    order,
  });

  let released = false;

  /** Leave the book, but only for the entry this document put there. */
  function release(): void {
    if (released) return;

    released = true;

    const entry = book.get(options.instance);

    if (entry !== undefined && entry.order === order) book.delete(options.instance);

    if (book.size === 0) BOOKS.delete(options.host);
  }

  return {
    begin(run) {
      consumption.begin(run);
    },

    settle(nonce, reply) {
      consumption.settle(nonce, draftConsumptionOutcomeOf(reply));
    },

    async close() {
      const report = await consumption.dispose();

      release();

      return report;
    },
  };
}
