/**
 * The desktop's composition of the shared dream data plane.
 *
 * Why this module exists
 *   `registerDreamIpc` owns attribution: it re-resolves the pane claim, builds the
 *   action's scope from the verified pair, and classifies the answer. What it
 *   deliberately does not own is the command client, and a capability-shaped
 *   literal written in a shell file is the wiring smell the capability gate
 *   refuses. This module is the seam between the two: it composes the eight dream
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
 *   A note's text, the settings patch and a run's budget are validated with the
 *   shared data plane's own rules, so a blank, over-long or out-of-bounds value is
 *   refused with the sentence the data plane would have used and nothing is sent.
 *   The queue cap is the same courtesy: the caller's last queue count at or over
 *   the cap refuses locally, and the engine re-checks because two writers can
 *   overflow it by one note.
 *
 * What a run and a clear add
 *   Those two requests take more than one round trip. A manual run answers a
 *   launch receipt, and the state it caused is a status read and a queue read
 *   after it; a clear answers a count, and only a queue read that reports no notes
 *   proves the queue is empty. Both follow-up reads travel back inside the value
 *   this module answers, so the route and the page see what the engine reports
 *   rather than what the request intended. A read that produced nothing is named
 *   beside the started receipt; the run is not retried and not reported as failed.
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
  validateDreamRunBudget,
  validateDreamSettingsPatch,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";

import type {
  DreamPageFailureKind,
  DreamRunReadBackFailure,
  DreamRunSettingsPatch,
} from "../../shared/channels/dream.js";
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
 * The command layer hands over only the payload of a *successful* correlated
 * reply: a frame the engine marks unsuccessful is answered as a classified
 * failure before it reaches this function, and the transport drops the
 * correlation id, the type and the verdict while it forwards the payload. So an
 * answer with no `success` member is the ordinary shape of a real answer, not a
 * malformed one - requiring the member marked every real answer unreadable.
 *
 * That leniency decides one thing only: a correlated reply arrived. It does not
 * decide that the operation succeeded. Each action below still requires its own
 * payload member (`status`, `settings`, `note`, a `deleted` boolean, `started:
 * true`, a whole `cleared` count), and an answer missing that member is reported
 * as unreadable, never as a completed write. Two answers refuse even without the
 * flag: an explicit `success: false`, and a payload that carries the engine's
 * non-empty `error` sentence - the sentence is shown rather than lost behind a
 * removed field. An empty record is not a success; it has no payload member.
 *
 * @param data the command's decoded answer
 * @returns the envelope, or `null` when it is not one
 */
function envelopeOf(data: unknown): DreamEnvelope | null {
  if (!isRecord(data)) return null;

  const success = data["success"];

  if (success !== undefined && typeof success !== "boolean") return null;

  const error = data["error"];

  if (error !== undefined && error !== null && typeof error !== "string") return null;

  const refusedByAnswer =
    success === false || (success === undefined && typeof error === "string" && error !== "");

  return { record: data, success: !refusedByAnswer, error: error ?? null };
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
 * The capability states this by answering a null payload on success. That is the
 * engine's explicit answer about the scope - "this agent has no dream port" - so
 * it is reported as a refusal carrying that sentence, the same arm the other
 * shell uses. It is not an empty reading (drawing it as one would claim the
 * engine said there is nothing to show) and it is not a missing member: a reply
 * that carries no member at all is {@link unreadable} instead, because the answer
 * then said nothing about the reading.
 *
 * @param what the payload that was null
 * @returns the failure
 */
function noPort(what: string): DreamActionOutcome {
  return failed("refused", `this agent has no dream ${what} to read`);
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
 * Compose the eight dream actions over one command invoker.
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

    // `null` is the capability's own "this scope has no dream port" and is
    // reported as the engine's answer. A missing member is not that answer: the
    // reply said nothing about the reading, so it is unreadable rather than an
    // empty surface this side would be inventing.
    if (payload === null) return noPort(what);
    if (payload === undefined) return unreadable(what);

    return isRecord(payload) ? { ok: true, value: payload } : unreadable(what);
  }

  /**
   * Read the agent's status.
   *
   * @param scope the verified pair
   * @returns the status, or the failure
   */
  const readStatus = (scope: DreamActionScope): Promise<DreamActionOutcome> =>
    readPayload(DREAM_CAPABILITIES.status, "status", "status", scope);

  /**
   * Read the agent's resolved dream settings.
   *
   * @param scope the verified pair
   * @returns the settings, or the failure
   */
  const readSettings = (scope: DreamActionScope): Promise<DreamActionOutcome> =>
    readPayload(DREAM_CAPABILITIES.settings, "settings", "settings", scope);

  const reads: DreamReadPorts = {
    readStatus,
    readNotes: (scope) => readNotesPort(command, scope),
  };

  return {
    readStatus,

    readSettings,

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

      if (settings === null) return noPort("settings");
      if (settings === undefined) return unreadable("settings");

      return isRecord(settings) ? { ok: true, value: settings } : unreadable("settings");
    },

    readNotes: reads.readNotes,

    addNote: (scope, text, queuedNotes) => appendNotePort(command, scope, text, queuedNotes),

    removeNote: (scope, noteId) => removeNotePort(command, scope, noteId),

    runNow: (scope, budgetTokens) => startRunPort(command, scope, budgetTokens, reads),

    clearNotes: (scope) => clearNotesPort(command, scope, reads),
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
 * The follow-up reads a started run and a clear both need.
 *
 * Injected rather than composed here so both operations use the same readers the
 * page's own reads use: a read-back that disagreed with a plain read would make
 * "the status after the run" and "the status" two answers to one question.
 */
interface DreamReadPorts {
  readonly readStatus: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
  readonly readNotes: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
}

/** The sentence for a run whose status read did not land. */
const RUN_STATUS_READ_FAILED = "the run started, but its status could not be read back";

/** The sentence for a run whose queue read did not land. */
const RUN_QUEUE_READ_FAILED = "the run started, but its note queue could not be read back";

/** The sentence for a run the engine declined; its own words travel beside it. */
const RUN_DECLINED_SENTENCE = "the engine declined the dream run";

/** The sentence for a clear whose confirming queue read did not land. */
const CLEAR_READ_BACK_FAILED =
  "the notes may have been cleared, but the queue could not be read back";

/** The sentence for a clear whose confirming read still lists notes. */
const CLEAR_NOT_EMPTY_SENTENCE = "the queue answered the clear, but its own read still lists notes";

/**
 * Classify one data-plane or command-layer code as the page's failure class.
 *
 * The page draws the class directly, so the mapping lives where the codes are
 * produced. A code this table does not name is a delivery-side failure: the
 * answer never arrived, and claiming it was a refusal would be a guess about an
 * engine that may never have been asked.
 *
 * @param code the failure code this module settled on
 * @returns the page's failure class
 */
function pageFailureKind(code: string): DreamPageFailureKind {
  switch (code) {
    case "invalid-input":
    case "invalid-request":
    case "COMMAND_BAD_PAYLOAD":
    case "COMMAND_SCOPE_REQUIRED":
      return "invalid";
    case "queue-full":
    case "refused":
    case "REJECTED":
      return "refused";
    case "engine-failed":
    case "command-failed":
    case "unavailable":
    case "COMMAND_UNKNOWN_CAPABILITY":
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "UNKNOWN_COMMAND":
      return "engine";
    case "unreadable-answer":
    case "malformed-reply":
    case "MALFORMED_RESPONSE":
      return "malformed";
    case "AUTH_FAILED":
      return "permission";
    default:
      return "transport";
  }
}

/**
 * Turn one failed follow-up read into the failure the page draws beside a receipt.
 *
 * The class is read from the code; the sentence is the receipt's own, because
 * "the status could not be read back" is the fact, and the underlying code is what
 * classifies it. The engine's sentence, when it wrote one, travels untouched.
 *
 * @param failure the read's failure
 * @param message the receipt's sentence
 * @returns the page-facing read-back failure
 */
function readBackFailureOf(failure: DreamActionFailure, message: string): DreamRunReadBackFailure {
  return { kind: pageFailureKind(failure.code), message, engineText: failure.engineText };
}

/**
 * Start one manual run and read back what it changed.
 *
 * The budget is validated here, before the capability is named, so a value the
 * data plane refuses never leaves the process and is never rounded to one that
 * would. The body carries the override only when one was given: an absent budget
 * asks for the engine's own per-run cap.
 *
 * `started: false` is a refusal, never a value: it is a successful reply that
 * launched nothing, and drawing it as started would be the one lie this path
 * exists to prevent. The engine's own sentence travels as the failure's
 * `engineText`.
 *
 * @param command the command invoker
 * @param scope the verified pair
 * @param budgetTokens a one-run override, or `null` for the engine's own budget
 * @param reads the follow-up read ports
 * @returns the started receipt with its readings, or the failure
 */
async function startRunPort(
  command: DreamCommandInvoker,
  scope: DreamActionScope,
  budgetTokens: number | null,
  reads: DreamReadPorts,
): Promise<DreamActionOutcome> {
  const body: Record<string, unknown> = {};

  if (budgetTokens !== null) {
    const validated = validateDreamRunBudget(budgetTokens);

    if (!validated.ok) return failed("invalid-input", validated.error.message);

    body["budget_tokens"] = validated.value;
  }

  const sent = await sendCommand(command, DREAM_CAPABILITIES.run, body, scope);

  if (!sent.ok) return { ok: false, failure: sent.failure };

  const envelope = envelopeOf(sent.data);

  if (envelope === null) return unreadable("run receipt");

  if (!envelope.success) return refused(envelope);

  const started = payloadOf(envelope, "started");

  if (typeof started !== "boolean") return unreadable("run receipt");

  if (!started) {
    const reason = payloadOf(envelope, "reason");

    return failed(
      "refused",
      RUN_DECLINED_SENTENCE,
      typeof reason === "string" && reason !== "" ? reason : envelope.error,
    );
  }

  const rawRunId = payloadOf(envelope, "runId");
  const runId = typeof rawRunId === "string" && rawRunId !== "" ? rawRunId : null;

  const [statusRead, queueRead] = await Promise.all([
    reads.readStatus(scope),
    reads.readNotes(scope),
  ]);

  const readBackFailures: DreamRunReadBackFailure[] = [];

  const status = statusRead.ok ? statusRead.value : null;

  if (!statusRead.ok) {
    readBackFailures.push(readBackFailureOf(statusRead.failure, RUN_STATUS_READ_FAILED));
  }

  const notes = queueRead.ok ? queueRead.value : null;

  if (!queueRead.ok) {
    readBackFailures.push(readBackFailureOf(queueRead.failure, RUN_QUEUE_READ_FAILED));
  }

  return { ok: true, value: { started: true, runId, status, notes, readBackFailures } };
}

/**
 * Empty the whole note queue in one operation, then read the queue back.
 *
 * The receipt's count is not proof. A clear is only answered as cleared when the
 * read that follows reports no notes; a read that fails, or one that still lists
 * notes, is a failure the page reports rather than an empty list it would have
 * invented. The page re-reads the queue either way, so what it draws is the queue
 * the engine reports.
 *
 * @param command the command invoker
 * @param scope the verified pair
 * @param reads the follow-up read ports
 * @returns what the clear removed, or the failure
 */
async function clearNotesPort(
  command: DreamCommandInvoker,
  scope: DreamActionScope,
  reads: DreamReadPorts,
): Promise<DreamActionOutcome> {
  const sent = await sendCommand(command, DREAM_CAPABILITIES.clearNotes, {}, scope);

  if (!sent.ok) return { ok: false, failure: sent.failure };

  const envelope = envelopeOf(sent.data);

  if (envelope === null) return unreadable("clear receipt");

  if (!envelope.success) return refused(envelope);

  const cleared = payloadOf(envelope, "cleared");

  if (typeof cleared !== "number" || !Number.isInteger(cleared) || cleared < 0) {
    return unreadable("clear receipt");
  }

  const read = await reads.readNotes(scope);

  if (!read.ok) {
    return { ok: false, failure: { ...read.failure, message: CLEAR_READ_BACK_FAILED } };
  }

  if (!Array.isArray(read.value)) return unreadable("note list");

  if (read.value.length > 0) return failed("engine-failed", CLEAR_NOT_EMPTY_SENTENCE);

  return { ok: true, value: { cleared } };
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
