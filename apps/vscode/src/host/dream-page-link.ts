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
 * The six capability names come from core's frozen table, which is also where
 * the note text validator, the settings patch validator and the queue bound
 * live: the capability gate refuses a shell tree that spells a wire name.
 *
 * A write is answered by a read of the same source. A settings write's own
 * answer is a receipt; only the read that follows it says whether the written
 * values are what the engine now reports, so a readback that disagrees is a
 * failed save rather than an applied one. The two queue writes are confirmed
 * the same way against the queue read that follows them.
 *
 * The manual run is deliberately absent: its request is the one dream command
 * this build's contract does not register as a capability yet, and a verb that
 * named a channel nobody has would be a button that fails on press. The page's
 * own contract turns an absent verb into "This host does not provide a manual
 * dream run", which is the true state; when the request is registered, the verb
 * and its readback are added here together.
 *
 * An answer is posted even when the request failed, because a page that asked
 * and heard nothing cannot tell "still working" from "there is no engine"; the
 * failure arm carries the host's sentence. A frame with no readable request id
 * has nobody to answer, so it is logged only. A released page hears nothing:
 * the panel's own lifetime owns the inbound subscription, and the same disposal
 * releases this link.
 */

import {
  DREAM_CAPABILITIES,
  DREAM_NOTE_MAX_QUEUE,
  DREAM_QUEUE_FULL_SENTENCE,
  isUsableDreamId,
  validateDreamNoteText,
  validateDreamSettingsPatch,
  type CommandCall,
  type CommandErrorCode,
  type CommandReply,
} from "@haruyuki/core";
import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

import type { TrustedBinding } from "./command-path.js";

/** The two ids a dream request is scoped by; carried on answers, never requests. */
export interface DreamPageScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The three readings this page may ask for. */
export type DreamPageReading = "status" | "settings" | "notes";

/** Webview to host: read one reading, or write one of the three writes. */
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
  | { readonly write: "note-removed"; readonly deleted: boolean };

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

/** An answer where the command layer reported acceptance but owed a reply. */
const NO_ANSWER = "The dream command reported acceptance where an answer was owed.";

/** A reply that is not the envelope every dream capability answers with. */
const UNREADABLE_ANSWER = "The dream answer could not be read.";

/** The engine declined a request it understood. */
const REFUSED_ANSWER = "The engine declined the dream request.";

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

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns the non-blank string, or `null` */
function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the finite number, or `null` */
function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns whether it is one of the three readings */
function readRequestedReading(value: unknown): DreamPageReading | null {
  return value === "status" || value === "settings" || value === "notes" ? value : null;
}

/** @param value any value @returns a record whose values are all booleans, or `null` */
function readSwitches(value: unknown): Record<string, boolean> | null {
  const record = readRecord(value);

  if (record === null) return null;

  const switches: Record<string, boolean> = {};

  for (const [key, on] of Object.entries(record)) {
    if (typeof on !== "boolean") return null;

    switches[key] = on;
  }

  return switches;
}

/** Read one value as the settings patch the page drew; the bounds are the validator's. */
function readPatch(value: unknown): DreamSettingsPatch | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const maxPerRun = readFiniteNumber(record["maxPerRun"]);
  const tiers = readSwitches(record["tiers"]);

  return typeof enabled === "boolean" && maxPerRun !== null && tiers !== null
    ? { enabled, maxPerRun, tiers }
    : null;
}

/** @param value the decoded block @returns the row, or `null` when unreadable */
function runningViewOf(value: unknown): DreamStatusView["running"] {
  const record = readRecord(value);

  if (record === null) return null;

  const runId = readText(record["runId"]);
  const startedAt = readFiniteNumber(record["startedAt"]);
  const spentTokens = readFiniteNumber(record["spentTokens"]);
  const budgetTokens = readFiniteNumber(record["budgetTokens"]);
  const tier = record["tier"];

  if (runId === null || startedAt === null || spentTokens === null || budgetTokens === null) {
    return null;
  }
  if (tier !== null && typeof tier !== "string") return null;

  return { runId, startedAt, spentTokens, budgetTokens, tier: tier === null ? null : tier };
}

/** @param value the decoded block @returns the row, or `null` when unreadable */
function lastRunViewOf(value: unknown): DreamStatusView["lastRun"] {
  const record = readRecord(value);

  if (record === null) return null;

  const runId = readText(record["runId"]);
  const status = readText(record["status"]);
  const triggerSource = readText(record["triggerSource"]);
  const startedAt = readFiniteNumber(record["startedAt"]);
  const endedAt = record["endedAt"];

  if (runId === null || status === null || triggerSource === null || startedAt === null)
    return null;
  if (endedAt !== null && readFiniteNumber(endedAt) === null) return null;

  return {
    runId,
    status,
    triggerSource,
    startedAt,
    endedAt: endedAt === null ? null : readFiniteNumber(endedAt),
  };
}

/** @param value the `status` payload @returns the reading, or `null` when unreadable */
function statusViewOf(value: unknown): DreamStatusView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const nextEligibleAt = record["nextEligibleAt"];
  const runningRaw = record["running"];
  const lastRunRaw = record["lastRun"];

  if (typeof enabled !== "boolean" || nextEligibleAt === undefined) return null;
  if (runningRaw === undefined || lastRunRaw === undefined) return null;
  if (nextEligibleAt !== null && typeof nextEligibleAt !== "string") return null;

  let running: DreamStatusView["running"] = null;

  if (runningRaw !== null) {
    running = runningViewOf(runningRaw);

    if (running === null) return null;
  }

  let lastRun: DreamStatusView["lastRun"] = null;

  if (lastRunRaw !== null) {
    lastRun = lastRunViewOf(lastRunRaw);

    if (lastRun === null) return null;
  }

  return { enabled, running, nextEligibleAt, lastRun };
}

/** @param value the `settings` payload @returns the reading, or `null` when unreadable */
function settingsViewOf(value: unknown): DreamSettingsView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const maxPerRun = readFiniteNumber(record["maxPerRun"]);
  const tiers = readSwitches(record["tiers"]);

  return typeof enabled === "boolean" && maxPerRun !== null && tiers !== null
    ? { enabled, maxPerRun, tiers }
    : null;
}

/** @param value the decoded note @returns the row, or `null` when unreadable */
function noteViewOf(value: unknown): DreamNoteView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const id = readText(record["id"]);
  const text = record["text"];
  const author = readText(record["author"]);
  const createdAt = readFiniteNumber(record["createdAt"]);
  const lastOutcome = record["lastOutcome"];

  if (id === null || typeof text !== "string" || author === null || createdAt === null) return null;
  if (lastOutcome !== undefined && lastOutcome !== null && typeof lastOutcome !== "string") {
    return null;
  }

  return {
    id,
    text,
    author,
    createdAt,
    lastOutcome: lastOutcome === undefined || lastOutcome === null ? null : lastOutcome,
  };
}

/**
 * Read the queue payload as the page's rows. An empty list is a measured "no
 * notes queued", not a missing reading; only an unreadable list is `null`.
 */
function notesViewOf(value: unknown): readonly DreamNoteView[] | null {
  if (!Array.isArray(value)) return null;

  const rows: DreamNoteView[] = [];

  for (const entry of value) {
    const row = noteViewOf(entry);

    if (row === null) return null;

    rows.push(row);
  }

  return rows;
}

/**
 * Classify one command-layer code as the page's failure class. A capability
 * this build does not offer is a build problem, not a lost link.
 */
function kindOfCommandCode(code: CommandErrorCode): DreamFailureKind {
  switch (code) {
    case "REJECTED":
      return "refused";
    case "AUTH_FAILED":
      return "permission";
    case "MALFORMED_RESPONSE":
      return "malformed";
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return "invalid";
    case "COMMAND_UNKNOWN_CAPABILITY":
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "UNKNOWN_COMMAND":
      return "engine";
    case "COMMAND_CHANNEL_UNAVAILABLE":
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "TIMEOUT":
      return "transport";
  }
}

/** @param kind the page's class @param message a sentence @returns the failure */
function failureViewOf(
  kind: DreamFailureKind,
  message: string,
  engineText: string | null = null,
): DreamFailureView {
  return { kind, message, engineText };
}

/** @param reply the failed reply @returns the failure the page draws */
function replyFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): DreamFailureView {
  return failureViewOf(
    kindOfCommandCode(reply.code),
    reply.detail ?? "The dream command was refused.",
    reply.engineText ?? null,
  );
}

/** One capability answer, read: its record, success flag and engine sentence. */
interface DreamEnvelope {
  readonly record: Record<string, unknown>;
  readonly success: boolean;
  /** The engine's own sentence when it wrote one. */
  readonly error: string | null;
}

/** @param data the command's decoded answer @returns the envelope, or `null` */
function envelopeOf(data: unknown): DreamEnvelope | null {
  const record = readRecord(data);

  if (record === null) return null;

  const success = record["success"];
  const error = record["error"];

  if (typeof success !== "boolean") return null;
  if (error !== undefined && error !== null && typeof error !== "string") return null;

  return { record, success, error: error === null || error === undefined ? null : error };
}

/** @param envelope the answer @returns the failure the page draws */
function refusalOf(envelope: DreamEnvelope): DreamFailureView {
  return failureViewOf("refused", REFUSED_ANSWER, envelope.error);
}

/** One command's envelope, or the failure the page draws. */
type Sent =
  | { readonly ok: true; readonly envelope: DreamEnvelope }
  | { readonly ok: false; readonly failure: DreamFailureView };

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

  /**
   * Send one dream capability and read its envelope, or the failure. The
   * command layer forwards the capability and body verbatim and adds the runtime
   * scope here; acceptance where a reply was owed is malformed.
   */
  async function send(
    capability: string,
    body: Record<string, unknown>,
    scope: DreamPageScope,
  ): Promise<Sent> {
    let reply: CommandReply;

    try {
      reply = await deps.invoke({
        capability,
        body,
        runtime: { agent_id: scope.agentId, conversation_id: scope.conversationId },
      });
    } catch {
      return {
        ok: false,
        failure: failureViewOf(
          "transport",
          "The dream request could not be delivered to the engine.",
        ),
      };
    }

    if (!reply.ok) return { ok: false, failure: replyFailureOf(reply) };
    if (reply.completion !== "answered") {
      return { ok: false, failure: failureViewOf("malformed", NO_ANSWER) };
    }

    const envelope = envelopeOf(reply.data);

    return envelope === null
      ? { ok: false, failure: failureViewOf("malformed", UNREADABLE_ANSWER) }
      : { ok: true, envelope };
  }

  /** Read one of the page's three readings and answer the document. */
  async function readReading(requestId: string, reading: DreamPageReading): Promise<void> {
    const scope = scopeOf();

    if (scope === null) {
      return answerFailure(requestId, null, failureViewOf("transport", NO_BINDING_READ));
    }

    const sent = await send(DREAM_CAPABILITIES[reading], {}, scope);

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
    // engine said there is nothing to show.
    if (payload === null || payload === undefined) {
      return answerFailure(requestId, scope, failureViewOf("engine", NO_PORT[reading]));
    }

    const result = readingValueOf(reading, payload);

    if (result === null) {
      return answerFailure(requestId, scope, failureViewOf("malformed", UNREADABLE_ANSWER));
    }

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
    const read = await send(DREAM_CAPABILITIES.settings, {}, scope);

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
    const sent = await send(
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
    const read = await send(DREAM_CAPABILITIES.notes, {}, scope);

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

    const sent = await send(DREAM_CAPABILITIES.appendNote, { text: validated.value }, scope);

    if (!sent.ok) {
      deps.log("DREAM_PAGE_ADD_NOTE_FAILED", { code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    const appended = noteViewOf(sent.envelope.record["note"]);

    if (appended === null) {
      return answerFailure(requestId, scope, failureViewOf("malformed", UNREADABLE_ANSWER));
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

    const sent = await send(DREAM_CAPABILITIES.removeNote, { note_id: noteId }, scope);

    if (!sent.ok) {
      deps.log("DREAM_PAGE_REMOVE_NOTE_FAILED", { code: sent.failure.kind });

      return answerFailure(requestId, scope, sent.failure);
    }

    if (!sent.envelope.success) {
      return answerFailure(requestId, scope, refusalOf(sent.envelope));
    }

    const deleted = sent.envelope.record["deleted"];

    if (typeof deleted !== "boolean") {
      return answerFailure(requestId, scope, failureViewOf("malformed", UNREADABLE_ANSWER));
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

  return {
    receive(raw: unknown): void {
      if (closed) return;

      const frame = readRecord(raw);

      if (frame === null) return;

      const kind = frame["kind"];
      const requestId = readText(frame["requestId"]);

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
      }
    },
    publishBinding,
    dispose(): void {
      closed = true;
      unsubscribe?.();
    },
  };
}

/**
 * Whether a fresh settings read carries the values a write asked for. Only the
 * three knobs the page draws are compared: the resolved snapshot also carries
 * knobs this page never wrote, and comparing those would fail a correct save.
 */
function settingsAgree(patch: DreamSettingsPatch, reading: DreamSettingsView): boolean {
  if (reading.enabled !== patch.enabled) return false;
  if (reading.maxPerRun !== patch.maxPerRun) return false;

  for (const [tier, on] of Object.entries(patch.tiers)) {
    if (reading.tiers[tier] !== on) return false;
  }

  return true;
}
