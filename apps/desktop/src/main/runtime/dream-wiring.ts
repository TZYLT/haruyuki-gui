/**
 * The desktop's composition of the shared dream data plane.
 *
 * Why this module exists
 *   `registerDreamIpc` owns attribution: it re-resolves the pane claim, builds the
 *   action's scope from the verified pair, and classifies the answer. What it
 *   deliberately does not own is the command client, and a capability-shaped
 *   literal written in a shell file is the wiring smell the capability gate
 *   refuses. This module is the seam between the two: it composes the six dream
 *   actions over the lifecycle's command invoker and registers the route, so
 *   `main/services.ts` names one function and stays inside its size budget.
 *
 * Why the capability names come from core
 *   {@link DREAM_CAPABILITIES} is the one table that may spell them; the shared
 *   data plane also owns the body spellings and the validators, so this file
 *   composes requests rather than restating a wire vocabulary. No capability name
 *   appears below.
 *
 * What this module decodes
 *   Every dream capability answers one envelope: a `success` flag, the operation's
 *   payload when it succeeded, and the engine's sentence when it did not. The
 *   envelope is read here and the payload is forwarded untouched; the page layer
 *   decodes the fields it draws. A successful reply with no payload is
 *   `unreadable-answer`, and `success: false` is the engine declining, so its
 *   sentence travels beside a `refused` failure.
 *
 * Why the write lands in the agent layer
 *   The page speaks about one agent ("allow dream runs for this agent"), so a
 *   settings write sent without a layer would silently change every agent that
 *   inherits the global defaults. The body states `scope: "agent"` explicitly.
 *
 * What this module refuses before sending
 *   A note's text and the settings patch are validated with the shared data
 *   plane's own rules, so a blank, over-long or out-of-bounds value is refused
 *   with the sentence the data plane would have used and nothing is sent. The
 *   queue cap is the same courtesy: the caller's last queue count at or over the
 *   cap refuses locally, and the engine re-checks because two writers can
 *   overflow it by one note.
 *
 * What a failure keeps
 *   A command reply that failed carries the command layer's own code (a timeout,
 *   a lost link, a refusal) and its sentence; both travel to the route, which
 *   classifies them once. An action that throws is reported as `SEND_FAILED`
 *   rather than escaping, and the engine's own words are never parsed here.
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

import type { DreamRunSettingsPatch } from "../../shared/channels/dream.js";
import type {
  DreamActionFailure,
  DreamActionOutcome,
  DreamActionPorts,
  DreamActionScope,
  DreamClaimRegistry,
  DreamIpcMain,
  DreamSenderLedger,
} from "./dream-ipc.js";
import { registerDreamIpc } from "./dream-ipc.js";

/** The command invoker the composition root already hosts. */
export interface DreamCommandInvoker {
  invoke(call: CommandCall): Promise<CommandReply>;
}

/** The optional diagnostic sink; absent means silent. */
export interface DreamWiringOptions {
  /** Diagnostic sink; codes only, never a note's text, a patch or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One command's answer, before the operation's payload is decoded. */
type Sent =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly failure: DreamActionFailure };

/**
 * Build the runtime scope one call carries.
 *
 * The dream capabilities are agent-scoped, and the engine drops a scoped frame
 * without a conversation id, so both ids travel on every command. They are the
 * verified claim's pair, never the page's.
 *
 * @param scope the verified pair
 * @returns the wire's runtime scope
 */
function runtimeOf(scope: DreamActionScope): { agent_id: string; conversation_id: string } {
  return { agent_id: scope.agentId, conversation_id: scope.conversationId };
}

/**
 * Send one dream capability and contain a failure as a value.
 *
 * The command layer answers every foreseeable failure; a throw is the one path
 * it does not promise, so it is turned into `SEND_FAILED` here. The reply's
 * `detail` is this repository's sentence and `engineText` is the engine's, both
 * for display only.
 *
 * @param command the command invoker
 * @param capability the capability name, taken from core's table
 * @param body the capability's body
 * @param scope the verified pair
 * @returns the answer, or the classified failure
 */
async function sendCommand(
  command: DreamCommandInvoker,
  capability: string,
  body: Record<string, unknown>,
  scope: DreamActionScope,
): Promise<Sent> {
  let reply: CommandReply;

  try {
    reply = await command.invoke({ capability, body, runtime: runtimeOf(scope) });
  } catch {
    return {
      ok: false,
      failure: {
        code: "SEND_FAILED",
        message: "the command path threw instead of answering the dream request",
        engineText: null,
      },
    };
  }

  if (!reply.ok) {
    return {
      ok: false,
      failure: {
        code: reply.code,
        message: reply.detail ?? "the dream command was refused",
        engineText: reply.engineText ?? null,
      },
    };
  }

  if (reply.completion !== "answered") {
    // The dream capabilities are request/response; an accepted-only answer proves
    // the command left the process and nothing about what the engine believes.
    return {
      ok: false,
      failure: {
        code: "unavailable",
        message: "the engine did not answer the dream request",
        engineText: null,
      },
    };
  }

  return { ok: true, data: reply.data };
}

/** The envelope every dream capability answers with. */
interface DreamEnvelope {
  readonly record: Record<string, unknown>;
  readonly success: boolean;
  /** The engine's sentence when it wrote one. */
  readonly error: string | null;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Read one capability answer's envelope.
 *
 * @param data the command's decoded answer
 * @returns the envelope, or `null` when it is not one
 */
function envelopeOf(data: unknown): DreamEnvelope | null {
  if (!isRecord(data)) return null;

  const success = data["success"];

  if (typeof success !== "boolean") return null;

  const error = data["error"];

  if (error !== undefined && error !== null && typeof error !== "string") return null;

  return { record: data, success, error: error ?? null };
}

/** One refusal from this composition, addressed by the data plane's vocabulary. */
function failed(
  code: string,
  message: string,
  engineText: string | null = null,
): DreamActionOutcome {
  return { ok: false, failure: { code, message, engineText } };
}

/**
 * The refusal for an envelope the engine marked as unsuccessful.
 *
 * @param envelope the answer @returns the failure
 */
function refused(envelope: DreamEnvelope): DreamActionOutcome {
  return failed(
    "refused",
    "the engine declined the dream request",
    envelope.error ?? "the engine answered the dream request with a failure",
  );
}

/**
 * The refusal for an answer that cannot be the operation's payload.
 *
 * @param what the payload the answer should have carried
 * @returns the failure
 */
function unreadable(what: string): DreamActionOutcome {
  return failed("unreadable-answer", `the dream answer carried no ${what}`);
}

/**
 * The refusal for a scope with no dream port.
 *
 * The capability states this by answering a null payload on success; it is not
 * an empty reading, and drawing it as one would claim the engine said there is
 * nothing to show.
 *
 * @param what the payload that was null
 * @returns the failure
 */
function noPort(what: string): DreamActionOutcome {
  return failed("unavailable", `this agent has no dream ${what} to read`);
}

/**
 * Read one payload member out of a successful envelope.
 *
 * @param envelope the answer @param member the payload's spelling
 * @returns the member, or `null` when it is absent
 */
function payloadOf(envelope: DreamEnvelope, member: string): unknown {
  return envelope.record[member];
}

/**
 * Compose the six dream actions over one command invoker.
 *
 * The functions are pure composition: each validates what must be validated,
 * sends one capability, and decodes the envelope it gets back. Nothing here
 * caches, retries or tracks state, because a dream read is a question about the
 * engine at a moment.
 *
 * @param command the command invoker the lifecycle hosts
 * @returns the action port the route drives
 */
export function createDreamActions(command: DreamCommandInvoker): DreamActionPorts {
  /**
   * Read one capability and require its operation's payload.
   *
   * @param capability the capability to send
   * @param member the payload's spelling
   * @param what the payload's name for a sentence
   * @param scope the verified pair
   * @param body the capability's body
   * @returns the payload, or the failure
   */
  async function readPayload(
    capability: string,
    member: string,
    what: string,
    scope: DreamActionScope,
    body: Record<string, unknown> = {},
  ): Promise<DreamActionOutcome> {
    const sent = await sendCommand(command, capability, body, scope);

    if (!sent.ok) return { ok: false, failure: sent.failure };

    const envelope = envelopeOf(sent.data);

    if (envelope === null) return unreadable(what);

    if (!envelope.success) return refused(envelope);

    const payload = payloadOf(envelope, member);

    if (payload === null || payload === undefined) return noPort(what);

    return isRecord(payload) ? { ok: true, value: payload } : unreadable(what);
  }

  return {
    readStatus: (scope) => readPayload(DREAM_CAPABILITIES.status, "status", "status", scope),

    readSettings: (scope) =>
      readPayload(DREAM_CAPABILITIES.settings, "settings", "settings", scope),

    writeSettings: async (scope, patch: DreamRunSettingsPatch) => {
      // The page's three knobs are validated with the data plane's own rules, so
      // an out-of-bounds value is refused with the sentence the engine would have
      // used and nothing is sent.
      const validated = validateDreamSettingsPatch(patch);

      if (!validated.ok) {
        return failed("invalid-input", validated.error.message);
      }

      const sent = await sendCommand(
        command,
        DREAM_CAPABILITIES.setSettings,
        { settings: validated.value, scope: "agent" },
        scope,
      );

      if (!sent.ok) return { ok: false, failure: sent.failure };

      const envelope = envelopeOf(sent.data);

      if (envelope === null) return unreadable("settings");

      if (!envelope.success) return refused(envelope);

      const settings = payloadOf(envelope, "settings");

      if (settings === null || settings === undefined) return noPort("settings");

      return isRecord(settings) ? { ok: true, value: settings } : unreadable("settings");
    },

    readNotes: (scope) => readNotesPort(command, scope),

    addNote: (scope, text, queuedNotes) => appendNotePort(command, scope, text, queuedNotes),

    removeNote: (scope, noteId) => removeNotePort(command, scope, noteId),
  };
}

/**
 * Read the agent's queued notes.
 *
 * The queue is a list, so an empty answer is a measured "no notes" and only a
 * non-list answer is unreadable.
 *
 * @param command the command invoker
 * @param scope the verified pair
 * @returns the list, or the failure
 */
async function readNotesPort(
  command: DreamCommandInvoker,
  scope: DreamActionScope,
): Promise<DreamActionOutcome> {
  const sent = await sendCommand(command, DREAM_CAPABILITIES.notes, {}, scope);

  if (!sent.ok) return { ok: false, failure: sent.failure };

  const envelope = envelopeOf(sent.data);

  if (envelope === null) return unreadable("note list");

  if (!envelope.success) return refused(envelope);

  const notes = payloadOf(envelope, "notes");

  return Array.isArray(notes) ? { ok: true, value: notes } : unreadable("note list");
}

/**
 * Queue one note for the agent's next dream run.
 *
 * @param command the command invoker
 * @param scope the verified pair
 * @param text what the reader typed
 * @param queuedNotes the caller's last queue count, or `null`
 * @returns the queued note, or the failure
 */
async function appendNotePort(
  command: DreamCommandInvoker,
  scope: DreamActionScope,
  text: string,
  queuedNotes: number | null,
): Promise<DreamActionOutcome> {
  const validated = validateDreamNoteText(text);

  if (!validated.ok) return failed("invalid-input", validated.error.message);

  if (queuedNotes !== null && queuedNotes >= DREAM_NOTE_MAX_QUEUE) {
    // A courtesy, not authority: the engine re-checks its own queue, and two
    // writers can overflow the cap by one note.
    return failed("queue-full", DREAM_QUEUE_FULL_SENTENCE);
  }

  const sent = await sendCommand(
    command,
    DREAM_CAPABILITIES.appendNote,
    { text: validated.value },
    scope,
  );

  if (!sent.ok) return { ok: false, failure: sent.failure };

  const envelope = envelopeOf(sent.data);

  if (envelope === null) return unreadable("queued note");

  // A successful append always carries the note; the queue refuses with
  // `success: false` and a reason, which the engine expects to be shown.
  if (!envelope.success || payloadOf(envelope, "note") === null) {
    return envelope.success
      ? unreadable("queued note")
      : failed(
          "refused",
          "the engine declined the dream note",
          envelope.error ?? "the note queue refused the note",
        );
  }

  const note = payloadOf(envelope, "note");

  return isRecord(note) ? { ok: true, value: note } : unreadable("queued note");
}

/**
 * Remove one queued note.
 *
 * `deleted: false` is a successful answer: the queue held no note with that id,
 * and the caller re-reads the queue before claiming it is gone.
 *
 * @param command the command invoker
 * @param scope the verified pair
 * @param noteId the queue's note id
 * @returns the receipt, or the failure
 */
async function removeNotePort(
  command: DreamCommandInvoker,
  scope: DreamActionScope,
  noteId: string,
): Promise<DreamActionOutcome> {
  if (!isUsableDreamId(noteId)) {
    return failed("invalid-input", "A dream note id is needed to remove a note.");
  }

  const sent = await sendCommand(
    command,
    DREAM_CAPABILITIES.removeNote,
    { note_id: noteId },
    scope,
  );

  if (!sent.ok) return { ok: false, failure: sent.failure };

  const envelope = envelopeOf(sent.data);

  if (envelope === null) return unreadable("removal receipt");

  if (!envelope.success) return refused(envelope);

  const deleted = payloadOf(envelope, "deleted");

  return typeof deleted === "boolean"
    ? { ok: true, value: { deleted } }
    : unreadable("removal receipt");
}

/**
 * Compose the dream actions and register the renderer route.
 *
 * @param ipc the process's `ipcMain`
 * @param command the command invoker the lifecycle hosts
 * @param bindings the pane claims this process has verified
 * @param ledger the sender identity and document generation a claim is re-read through
 * @param options the diagnostic sink
 * @returns the channel's disposer; a second call removes nothing
 */
export function registerDreamWiring(
  ipc: DreamIpcMain,
  command: DreamCommandInvoker,
  bindings: DreamClaimRegistry,
  ledger: DreamSenderLedger,
  options: DreamWiringOptions = {},
): () => void {
  return registerDreamIpc({
    ipc,
    bindings,
    ledger,
    dream: createDreamActions(command),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}
