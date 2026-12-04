/**
 * One agent's compaction settings: what the engine stores, what a whole-percent
 * edit means on the wire, and what makes a write a fact rather than a request.
 *
 * ## Why this lives in the core
 *
 * Both shells offer the same two questions about one agent: which compaction
 * mode is stored, how much of the conversation a cut compresses, and whether a
 * change landed. Each answer is a fact about the wire, not about the process
 * asking: the settings object is a field on the agent record, the write is one
 * patch of that object, and the proof is a second read of the same record. A
 * copy in each shell would be two answers to "did the change land", and the two
 * answers would disagree the first time one of them was edited.
 *
 * ## Why a whole percent is converted here and nowhere else
 *
 * A reader thinks in whole percents -- "compress 30%" -- while the engine's
 * `sliding_window_percentage` is a fraction of the context window. The two
 * spellings are a property of the wire, so the conversion, the accepted range
 * and the inverse used for the read-back comparison live in this module. A
 * surface that multiplied or divided on its own would eventually show 30% for a
 * stored 0.3 and then write 30 for a later edit.
 *
 * ## Why an invalid value is refused here, before anything is sent
 *
 * The engine stores what it is given: an out-of-range percentage or an unknown
 * mode is not rejected, it is written, and the next read shows it unchanged.
 * The only place the range can be enforced is therefore the side that still has
 * a reader looking at the field. {@link checkCompactionChange} refuses an
 * unknown or unsupported mode, a non-integer percent and a percent outside
 * 1..100 locally, and no command leaves this module on that path.
 *
 * ## Why every write is followed by a read of the same agent
 *
 * A positive reply means the engine accepted the patch, not that the record now
 * states the value: a patch can be accepted and dropped, and a patch can be
 * answered for one record while another record was edited. So a write reads the
 * agent first (the fields the change does not touch have to be carried over
 * verbatim), patches only the fields the caller asked for, and then reads the
 * same agent again. `confirmed` requires that second reading to state the
 * requested value; a reading that disagrees, a reading that fails and a reading
 * that names another agent are all `unconfirmed`, because "we cannot tell" is
 * not "it worked".
 *
 * ## Why the fence is repeated after the last await
 *
 * The connection is read before a request is sent, but an await is exactly where
 * a connection changes: the engine child can restart while the read-back is in
 * flight, and the answer then describes a record this surface no longer shows.
 * Every verb therefore checks the captured pair again *after* its last await,
 * and a write that finds it moved reports an effect-phase stale target instead
 * of promoting the answer to `confirmed`.
 *
 * ## Why two saves against one record are serialised
 *
 * Each save reads the record before it patches it, so two saves that overlap
 * would each carry the other's stale fields in the object they send; the later
 * one would write back the earlier one's old value for a field it never meant to
 * touch. A process-local queue keyed by home, generation and agent makes the
 * second save read only after the first has settled. It is not a distributed
 * lock -- two shells writing the same agent are ordered only by the engine -- but
 * within one host it removes the lost-update window the read-back cannot see.
 *
 * ## Why the connection travels with every request
 *
 * An agent id is a plain string, so the same id names another record in another
 * engine home, and the generation moves when the engine child restarts. Every
 * request carries the pair the surface captured, refuses to send when it is no
 * longer the live one, and checks again after the reply and after the read-back:
 * a late answer must never be reported as a fact about the record the reader is
 * looking at now.
 *
 * ## What this module deliberately does not do
 *
 * It never draws, never waits for a clock, never writes a file and never keeps
 * a failure message the engine handed it: `detail` is an ASCII sentence written
 * here, and the only engine word that travels is the command layer's own error
 * code. The prompt, the clip length and every other field of the settings
 * object are read but not edited -- a host may show them, and the write carries
 * them over untouched, but there is no verb here that changes them.
 */

import type { CommandErrorCode, CommandReply } from "../command/types.js";
import type { AgentCommandInvoker, AgentConnection } from "./agent-command-actions.js";

/** Identifies this module in diagnostics. */
export const COMPACTION_SETTINGS_ACTIONS_LAYER =
  "core/conversation/compaction-settings-actions" as const;

/** The capability that reads one agent, and the one that patches it. */
const AGENT_GET = "agent.get";
const AGENT_UPDATE = "agent.update";

/**
 * Every mode the wire vocabulary names.
 *
 * The tuple repeats the engine's `CompactionSettings.mode` union because that
 * union is a type and cannot be walked at run time; a test pins this list
 * against the SDK declaration so the two cannot drift silently.
 */
export const COMPACTION_MODE_VOCABULARY = [
  "all",
  "sliding_window",
  "self_compact_all",
  "self_compact_sliding_window",
] as const;

/** One mode the wire vocabulary names. */
export type CompactionMode = (typeof COMPACTION_MODE_VOCABULARY)[number];

/** The one compaction mode the local backend actually runs. */
export const LOCAL_COMPACTION_MODE: CompactionMode = "sliding_window";

/** The smallest and largest rate this surface accepts, as whole percents. */
export const MIN_COMPACTION_PERCENT = 1;
export const MAX_COMPACTION_PERCENT = 100;

/**
 * The tail of the write queue for each target, keyed by home, generation and
 * agent.
 *
 * A read-patch-read must not interleave with another one against the same
 * record: both would read the old field set and the later patch would undo the
 * earlier field it did not touch. The entry is removed when the queue drains, so
 * the map is bounded by the writes in flight rather than by the saves a session
 * makes.
 */
const writeQueues = new Map<string, Promise<void>>();

/**
 * The host's two ports.
 *
 * `invoke` is the shell's command path, exactly as the other conversation verbs
 * take it. `connection` is read at each fence rather than captured once: a host
 * that restarted its engine must not have a page's request land in the old one.
 */
export interface CompactionSettingsPort {
  /** The host's command path. */
  readonly invoke: AgentCommandInvoker;
  /** The live connection; a throw is treated as "not current". */
  readonly connection: () => AgentConnection;
}

/** One agent, plus the connection the surface captured it under. */
export interface CompactionSettingsTarget {
  /** The engine's agent id. */
  readonly agentId: string;
  /** The home and generation the id was captured from. */
  readonly scope: AgentConnection;
}

/** Where a failure happened, in the order an operation moves through. */
export type CompactionSettingsFailurePhase =
  /** The authoritative record could not be read. */
  | "read"
  /** The patch was refused, or could not be sent. */
  | "save"
  /** The patch may have landed, and no agreeing read proves it. */
  | "effect";

/** The closed set of failures this module reports. */
export const COMPACTION_SETTINGS_FAILURE_CODES = [
  "INVALID_TARGET",
  "STALE_TARGET",
  "INVALID_VALUE",
  "READ_FAILED",
  "WRITE_FAILED",
] as const;

/** One failure code from {@link COMPACTION_SETTINGS_FAILURE_CODES}. */
export type CompactionSettingsFailureCode = (typeof COMPACTION_SETTINGS_FAILURE_CODES)[number];

/**
 * One failed operation.
 *
 * `detail` is an English sentence written in this module; it never contains the
 * engine's reply body, an exception message or a wire id. `transport` carries
 * the command layer's own code when a call travelled, so a surface can tell "not
 * connected" from "refused" without parsing a sentence.
 */
export interface CompactionSettingsFailure {
  /** Which step failed. */
  readonly phase: CompactionSettingsFailurePhase;
  /** Which kind of failure, so a surface picks its own sentence. */
  readonly code: CompactionSettingsFailureCode;
  /** The command layer's code, when a call travelled; `null` when none did. */
  readonly transport: CommandErrorCode | null;
  /** English ASCII detail for a log; never the engine's raw text. */
  readonly detail: string;
  /** Whether a request left this process before the failure. */
  readonly sent: boolean;
}

/** One verb's answer: a value, or the failure. */
export type CompactionSettingsResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: CompactionSettingsFailure };

/**
 * One agent's compaction settings, projected for a surface.
 *
 * `mode` is the stored word verbatim, because a surface has to be able to say
 * that the stored mode is not one this backend runs; `modeSupported` is that
 * verdict. `percent` is the stored fraction as a whole percent, or `null` when
 * the stored value is absent or not a fraction this surface can show.
 */
export interface CompactionSettingsReading {
  /** The stored mode word, or `null` when the record states none. */
  readonly mode: string | null;
  /** Whether {@link LOCAL_COMPACTION_MODE} is what is stored. */
  readonly modeSupported: boolean;
  /** The stored fraction as a whole percent in 1..100, or `null`. */
  readonly percent: number | null;
  /** The stored summarization prompt, read-only here. */
  readonly prompt: string | null;
  /** The stored summary clip length in characters, read-only here. */
  readonly clipChars: number | null;
}

/**
 * The fields a write may change.
 *
 * An absent field means "leave the stored value alone", not "set it to the
 * default": a mode pick alone must not move the rate, and a rate edit alone
 * must not move the mode.
 */
export interface CompactionSettingsChange {
  /** The mode to store, or absent to keep the stored one. */
  readonly mode?: string;
  /** The whole percent to store, or absent to keep the stored one. */
  readonly percent?: number;
}

/** One write request: the target plus what to change. */
export type CompactionSettingsWriteRequest = CompactionSettingsTarget & CompactionSettingsChange;

/** The fields a write asked to change, as they were accepted locally. */
export interface CompactionChange {
  /** The mode the write asked to store, or `null` when it asked for none. */
  readonly mode: string | null;
  /** The whole percent the write asked to store, or `null`. */
  readonly percent: number | null;
}

/** A field the read-back did not agree with. */
export type CompactionMismatchedField = "mode" | "percent" | "agent";

/** What a write became. */
export type CompactionSettingsWriteOutcome =
  | {
      /** The same agent read back stating what the write asked for. */
      readonly kind: "confirmed";
      /** The reading the decision was made from. */
      readonly reading: CompactionSettingsReading;
      /** The fields the write asked to change. */
      readonly changed: CompactionChange;
    }
  | {
      /** A patch travelled and no agreeing read proves it. */
      readonly kind: "unconfirmed";
      /** The last reading, when one arrived; `null` when the re-read failed. */
      readonly reading: CompactionSettingsReading | null;
      /** The fields the write asked to change. */
      readonly changed: CompactionChange;
      /** The fields the reading disagreed about; empty when it never arrived. */
      readonly mismatched: readonly CompactionMismatchedField[];
    };

/** Why a proposed change was refused before anything was sent. */
export type CompactionChangeProblem =
  /** The mode is not a word the wire vocabulary names. */
  | "unknown-mode"
  /** The mode is a known word this backend cannot run. */
  | "unsupported-mode"
  /** The percent is not a whole number. */
  | "percent-not-integer"
  /** The percent is outside 1..100. */
  | "percent-out-of-range"
  /** Neither field was given. */
  | "empty";

/** The verdict on a proposed change. */
export type CompactionChangeCheck =
  | { readonly ok: true; readonly mode: string | null; readonly percent: number | null }
  | { readonly ok: false; readonly problem: CompactionChangeProblem };

/** A stored settings object as this module carries it, plus its projection. */
interface StoredCompactionSettings {
  /** The settings object a write spreads, so untouched fields survive. */
  readonly settings: Readonly<Record<string, unknown>>;
  /** The surface-facing projection. */
  readonly reading: CompactionSettingsReading;
}

/** What one request produced, before a verb decides what it means. */
type SentAnswer =
  | { readonly kind: "answered"; readonly data: unknown }
  | { readonly kind: "not-answered"; readonly reply: CommandReply }
  | { readonly kind: "refused"; readonly reply: Extract<CommandReply, { readonly ok: false }> }
  | { readonly kind: "threw" };

/**
 * Convert a whole percent to the fraction the wire stores.
 *
 * @param percent a whole percent in 1..100
 * @returns the fraction, 0.01..1
 */
export function percentToFraction(percent: number): number {
  return percent / 100;
}

/**
 * Convert a stored fraction to the whole percent a surface shows.
 *
 * A fraction outside 0.01..1 is not rounded into range: a stored 0.005 must not
 * be drawn as 1%, because a later save of the drawn value would then move the
 * setting by a factor of two.
 *
 * @param fraction the stored value, as the record reported it
 * @returns the whole percent, or `null` when the value is not one this surface shows
 */
export function fractionToPercent(fraction: unknown): number | null {
  if (typeof fraction !== "number" || !Number.isFinite(fraction)) return null;
  if (fraction < MIN_COMPACTION_PERCENT / 100 || fraction > MAX_COMPACTION_PERCENT / 100) {
    return null;
  }

  return Math.round(fraction * 100);
}

/**
 * Refuse a proposed change locally, before any request is sent.
 *
 * @param change the fields the caller asked to change
 * @returns the accepted fields, or the problem that refused them
 */
export function checkCompactionChange(change: CompactionSettingsChange): CompactionChangeCheck {
  const mode = change.mode;
  let acceptedMode: string | null = null;

  if (mode !== undefined) {
    if (typeof mode !== "string" || !isCompactionMode(mode)) {
      return { ok: false, problem: "unknown-mode" };
    }

    if (mode !== LOCAL_COMPACTION_MODE) return { ok: false, problem: "unsupported-mode" };

    acceptedMode = mode;
  }

  const percent = change.percent;
  let acceptedPercent: number | null = null;

  if (percent !== undefined) {
    if (typeof percent !== "number" || !Number.isFinite(percent) || !Number.isInteger(percent)) {
      return { ok: false, problem: "percent-not-integer" };
    }

    if (percent < MIN_COMPACTION_PERCENT || percent > MAX_COMPACTION_PERCENT) {
      return { ok: false, problem: "percent-out-of-range" };
    }

    acceptedPercent = percent;
  }

  if (acceptedMode === null && acceptedPercent === null) return { ok: false, problem: "empty" };

  return { ok: true, mode: acceptedMode, percent: acceptedPercent };
}

/**
 * Whether a word is one the wire vocabulary names.
 *
 * @param value the value to check
 * @returns whether it is a known mode
 */
export function isCompactionMode(value: unknown): value is CompactionMode {
  return (COMPACTION_MODE_VOCABULARY as readonly unknown[]).includes(value);
}

/**
 * Project one settings object for a surface.
 *
 * Unknown fields are ignored rather than rejected: the engine may grow the
 * object, and a surface that failed to draw the two settings it knows because a
 * third field appeared would hide the settings it can read.
 *
 * @param settings the settings object, already checked to be a plain record
 * @returns the projection
 */
export function projectCompactionSettings(
  settings: Readonly<Record<string, unknown>>,
): CompactionSettingsReading {
  const mode = settings["mode"];
  const prompt = settings["prompt"];
  const clipChars = settings["clip_chars"];

  return {
    mode: typeof mode === "string" ? mode : null,
    modeSupported: mode === LOCAL_COMPACTION_MODE,
    percent: fractionToPercent(settings["sliding_window_percentage"]),
    prompt: typeof prompt === "string" ? prompt : null,
    clipChars: typeof clipChars === "number" && Number.isFinite(clipChars) ? clipChars : null,
  };
}

/**
 * Read one agent's compaction settings.
 *
 * @param port the host's two ports
 * @param target the agent and the connection it was captured under
 * @returns the projection, or the failure
 */
export async function readCompactionSettings(
  port: CompactionSettingsPort,
  target: CompactionSettingsTarget,
): Promise<CompactionSettingsResult<CompactionSettingsReading>> {
  if (!targetIsReadable(target)) {
    return { ok: false, failure: invalidTarget("read") };
  }

  const stored = await readStored(port, target);

  if (!stored.ok) return stored;

  // The fence is repeated after the answer: a read issued under a live
  // connection must not be painted for one that replaced it while the answer was
  // travelling.
  if (!isCurrent(port, target.scope)) {
    return { ok: false, failure: staleTarget("read") };
  }

  return { ok: true, value: stored.value.reading };
}

/**
 * Patch one agent's compaction settings and prove the patch with a read-back.
 *
 * The order is: fence, validate, queue, read, patch, read, compare. Nothing is
 * sent when the validation refuses, and nothing is called confirmed unless the
 * last read, taken after every other await of this write, names the same agent
 * under the same live connection and states the requested fields.
 *
 * @param port the host's two ports
 * @param request the agent, its connection and the fields to change
 * @returns the confirmed or unconfirmed outcome, or the failure
 */
export async function writeCompactionSettings(
  port: CompactionSettingsPort,
  request: CompactionSettingsWriteRequest,
): Promise<CompactionSettingsResult<CompactionSettingsWriteOutcome>> {
  if (!targetIsReadable(request)) {
    return { ok: false, failure: invalidTarget("save") };
  }

  const check = checkCompactionChange(request);

  if (!check.ok) {
    return { ok: false, failure: invalidValue(check.problem) };
  }

  return serializeCompactionWrite(request, () => applyCompactionChange(port, request, check));
}

/**
 * The read-patch-read a validated change runs, one writer at a time per target.
 *
 * Two saves that read the same record before either patch lands would each carry
 * the other's old value in the fields they do not touch, and the later patch
 * would undo the earlier one. Serialising on the agent under its connection is
 * what makes the second read see the first patch: the second write's base is
 * read only after the first write has settled. The queue is process-local -- the
 * engine is the only writer that can order two shells -- and it is released even
 * when an operation fails, so one refusal does not block the next save.
 *
 * @param port the host's two ports
 * @param request the agent, its connection and the fields to change
 * @param check the accepted change
 * @returns the confirmed or unconfirmed outcome, or the failure
 */
async function applyCompactionChange(
  port: CompactionSettingsPort,
  request: CompactionSettingsWriteRequest,
  check: CompactionChangeCheck & { readonly ok: true },
): Promise<CompactionSettingsResult<CompactionSettingsWriteOutcome>> {
  const before = await readStored(port, request);

  if (!before.ok) return before;

  const changed: CompactionChange = { mode: check.mode, percent: check.percent };
  const next: Record<string, unknown> = { ...before.value.settings };

  if (check.mode !== null) next["mode"] = check.mode;
  if (check.percent !== null) next["sliding_window_percentage"] = percentToFraction(check.percent);

  if (!isCurrent(port, request.scope)) {
    return { ok: false, failure: staleTarget("save") };
  }

  const written = await send(port, {
    capability: AGENT_UPDATE,
    body: { agent_id: request.agentId, body: { compaction_settings: next } },
  });

  if (written.kind === "threw") {
    return {
      ok: false,
      failure: {
        phase: "save",
        code: "WRITE_FAILED",
        transport: null,
        detail: "the command path failed before the write was answered.",
        sent: false,
      },
    };
  }

  if (written.kind === "refused") {
    return {
      ok: false,
      failure: {
        phase: "save",
        code: "WRITE_FAILED",
        transport: written.reply.code,
        detail: "the engine refused the compaction settings patch.",
        sent: true,
      },
    };
  }

  if (!isCurrent(port, request.scope)) {
    return { ok: false, failure: staleTarget("effect", true) };
  }

  const after = await readStored(port, request);

  // The second fence runs after the last await of the protocol. The reply and
  // the read-back were both produced for the connection captured before the
  // patch; if that connection was replaced while the read-back was in flight,
  // the answer describes a record this surface no longer shows and must not be
  // promoted to `confirmed`.
  if (!isCurrent(port, request.scope)) {
    return { ok: false, failure: staleTarget("effect", true) };
  }

  if (!after.ok) {
    return {
      ok: true,
      value: { kind: "unconfirmed", reading: null, changed, mismatched: [] },
    };
  }

  const mismatched = mismatchedFields(changed, after.value.reading);

  if (mismatched.length > 0) {
    return {
      ok: true,
      value: { kind: "unconfirmed", reading: after.value.reading, changed, mismatched },
    };
  }

  return { ok: true, value: { kind: "confirmed", reading: after.value.reading, changed } };
}

/**
 * Run one write after every earlier write for the same target has settled.
 *
 * The map holds one tail promise per home, generation and agent. A write
 * registers its own gate as the new tail, waits for the previous tail, and
 * releases the gate when it is done; the entry is removed when it is still the
 * tail, so the map does not grow with every save.
 *
 * @param request the target and the change
 * @param operation the write to run once the queue reaches it
 * @returns the operation's answer, or its rejection
 */
async function serializeCompactionWrite<T>(
  request: CompactionSettingsWriteRequest,
  operation: () => Promise<T>,
): Promise<T> {
  const key = `${request.scope.home}\u0000${request.scope.generation}\u0000${request.agentId}`;
  const previous = writeQueues.get(key) ?? Promise.resolve();
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => gate);
  writeQueues.set(key, tail);

  try {
    await previous;
    return await operation();
  } finally {
    release();
    if (writeQueues.get(key) === tail) writeQueues.delete(key);
  }
}

/**
 * The fields a reading did not agree with.
 *
 * Only the fields the caller asked to change are compared: a preserved field is
 * the engine's business, and a comparison that failed on it would report a
 * mismatch the write never claimed.
 *
 * @param changed the accepted change
 * @param reading the read-back
 * @returns the disagreeing fields, in draw order
 */
function mismatchedFields(
  changed: CompactionChange,
  reading: CompactionSettingsReading,
): readonly CompactionMismatchedField[] {
  const mismatched: CompactionMismatchedField[] = [];

  if (changed.mode !== null && reading.mode !== changed.mode) mismatched.push("mode");
  if (changed.percent !== null && reading.percent !== changed.percent) mismatched.push("percent");

  return mismatched;
}

/**
 * Read the stored object behind one agent.
 *
 * @param port the host's two ports
 * @param target the agent and its connection
 * @returns the stored object and its projection, or the failure
 */
async function readStored(
  port: CompactionSettingsPort,
  target: CompactionSettingsTarget,
): Promise<CompactionSettingsResult<StoredCompactionSettings>> {
  if (!isCurrent(port, target.scope)) {
    return { ok: false, failure: staleTarget("read") };
  }

  const answer = await send(port, { capability: AGENT_GET, body: { agent_id: target.agentId } });

  if (answer.kind !== "answered") {
    return {
      ok: false,
      failure: {
        phase: "read",
        code: "READ_FAILED",
        transport: answer.kind === "refused" ? answer.reply.code : null,
        detail:
          answer.kind === "refused"
            ? "the engine refused the agent read."
            : "the agent read did not answer.",
        sent: false,
      },
    };
  }

  const parsed = settingsOf(answer.data, target.agentId);

  if (parsed === null) {
    return {
      ok: false,
      failure: {
        phase: "read",
        code: "READ_FAILED",
        transport: null,
        detail: "the agent read did not name the agent that was asked for.",
        sent: false,
      },
    };
  }

  return { ok: true, value: parsed };
}

/**
 * Pick the settings object out of one agent read.
 *
 * The id check is the identity fence: an unscoped capability is addressed by id
 * alone, so a reply that names another agent is not a reading of this target,
 * however well-formed its settings object looks.
 *
 * @param data the answered payload
 * @param expectedId the id the read asked for
 * @returns the settings object and projection, or `null` when the payload is not a reading of it
 */
function settingsOf(data: unknown, expectedId: string): StoredCompactionSettings | null {
  if (!isRecord(data)) return null;

  const agent = data["agent"];

  if (!isRecord(agent)) return null;
  if (agent["id"] !== expectedId) return null;

  const settings = agent["compaction_settings"];

  if (settings === null || settings === undefined) {
    return { settings: {}, reading: projectCompactionSettings({}) };
  }

  if (!isRecord(settings)) return null;

  return {
    settings: { ...settings },
    reading: projectCompactionSettings(settings),
  };
}

/**
 * Issue one request and classify only its delivery, never its meaning.
 *
 * The engine's own text is deliberately dropped: this module reports its own
 * sentences and keeps the code, so no reply body or exception message can reach
 * a page through this path.
 *
 * @param port the host's port
 * @param call the capability and body
 * @returns the classified answer
 */
async function send(
  port: CompactionSettingsPort,
  call: { readonly capability: string; readonly body: Record<string, unknown> },
): Promise<SentAnswer> {
  let reply: CommandReply;

  try {
    reply = await port.invoke(call);
  } catch {
    return { kind: "threw" };
  }

  if (!reply.ok) return { kind: "refused", reply };

  return reply.completion === "answered"
    ? { kind: "answered", data: reply.data }
    : { kind: "not-answered", reply };
}

/**
 * Whether a target names both an agent and a connection.
 *
 * @param target the caller's target
 * @returns whether a request can be addressed with it
 */
function targetIsReadable(target: CompactionSettingsTarget): boolean {
  const scope: AgentConnection | undefined = target.scope;

  return (
    typeof target.agentId === "string" &&
    target.agentId !== "" &&
    typeof scope === "object" &&
    scope !== null &&
    typeof scope.home === "string" &&
    scope.home !== "" &&
    Number.isSafeInteger(scope.generation) &&
    scope.generation >= 0
  );
}

/**
 * The live connection, or `null` when the host could not name one.
 *
 * @param port the host's ports
 * @returns the live pair, or `null`
 */
function liveConnection(port: CompactionSettingsPort): AgentConnection | null {
  try {
    return port.connection();
  } catch {
    return null;
  }
}

/**
 * Whether the captured connection is still the live one.
 *
 * @param port the host's ports
 * @param scope the connection the surface captured
 * @returns whether a reading or a write still belongs to that surface
 */
function isCurrent(port: CompactionSettingsPort, scope: AgentConnection): boolean {
  const live = liveConnection(port);

  return live !== null && live.home === scope.home && live.generation === scope.generation;
}

/** @param phase the step that refused the target */
function invalidTarget(phase: CompactionSettingsFailurePhase): CompactionSettingsFailure {
  return {
    phase,
    code: "INVALID_TARGET",
    transport: null,
    detail: "the target names no agent and no connection.",
    sent: false,
  };
}

/** @param phase the step that noticed the stale connection */
function staleTarget(
  phase: CompactionSettingsFailurePhase,
  sent = false,
): CompactionSettingsFailure {
  return {
    phase,
    code: "STALE_TARGET",
    transport: null,
    detail: "the connection this target was captured under is no longer the live one.",
    sent,
  };
}

/** @param problem why the change was refused */
function invalidValue(problem: CompactionChangeProblem): CompactionSettingsFailure {
  return {
    phase: "save",
    code: "INVALID_VALUE",
    transport: null,
    detail: sentenceForProblem(problem),
    sent: false,
  };
}

/**
 * The English sentence for one refused change.
 *
 * @param problem the problem
 * @returns the sentence
 */
function sentenceForProblem(problem: CompactionChangeProblem): string {
  switch (problem) {
    case "unknown-mode":
      return "the requested compaction mode is not a mode the engine names.";
    case "unsupported-mode":
      return "the local backend runs the sliding window mode only.";
    case "percent-not-integer":
      return "the compression rate must be a whole percent.";
    case "percent-out-of-range":
      return "the compression rate must be between 1 and 100.";
    case "empty":
      return "the request names no setting to change.";
  }
}

/**
 * Whether a value is a plain record.
 *
 * @param value the value to check
 * @returns whether it is a non-array object
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
