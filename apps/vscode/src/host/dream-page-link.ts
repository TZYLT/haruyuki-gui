/**
 * The dream page's host half, as this shell builds it.
 *
 * The shared dream page owns no transport; it asks its host through the verbs
 * it is mounted with. This module is that host: it reads one `dream.page.*`
 * message from the document, runs one dream capability over the command route,
 * and posts exactly one answer under the request's own id.
 *
 * The binding is read here, never from the frame: an agent and a conversation
 * come from the pair the host confirmed for this panel -- the same pair the
 * command path trusts -- because a page that could name its own scope would be
 * a second place that decides whose dream state is on screen. A panel with no
 * confirmed pair answers a failure without sending anything.
 *
 * The eight capability names come from core's frozen table, which is also where
 * the note text validator, the settings patch validator, the run budget validator
 * and the queue bound live: the capability gate refuses a shell tree that spells
 * a wire name.
 *
 * A write is answered by a read of the same source. A settings write's own
 * answer is a receipt; only the read that follows it says whether the written
 * values are what the engine now reports, so a readback that disagrees is a
 * failed save rather than an applied one. The two queue writes are confirmed
 * the same way against the queue read that follows them, and the whole-queue
 * clear is confirmed by a read that must report an empty queue.
 *
 * The manual run is the one dream request whose receipt is not its state. A
 * `started: false` answer is a refusal -- a successful reply that launched
 * nothing -- and it never becomes a success here. A started run is followed by a
 * status read and a queue read; those readings travel with the receipt, and a
 * read that did not land is named beside a run that really did start rather than
 * being guessed at or turning the launch into a failure. The request's budget is
 * validated before anything is sent, and an out-of-bounds number is refused
 * instead of clamped.
 *
 * An answer is posted even when the request failed, because a page that asked
 * and heard nothing cannot tell "still working" from "there is no engine"; the
 * failure arm carries the host's sentence. A frame with no readable request id
 * has nobody to answer, so it is logged only. A released page hears nothing:
 * the panel's own lifetime owns the inbound subscription, and the same disposal
 * releases this link.
 *
 * Every answer carries the pair it was read for. A panel whose binding moved
 * while a request was in flight still receives that answer stamped with the old
 * pair, and the document drops it; this module never re-reads the binding to
 * restamp an answer, because that would hand one Agent's queue to another's
 * heading.
 */

import {
  DREAM_CAPABILITIES,
  DREAM_NOTE_MAX_QUEUE,
  DREAM_QUEUE_FULL_SENTENCE,
  isUsableDreamId,
  validateDreamNoteText,
  validateDreamSettingsPatch,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type {
  DreamFailureView,
  DreamNoteView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";
import type { DreamRunStartedView } from "./dream-page-command.js";
import { clearDreamNotes, sendDreamCommand, startDreamRun } from "./dream-page-command.js";
import {
  UNREADABLE_ANSWER_SENTENCE,
  failureViewOf,
  noteViewOf,
  notesViewOf,
  readPatch,
  readText,
  refusalOf,
  settingsAgree,
  settingsViewOf,
  statusViewOf,
  type DreamPageScope,
} from "./dream-page-codec.js";

export type { DreamPageScope } from "./dream-page-codec.js";

/** The three readings this page may ask for. */
export type DreamPageReading = "status" | "settings" | "notes";

/** Webview to host: read one reading, or one of the four writes. */
export type DreamPageRequestMessage =
  | {
      readonly kind: "dream.page.read";
      readonly requestId: string;
      readonly reading: DreamPageReading;
    }
  | {
      readonly kind: "dream.page.write-settings";
      readonly requestId: string;
      readonly patch: DreamSettingsPatch;
    }
  | {
      readonly kind: "dream.page.add-note";
      readonly requestId: string;
      readonly text: string;
      /** How many notes the page last read, or `null` when it has no count. */
      readonly queuedNotes: number | null;
    }
  | {
      readonly kind: "dream.page.remove-note";
      readonly requestId: string;
      readonly noteId: string;
    }
  | {
      readonly kind: "dream.page.clear-notes";
      readonly requestId: string;
    }
  | {
      readonly kind: "dream.page.run";
      readonly requestId: string;
      /** A one-run override, or `null` for the engine's own budget. */
      readonly budgetTokens: number | null;
    };

/** One finished read, in the shape the body draws. */
export type DreamPageReadingValue =
  | { readonly reading: "status"; readonly value: DreamStatusView }
  | { readonly reading: "settings"; readonly value: DreamSettingsView }
  | { readonly reading: "notes"; readonly notes: readonly DreamNoteView[] };

/** One confirmed write, answered from the read that followed it. */
export type DreamPageWriteValue =
  | { readonly write: "settings"; readonly value: DreamSettingsView }
  | { readonly write: "note-added"; readonly note: DreamNoteView }
  | { readonly write: "note-removed"; readonly deleted: boolean }
  | { readonly write: "notes-cleared"; readonly cleared: number }
  | { readonly write: "run"; readonly value: DreamRunStartedView };

/** Every answer this host posts, as one closed union. */
export type DreamPageAnswerMessage =
  | {
      readonly kind: "dream.page.binding";
      /** The confirmed pair, or `null` when this panel has none. */
      readonly scope: DreamPageScope | null;
      /** Why no pair is confirmed; present only when the scope is `null`. */
      readonly reason?: string;
    }
  | {
      readonly kind: "dream.page.reading";
      readonly requestId: string;
      readonly scope: DreamPageScope;
      readonly result: DreamPageReadingValue;
    }
  | {
      readonly kind: "dream.page.written";
      readonly requestId: string;
      readonly scope: DreamPageScope;
      readonly result: DreamPageWriteValue;
    }
  | {
      readonly kind: "dream.page.failed";
      readonly requestId: string;
      /** The pair the attempt belonged to, or `null` when there was none. */
      readonly scope: DreamPageScope | null;
      readonly failure: DreamFailureView;
    };

/** What one dream page link is built from. */
export interface DreamPageLinkDeps {
  readonly post: (message: unknown) => void;
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The conversation the host confirmed for this panel, or `null` before one. */
  readonly binding: () => TrustedBinding | null;
  /**
   * Observe the conversation feed's settlements, when this page has one. The
   * page reads as soon as its document appears, which can be before the engine
   * has named a conversation; the settlement is when the pair becomes readable.
   */
  readonly onBindingChange?: (listener: () => void) => () => void;
  /**
   * Feed one status reading to the notification half, when this build has one.
   *
   * The dream page reads its status when its direction is asked for, and that
   * read is the only place a finished run is proved: nothing polls the engine.
   * The observation is handed over as the page decodes it, and the notification
   * half decides whether a completion is news -- a page the reader is looking at
   * still records the run, it just does not raise a message for it.
   *
   * Absent means this build raises no notices for dream runs.
   */
  readonly observeStatus?: (status: DreamStatusView, scope: DreamPageScope) => void;
  /** Diagnostic sink: codes and ids, never a note's text or a patch. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** The directions one dream page needs, with the panel's lifetime. */
export interface DreamPageLink {
  /** Take one raw message from the document. */
  receive(raw: unknown): void;
  /** State the pair the host currently has, or that it has none. */
  publishBinding(): void;
  /** Stop listening and stop answering. Idempotent. */
  dispose(): void;
}

/** A request that arrived before the panel had a confirmed conversation. */
const NO_BINDING_READ = "This dream page has no confirmed conversation, so nothing was read.";
const NO_BINDING_WRITE = "This dream page has no confirmed conversation, so nothing was written.";

/** A frame whose request id is readable but whose rest is not. */
const UNREADABLE_REQUEST = "The dream request could not be read.";

/** A successful reply whose payload is `null`: this scope has no dream port. */
const NO_PORT: Readonly<Record<DreamPageReading, string>> = {
  status: "This agent has no dream status to read.",
  settings: "This agent has no dream settings to read.",
  notes: "This agent has no dream note queue to read.",
};

/** A settings write whose confirming read did not land, or did not agree. */
const SETTINGS_READ_BACK_FAILED =
  "The settings write was answered, but the settings could not be read back.";
const SETTINGS_NOT_KEPT =
  "The engine answered the settings write, but the settings it now reports do not carry the values that were written.";

/** Queue writes whose confirming read did not land, or did not agree. */
const NOTE_READ_BACK_FAILED =
  "The note may have been queued, but the queue could not be read back.";
const NOTE_NOT_LISTED = "The queue answered the append, but its own read does not list the note.";
const REMOVAL_READ_BACK_FAILED = "The removal was answered, but the queue could not be read back.";
const NOTE_STILL_LISTED = "The queue answered the removal, but its own read still lists the note.";

/** @param value any value @returns whether it is one of the three readings */
function readRequestedReading(value: unknown): DreamPageReading | null {
  return value === "status" || value === "settings" || value === "notes" ? value : null;
}

/**
 * Read one payload as the reading the page draws.
 *
 * @param reading which reading was asked for @param payload the payload
 * @returns the value, or `null` when the payload is not that reading
 */
function readingValueOf(reading: DreamPageReading, payload: unknown): DreamPageReadingValue | null {
  if (reading === "status") {
    const value = statusViewOf(payload);

    return value === null ? null : { reading: "status", value };
  }

  if (reading === "settings") {
    const value = settingsViewOf(payload);

    return value === null ? null : { reading: "settings", value };
  }

  const notes = notesViewOf(payload);

  return notes === null ? null : { reading: "notes", notes };
}

/**
 * Build the host half of one dream page.
 *
 * @param deps the panel channel, the trusted binding, the command route and the
 *   diagnostic sink
 * @returns the directions the page link drives and releases
 */
export function createDreamPageLink(deps: DreamPageLinkDeps): DreamPageLink {
  /** `true` after disposal, so a late answer posts nowhere. */
  let closed = false;

  /** The command port both single-round-trip requests and the two writes use. */
  const port = { invoke: deps.invoke, log: deps.log };

  /** The pair this link answers for, or `null` before the host has one. */
  function scopeOf(): DreamPageScope | null {
    const binding = deps.binding();

    return binding === null
      ? null
      : { agentId: binding.agentId, conversationId: binding.conversationId };
  }

  /** Post one answer, without letting a released panel throw into the flow. */
  function post(message: DreamPageAnswerMessage): void {
    if (closed) return;

    try {
      deps.post(message);
    } catch {
      // A disposed panel is a panel with no document: the answer has nowhere to
      // go, and the failure is not one a request flow can act on.
    }
  }

  /** Answer one request with a classified failure. */
  function answerFailure(
    requestId: string,
    scope: DreamPageScope | null,
    failure: DreamFailureView,
  ): void {
    post({ kind: "dream.page.failed", requestId, scope, failure });
  }

  /** Read one of the page's three readings and answer the document. */
  async function readReading(requestId: string, reading: DreamPageReading): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_READ));
    }

    const sent = await sendDreamCommand(port, DREAM_CAPABILITIES[reading], {}, scope);

    if (!sent.ok) {
      deps.log("DREAM_PAGE_READ_FAILED", { reading, code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    const payload = sent.envelope.record[reading];

    // A capability states "this scope has no dream port" by answering `null` on
    // success. That is not an empty reading: drawing it as one would claim the
    // engine said there is nothing to show. A member the answer does not carry at
    // all is not that statement either - it is an answer with no reading in it,
    // which this side can only report as unreadable.
    if (payload === null) {
      return answerFailure(requestId, scope, failureViewOf("engine", NO_PORT[reading]));
    }

    if (payload === undefined) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE),
      );
    }

    const result = readingValueOf(reading, payload);

    if (result === null) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE),
      );
    }

    // The status the page just read is the one place a finished run is proved,
    // so it is offered to the notification half before the page is answered. A
    // completion the reader already sees on screen is still recorded there; the
    // half decides that, not this module.
    if (result.reading === "status") deps.observeStatus?.(result.value, scope);

    post({ kind: "dream.page.reading", requestId, scope, result });
  }

  /**
   * Read the settings again, after a write, and answer that fresh reading. The
   * write's own snapshot is never the answer: only the read that follows it
   * proves the values the engine now reports are the ones that were written.
   */
  async function confirmSettings(
    requestId: string,
    scope: DreamPageScope,
    patch: DreamSettingsPatch,
  ): Promise<void> {
    const read = await sendDreamCommand(port, DREAM_CAPABILITIES.settings, {}, scope);

    if (!read.ok) {
      return answerFailure(requestId, scope, {
        kind: read.failure.kind,
        message: SETTINGS_READ_BACK_FAILED,
        engineText: read.failure.engineText,
      });
    }

    if (!read.envelope.success) {
      return answerFailure(requestId, scope, {
        kind: "refused",
        message: SETTINGS_READ_BACK_FAILED,
        engineText: read.envelope.error,
      });
    }

    const payload = read.envelope.record["settings"];
    const value = payload === null || payload === undefined ? null : settingsViewOf(payload);

    if (value === null) {
      return answerFailure(requestId, scope, failureViewOf("malformed", SETTINGS_READ_BACK_FAILED));
    }

    if (!settingsAgree(patch, value)) {
      deps.log("DREAM_PAGE_SETTINGS_NOT_KEPT", {});

      return answerFailure(requestId, scope, failureViewOf("engine", SETTINGS_NOT_KEPT));
    }

    post({
      kind: "dream.page.written",
      requestId,
      scope,
      result: { write: "settings", value },
    });
  }

  /** Write the three settings knobs and answer the read that confirms them. */
  async function writeSettings(requestId: string, patch: DreamSettingsPatch): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_WRITE));
    }

    const validated = validateDreamSettingsPatch(patch);

    if (!validated.ok) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("invalid", validated.error.message, validated.error.engineText),
      );
    }

    // The page speaks about one agent, so a write that omitted its layer would
    // silently change the defaults every agent inherits.
    const sent = await sendDreamCommand(
      port,
      DREAM_CAPABILITIES.setSettings,
      { settings: validated.value, scope: "agent" },
      scope,
    );

    if (!sent.ok) {
      deps.log("DREAM_PAGE_WRITE_SETTINGS_FAILED", { code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    if (sent.envelope.record["settings"] === null) {
      return answerFailure(requestId, scope, failureViewOf("engine", NO_PORT["settings"]));
    }

    await confirmSettings(requestId, scope, patch);
  }

  /** Read the queue again, after a write, and answer the rows it reports. */
  async function readQueueBack(
    scope: DreamPageScope,
    sentence: string,
  ): Promise<
    | { readonly ok: true; readonly notes: readonly DreamNoteView[] }
    | { readonly ok: false; readonly failure: DreamFailureView }
  > {
    const read = await sendDreamCommand(port, DREAM_CAPABILITIES.notes, {}, scope);

    if (!read.ok) {
      return {
        ok: false,
        failure: {
          kind: read.failure.kind,
          message: sentence,
          engineText: read.failure.engineText,
        },
      };
    }

    if (!read.envelope.success) {
      return {
        ok: false,
        failure: { kind: "refused", message: sentence, engineText: read.envelope.error },
      };
    }

    const payload = read.envelope.record["notes"];
    const notes = payload === null || payload === undefined ? null : notesViewOf(payload);

    return notes === null
      ? { ok: false, failure: failureViewOf("malformed", sentence) }
      : { ok: true, notes };
  }

  /** Queue one note and answer the queue row the follow-up read lists. */
  async function addNote(
    requestId: string,
    text: string,
    queuedNotes: number | null,
  ): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_WRITE));
    }

    const validated = validateDreamNoteText(text);

    if (!validated.ok) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("invalid", validated.error.message, validated.error.engineText),
      );
    }

    if (queuedNotes !== null && (!Number.isInteger(queuedNotes) || queuedNotes < 0)) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("invalid", "The known queue size must be a whole number."),
      );
    }

    if (queuedNotes !== null && queuedNotes >= DREAM_NOTE_MAX_QUEUE) {
      return answerFailure(requestId, scope, failureViewOf("invalid", DREAM_QUEUE_FULL_SENTENCE));
    }

    const sent = await sendDreamCommand(
      port,
      DREAM_CAPABILITIES.appendNote,
      { text: validated.value },
      scope,
    );

    if (!sent.ok) {
      deps.log("DREAM_PAGE_ADD_NOTE_FAILED", { code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    const appended = noteViewOf(sent.envelope.record["note"]);

    if (appended === null) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE),
      );
    }

    const confirmed = await readQueueBack(scope, NOTE_READ_BACK_FAILED);

    if (!confirmed.ok) {
      return answerFailure(requestId, scope, confirmed.failure);
    }

    const listed = confirmed.notes.find((note) => note.id === appended.id);

    if (listed === undefined) {
      deps.log("DREAM_PAGE_ADD_NOTE_NOT_LISTED", {});

      return answerFailure(requestId, scope, failureViewOf("engine", NOTE_NOT_LISTED));
    }

    post({
      kind: "dream.page.written",
      requestId,
      scope,
      result: { write: "note-added", note: listed },
    });
  }

  /**
   * Remove one note and answer once the follow-up read no longer lists it.
   * `deleted: false` is a successful answer: the queue held no note with that id.
   */
  async function removeNote(requestId: string, noteId: string): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_WRITE));
    }

    if (!isUsableDreamId(noteId)) {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("invalid", "A dream note id is needed to remove a note."),
      );
    }

    const sent = await sendDreamCommand(
      port,
      DREAM_CAPABILITIES.removeNote,
      { note_id: noteId },
      scope,
    );

    if (!sent.ok) {
      deps.log("DREAM_PAGE_REMOVE_NOTE_FAILED", { code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    const deleted = sent.envelope.record["deleted"];

    if (typeof deleted !== "boolean") {
      return answerFailure(
        requestId,
        scope,
        failureViewOf("malformed", UNREADABLE_ANSWER_SENTENCE),
      );
    }

    const confirmed = await readQueueBack(scope, REMOVAL_READ_BACK_FAILED);

    if (!confirmed.ok) {
      return answerFailure(requestId, scope, confirmed.failure);
    }

    if (confirmed.notes.some((note) => note.id === noteId)) {
      deps.log("DREAM_PAGE_REMOVE_NOTE_STILL_LISTED", {});

      return answerFailure(requestId, scope, failureViewOf("engine", NOTE_STILL_LISTED));
    }

    post({
      kind: "dream.page.written",
      requestId,
      scope,
      result: { write: "note-removed", deleted },
    });
  }

  /**
   * Start one manual run and answer the started receipt with its readings.
   *
   * The refusal sentence is the engine's own; this module does not paraphrase a
   * decline into success, and it does not read the state a declined run never
   * changed.
   */
  async function runNow(requestId: string, budgetTokens: number | null): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_WRITE));
    }

    const outcome = await startDreamRun(port, scope, budgetTokens);

    if (outcome.kind === "failed") {
      return answerFailure(requestId, scope, outcome.failure);
    }

    post({
      kind: "dream.page.written",
      requestId,
      scope,
      result: { write: "run", value: outcome.receipt },
    });
  }

  /**
   * Clear the whole queue and answer only after the follow-up read is empty.
   *
   * A refused or failed clear answers the failure and leaves the queue where it
   * was; the page re-reads it, so what is drawn is the engine's queue rather than
   * this module's assumption.
   */
  async function clearNotes(requestId: string): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_WRITE));
    }

    const outcome = await clearDreamNotes(port, scope);

    if (outcome.kind === "failed") {
      return answerFailure(requestId, scope, outcome.failure);
    }

    post({
      kind: "dream.page.written",
      requestId,
      scope,
      result: { write: "notes-cleared", cleared: outcome.cleared },
    });
  }

  /** State the pair the host has, or that it has none; a repeat is not news. */
  function publishBinding(): void {
    if (closed) return;

    const scope = scopeOf();

    if (scope === null) {
      post({ kind: "dream.page.binding", scope: null, reason: NO_BINDING_READ });

      return;
    }

    post({ kind: "dream.page.binding", scope });
  }

  // The page reads as soon as its document appears, and that can be before the
  // engine has named a conversation. Every settlement is announced, so a page
  // whose first read was answered "no confirmed conversation" reads again once
  // there is one instead of waiting for the reader to press the retry button.
  const unsubscribe =
    deps.onBindingChange === undefined
      ? null
      : deps.onBindingChange((): void => {
          publishBinding();
        });

  /** @param frame the message @returns the readable request id, or `null` */
  function requestIdOf(frame: Record<string, unknown>): string | null {
    return readText(frame["requestId"]);
  }

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const frame = readRecord(raw);

      if (frame === null) return;

      const kind = frame["kind"];
      const requestId = requestIdOf(frame);

      if (requestId === null) {
        // Nobody to answer: inventing an id would answer an ask no document made.
        deps.log("DREAM_PAGE_UNANSWERABLE", { kind: typeof kind === "string" ? kind : null });

        return;
      }

      if (kind === "dream.page.read") {
        const reading = readRequestedReading(frame["reading"]);

        if (reading === null) {
          return answerFailure(requestId, scopeOf(), failureViewOf("invalid", UNREADABLE_REQUEST));
        }

        void readReading(requestId, reading);

        return;
      }

      if (kind === "dream.page.write-settings") {
        const patch = readPatch(frame["patch"]);

        if (patch === null) {
          return answerFailure(requestId, scopeOf(), failureViewOf("invalid", UNREADABLE_REQUEST));
        }

        void writeSettings(requestId, patch);

        return;
      }

      if (kind === "dream.page.add-note") {
        const text = frame["text"];
        const queuedNotes = frame["queuedNotes"];

        if (typeof text !== "string" || (queuedNotes !== null && typeof queuedNotes !== "number")) {
          return answerFailure(requestId, scopeOf(), failureViewOf("invalid", UNREADABLE_REQUEST));
        }

        void addNote(requestId, text, queuedNotes === null ? null : queuedNotes);

        return;
      }

      if (kind === "dream.page.remove-note") {
        const noteId = readText(frame["noteId"]);

        if (noteId === null) {
          return answerFailure(requestId, scopeOf(), failureViewOf("invalid", UNREADABLE_REQUEST));
        }

        void removeNote(requestId, noteId);

        return;
      }

      if (kind === "dream.page.clear-notes") {
        void clearNotes(requestId);

        return;
      }

      if (kind === "dream.page.run") {
        const budgetTokens = frame["budgetTokens"];

        if (budgetTokens !== null && typeof budgetTokens !== "number") {
          return answerFailure(requestId, scopeOf(), failureViewOf("invalid", UNREADABLE_REQUEST));
        }

        void runNow(requestId, budgetTokens);
      }
    },
    publishBinding,
    dispose(): void {
      closed = true;
      unsubscribe?.();
    },
  };
}

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
