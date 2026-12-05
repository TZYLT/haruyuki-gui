/**
 * The desktop container for the shared dream page.
 *
 * ## What this module owns
 *
 * The page body in `packages/ui/src/page/dream` draws one `DreamPageProps`: the
 * host's verbs, the wording, the clock presentation and the scope key. This
 * module is the half that produces those props on the desktop. It builds the
 * eight verbs from the pane's transport, maps every answer into the page's
 * outcome union through the decoders in `./dream-page-state.js`, passes the scope
 * key the page resets on, and answers locally when the pane has no claim to send
 * with. The mapping itself lives beside this file, so what an answer means can
 * be tested without React and the container stays about wiring.
 *
 * ## Why the transport is injected
 *
 * A dream transport is built once per pane from the claim that pane's bind
 * issued; it is the only thing that knows how to reach the route and it never
 * re-reads a claim it was not given. A container that built its own transport
 * would need the claim, the bridge and the retry policy, all of which are the
 * host's. So this module takes the transport as a value and its tests use a
 * fake; the real bridge never appears here.
 *
 * ## Why the run and the clear build their own receipt arms
 *
 * A manual run and a whole-queue clear answer more than a reading, so their verbs
 * decode the route's receipt instead of a reading: the run's started arm carries
 * the status and queue the host read after it, and a follow-up read that produced
 * nothing is passed through in `readBackFailures` so the page can say "started,
 * state not read" instead of guessing. A clear's count is only forwarded once the
 * host read the queue back empty. A budget the engine refuses is refused with the
 * engine's sentence; nothing here clamps it into a value the engine might accept.
 *
 * ## Why the page resets and this module does not
 *
 * A scope switch and a reconnect both arrive as a render where the pane names a
 * new scope. The shared body already keeps a generation counter, clears its
 * draft and queue, and drops every answer that started under a generation it
 * has left. Re-implementing that here would be two sources of truth for one
 * rule. This module's job is to hand the page the one key that names the scope
 * (home, agent, conversation, connection generation and whether the claim is
 * held) so the page's own reset fires; the test below proves the drop happens
 * through this container's props.
 */

import { useMemo, type ReactElement } from "react";

import { DreamPage } from "@haruyuki/ui";
import type {
  DreamFailureView,
  DreamInstantFormatter,
  DreamNoteView,
  DreamOutcome,
  DreamPageActions,
  DreamPageProps,
  DreamRunReceipt,
  DreamSettingsView,
  DreamStatusView,
  DreamTranslate,
} from "@haruyuki/ui";

import {
  DREAM_PAGE_UNREADABLE_CLEAR_SENTENCE,
  DREAM_PAGE_UNREADABLE_NOTE_SENTENCE,
  DREAM_PAGE_UNREADABLE_REMOVAL_SENTENCE,
  DREAM_PAGE_UNREADABLE_RUN_SENTENCE,
  dreamClearReceiptOf,
  dreamFailureViewOf,
  dreamNoClaimFailure,
  dreamNoteViewOf,
  dreamNotesViewOf,
  dreamPaneIsReadable,
  dreamRemoveReceiptOf,
  dreamRunReceiptOf,
  dreamScopeKeyOf,
  dreamSettingsEchoOfPatch,
  dreamSettingsViewOf,
  dreamStatusViewOf,
  dreamThrewFailure,
  dreamUnreadableFailure,
  type DreamPaneFacts,
  type DreamPageTransport,
  type DreamTransportReply,
} from "./dream-page-state.js";

export {
  DREAM_PAGE_NO_CLAIM_SENTENCE,
  DREAM_PAGE_TRANSPORT_THREW_SENTENCE,
  DREAM_PAGE_UNREADABLE_CLEAR_SENTENCE,
  DREAM_PAGE_UNREADABLE_NOTE_SENTENCE,
  DREAM_PAGE_UNREADABLE_REMOVAL_SENTENCE,
  DREAM_PAGE_UNREADABLE_RUN_SENTENCE,
  DREAM_TRANSPORT_FAILURE_CODES,
  dreamClearReceiptOf,
  dreamFailureKindOf,
  dreamFailureViewOf,
  dreamNoteViewOf,
  dreamNotesViewOf,
  dreamNoClaimFailure,
  dreamPaneIsReadable,
  dreamRemoveReceiptOf,
  dreamRunReceiptOf,
  dreamScopeKeyOf,
  dreamSettingsEchoOfPatch,
  dreamSettingsViewOf,
  dreamStatusViewOf,
  dreamThrewFailure,
  dreamUnreadableFailure,
} from "./dream-page-state.js";
export type {
  DreamPaneFacts,
  DreamPageTransport,
  DreamTransportFailure,
  DreamTransportFailureCode,
  DreamTransportReply,
} from "./dream-page-state.js";

/* ------------------------------------------------------------------------- */
/* The hook                                                                  */
/* ------------------------------------------------------------------------- */

/** What the container needs from its host. */
export interface DreamPageContainerOptions {
  /** The one transport this pane's claim was built for. */
  readonly transport: DreamPageTransport;
  /** The home, agent, conversation, generation and claim the pane is drawing for. */
  readonly pane: DreamPaneFacts;
  /** The copy the page draws, injected so no sentence is hard-coded here. */
  readonly t?: DreamTranslate;
  /** The clock presentation the host wants; omitted keeps the page's own. */
  readonly formatInstant?: DreamInstantFormatter;
}

/** How one read answers when the transport cannot be asked at all. */
type ReadAnswer<T> = (transport: DreamPageTransport) => Promise<DreamTransportReply>;

/**
 * Decode one read, or answer the failure that prevented a value.
 *
 * The helper exists so the three reads share one classification: a local
 * refusal, a thrown port, a classified route failure and an unreadable answer
 * are told apart exactly once, rather than three times with slightly different
 * wording.
 *
 * @param answer the port call
 * @param decode the decoder for its reading
 * @param sentence the sentence naming what could not be read
 * @returns the page's outcome
 */
async function readOutcome<T>(
  answer: ReadAnswer<T>,
  decode: (raw: unknown) => T | null,
  sentence: string,
  transport: DreamPageTransport,
): Promise<DreamOutcome<T>> {
  let reply: DreamTransportReply;

  try {
    reply = await answer(transport);
  } catch {
    return { ok: false, failure: dreamThrewFailure() };
  }

  if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

  const value = decode(reply.reading);

  return value === null
    ? { ok: false, failure: dreamUnreadableFailure(sentence) }
    : { ok: true, value };
}

/**
 * Build the page's verbs for one pane.
 *
 * A pane without a usable claim gets verbs that answer the local failure and
 * never touch the transport, so the page names the gap instead of drawing an
 * empty queue as if the engine had said it was empty.
 *
 * @param transport the pane's transport
 * @param readable whether the pane can send anything at all
 * @returns the page's verbs
 */
function buildActions(transport: DreamPageTransport, readable: boolean): DreamPageActions {
  /**
   * Answer one local refusal when the pane cannot ask.
   *
   * @returns the failure, or `null` when the pane may ask
   */
  const localRefusal = (): DreamFailureView | null => (readable ? null : dreamNoClaimFailure());

  return {
    readStatus: async (): Promise<DreamOutcome<DreamStatusView>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      return readOutcome((link) => link.readStatus(), dreamStatusViewOf, "status", transport);
    },

    readSettings: async (): Promise<DreamOutcome<DreamSettingsView>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      return readOutcome((link) => link.readSettings(), dreamSettingsViewOf, "settings", transport);
    },

    readNotes: async (): Promise<DreamOutcome<readonly DreamNoteView[]>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      return readOutcome((link) => link.readNotes(), dreamNotesViewOf, "queue", transport);
    },

    writeSettings: async (patch): Promise<DreamOutcome<DreamSettingsView>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      let reply: DreamTransportReply;

      try {
        reply = await transport.writeSettings(patch);
      } catch {
        return { ok: false, failure: dreamThrewFailure() };
      }

      if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

      /*
       * The page discards a write's value: the read it schedules next is the
       * proof a save landed. So an unreadable receipt is not a failed save --
       * answering failure would make the page claim a write was refused when it
       * was not. The request is echoed instead, and the following read replaces
       * everything the reader sees.
       */
      return {
        ok: true,
        value: dreamSettingsViewOf(reply.reading) ?? dreamSettingsEchoOfPatch(patch),
      };
    },

    addNote: async (text, queuedNotes): Promise<DreamOutcome<DreamNoteView>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      let reply: DreamTransportReply;

      try {
        reply = await transport.addNote(text, queuedNotes);
      } catch {
        return { ok: false, failure: dreamThrewFailure() };
      }

      if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

      const note = dreamNoteViewOf(reply.reading);

      /*
       * The page re-reads the queue after a successful append, so the note's
       * identity is not drawn from this answer. An unreadable answer is still
       * reported as one: the note may have been queued, and the message tells
       * the reader to refresh before adding it again rather than inviting a
       * duplicate.
       */
      return note === null
        ? { ok: false, failure: dreamUnreadableFailure(DREAM_PAGE_UNREADABLE_NOTE_SENTENCE) }
        : { ok: true, value: note };
    },

    removeNote: async (noteId): Promise<DreamOutcome<{ readonly deleted: boolean }>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      let reply: DreamTransportReply;

      try {
        reply = await transport.removeNote(noteId);
      } catch {
        return { ok: false, failure: dreamThrewFailure() };
      }

      if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

      const receipt = dreamRemoveReceiptOf(reply.reading);

      /*
       * `deleted: false` is a successful answer -- the queue no longer held that
       * id -- so the boolean crosses untouched and the page draws its
       * "already gone" sentence. Only an answer that is not a receipt at all is
       * reported as unreadable.
       */
      return receipt === null
        ? { ok: false, failure: dreamUnreadableFailure(DREAM_PAGE_UNREADABLE_REMOVAL_SENTENCE) }
        : { ok: true, value: receipt };
    },

    runNow: async (budgetTokens): Promise<DreamOutcome<DreamRunReceipt>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      let reply: DreamTransportReply;

      try {
        reply = await transport.runNow(budgetTokens);
      } catch {
        return { ok: false, failure: dreamThrewFailure() };
      }

      if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

      const receipt = dreamRunReceiptOf(reply.reading);

      /*
       * The budget crosses untouched: this verb is where a run's request is made,
       * and rounding a refused number into one the engine might accept would be
       * the page reporting a run the reader did not ask for. An unreadable answer
       * is reported as one -- the run may have started, and the reader is told to
       * refresh rather than left to press again blindly.
       */
      return receipt === null
        ? { ok: false, failure: dreamUnreadableFailure(DREAM_PAGE_UNREADABLE_RUN_SENTENCE) }
        : { ok: true, value: receipt };
    },

    clearNotes: async (): Promise<DreamOutcome<{ readonly cleared: number }>> => {
      const refused = localRefusal();

      if (refused !== null) return { ok: false, failure: refused };

      let reply: DreamTransportReply;

      try {
        reply = await transport.clearNotes();
      } catch {
        return { ok: false, failure: dreamThrewFailure() };
      }

      if (!reply.ok) return { ok: false, failure: dreamFailureViewOf(reply) };

      const receipt = dreamClearReceiptOf(reply.reading);

      /*
       * A clear's count is a receipt, not the list the page draws: the page asks
       * for a fresh queue read after this answer either way, so `0` is the
       * "already empty" value and only a count that is not one is unreadable.
       */
      return receipt === null
        ? { ok: false, failure: dreamUnreadableFailure(DREAM_PAGE_UNREADABLE_CLEAR_SENTENCE) }
        : { ok: true, value: receipt };
    },
  };
}

/**
 * Build the props one desktop pane hands to the shared dream page.
 *
 * The verbs are rebuilt only when the transport or the pane's readability
 * changes: the page reads them from the render that scheduled its load, and an
 * inline object would still be correct but would make every render look like a
 * new injection to a host that memoises on it.
 *
 * @param options the transport, the pane facts and the presentation
 * @returns the page's props
 */
export function useDreamPageContainer(options: DreamPageContainerOptions): DreamPageProps {
  const { transport, pane, t, formatInstant } = options;

  const readable = dreamPaneIsReadable(pane);
  const scopeKey = dreamScopeKeyOf(pane);

  const actions = useMemo<DreamPageActions>(
    () => buildActions(transport, readable),
    [transport, readable],
  );

  return {
    actions,
    scopeKey,
    ...(t === undefined ? {} : { t }),
    ...(formatInstant === undefined ? {} : { formatInstant }),
  };
}

/** Props of {@link DreamPageContainer}. */
export type DreamPageContainerProps = DreamPageContainerOptions;

/**
 * Draw the shared dream page for one desktop pane.
 *
 * @param props the transport, the pane facts and the presentation
 * @returns the page body
 */
export function DreamPageContainer(props: DreamPageContainerProps): ReactElement {
  return <DreamPage {...useDreamPageContainer(props)} />;
}
