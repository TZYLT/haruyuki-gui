/**
 * The dream protocol: the readings, the request commands, and the decoders that
 * turn a reply into one of them.
 *
 * ## What the engine offers
 *
 * Dream is the engine's background run over an agent's own memory. The engine
 * answers seven local-only requests for it: a status read, a manual run, a
 * settings read, a settings patch, and three queue operations (append one note,
 * list the queue, remove one note). None of the seven is a capability in the
 * contract this build ships, so nothing in this package can send through the
 * capability channel. `./dream` therefore injects a link that owns the wire;
 * this module owns the vocabulary and the decode.
 *
 * ## A refusal is not a success
 *
 * The run answer is the one place the engine distinguishes "asked and declined"
 * from "failed". A manual run the launcher refuses comes back as a *successful*
 * reply with `started: false` and a `reason` sentence (dream disabled, another
 * run holds the lock, a run is already live). Treating that as a started run is
 * the failure these decoders exist to prevent, so it decodes as a failure whose
 * reason is `refused` and whose `engineText` is the engine's own sentence. Only
 * a reply that says `started: true` produces a value, and a reply that says
 * `success: false` is a different failure again (`command-failed`): the run may
 * or may not exist, so no value is fabricated.
 *
 * ## Notes are refused, never truncated
 *
 * The queue accepts 1-2000 characters after trimming, at most 50 notes, and it
 * refuses anything else with a reason instead of shortening it. The append
 * decoder reports the engine's refusal as a `refused` failure: the note was not
 * saved, and the sentence to show travels in `engineText`. Removing a note
 * answers `deleted: false` when the queue does not hold that id - that is
 * "already gone", not an error. It is also what a failed rewrite produces, so a
 * caller must re-read the queue before telling the reader the note is gone.
 *
 * ## Strict in the fields that decide state, open to the ones that do not
 *
 * A successful status or settings reply must carry every field the page draws;
 * a missing one is contract drift, not an idle or default reading, because "no
 * run" is expressed by the snapshot's own `null` blocks. A note the engine
 * sends is a note it accepted (the queue already skips corrupt lines), so an
 * undecodable note is drift as well rather than an empty queue.
 *
 * ## What this module keeps out
 *
 * No link, no send, no socket, no timer, no request id. Every decoder takes the
 * already-decoded reply frame and answers a value or a failure; nothing here
 * rejects.
 */

/* ------------------------------------------------------------------------- */
/* Id bound                                                                  */
/* ------------------------------------------------------------------------- */

/** Longest agent, conversation or note id this package will put on a command. */
export const DREAM_MAX_ID_CHARS = 256;

/* ------------------------------------------------------------------------- */
/* Fixed sentences                                                           */
/* ------------------------------------------------------------------------- */

/** Shown when the engine answered but the request did not take effect. */
export const DREAM_COMMAND_FAILED_SENTENCE =
  "The engine answered the dream request with a failure.";

/** Shown when the engine declined a request it understood. */
export const DREAM_REFUSED_SENTENCE = "The engine declined the dream request.";

/** Shown when the link answered with nothing at all. */
export const DREAM_EMPTY_REPLY_SENTENCE = "The dream request produced no reply.";

/* ------------------------------------------------------------------------- */
/* Vocabulary                                                                */
/* ------------------------------------------------------------------------- */

/** The permission tiers a dream run may be configured with. */
export const DREAM_PERMISSION_TIERS = ["standard", "acceptEdits", "unrestricted"] as const;

/** A permission tier, as the dream settings read states it. */
export type DreamPermissionTier = (typeof DREAM_PERMISSION_TIERS)[number];

/** The four tiers of a run, in execution priority order. */
export const DREAM_TIERS = ["tidy", "think", "task", "wander"] as const;

/** One dream run tier. */
export type DreamTier = (typeof DREAM_TIERS)[number];

/** Every persisted run status the engine reports. */
export const DREAM_RUN_STATUSES = [
  "running",
  "succeeded",
  "failed",
  "timeout",
  "cancelled",
  "budget_exhausted",
  "unfinished",
] as const;

/** One persisted run status. */
export type DreamRunStatus = (typeof DREAM_RUN_STATUSES)[number];

/** What started a run. */
export const DREAM_TRIGGER_SOURCES = ["idle", "manual", "scheduled"] as const;

/** One run trigger source. */
export type DreamTriggerSource = (typeof DREAM_TRIGGER_SOURCES)[number];

/** Who left a queued note. */
export const DREAM_NOTE_AUTHORS = ["user", "agent", "dream"] as const;

/** One note author. */
export type DreamNoteAuthor = (typeof DREAM_NOTE_AUTHORS)[number];

/** How a run answered a queued note in its report. */
export const DREAM_NOTE_OUTCOMES = ["applied", "not-applicable", "needs-authorization"] as const;

/** One note outcome. */
export type DreamNoteOutcome = (typeof DREAM_NOTE_OUTCOMES)[number];

/** Which storage layer a settings patch writes. */
export type DreamSettingsLayer = "global" | "agent";

/* ------------------------------------------------------------------------- */
/* Scope                                                                     */
/* ------------------------------------------------------------------------- */

/**
 * The agent and conversation a dream request is bound to.
 *
 * The queue and the status are per agent; the conversation id is not a
 * selector, but the engine drops a scoped frame that omits one, so the pair is
 * required on every command.
 */
export interface DreamScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The scope as the wire spells it.
 *
 * Kept in the request so the port has one less field to rename; a second
 * spelling of the same two ids would be a place for a silent mismatch.
 */
export interface DreamRuntime {
  readonly agent_id: string;
  readonly conversation_id: string;
}

/* ------------------------------------------------------------------------- */
/* Readings                                                                  */
/* ------------------------------------------------------------------------- */

/** One live run, as the status read reports it. */
export interface DreamRunningRun {
  readonly runId: string;
  /** Milliseconds since the epoch, written before the child spawned. */
  readonly startedAt: number;
  /** Tokens accounted so far. */
  readonly spentTokens: number;
  /** `min(pressure * factor, maxPerRun)` for this run. */
  readonly budgetTokens: number;
  /** Highest tier reached so far; `null` before the first tier completes. */
  readonly tier: DreamTier | null;
}

/** The newest finished run, as the status read reports it. */
export interface DreamLastRun {
  readonly runId: string;
  readonly status: DreamRunStatus;
  readonly triggerSource: DreamTriggerSource;
  readonly startedAt: number;
  readonly endedAt: number | null;
}

/** One resolved status reading. */
export interface DreamStatus {
  /** The master switch, resolved from the global and per-agent settings. */
  readonly enabled: boolean;
  /** The live run, or `null` when nothing is running for this agent. */
  readonly running: DreamRunningRun | null;
  /** Earliest next automatic evaluation, ISO; `null` means no window holds it. */
  readonly nextEligibleAt: string | null;
  /** The newest finished run, or `null` when none is recorded. */
  readonly lastRun: DreamLastRun | null;
}

/** One idle window; `end` earlier than `start` is a cross-midnight window. */
export interface DreamIdleWindow {
  /** `HH:mm`, 24-hour. */
  readonly start: string;
  /** `HH:mm`, 24-hour. */
  readonly end: string;
}

/** Every knob, resolved, plus the agent whose overrides produced them. */
export interface DreamSettings {
  readonly agentId: string;
  readonly enabled: boolean;
  readonly permissionMode: DreamPermissionTier;
  readonly idleWindows: readonly DreamIdleWindow[];
  readonly silenceMinutes: number;
  readonly pressureThreshold: number;
  readonly budgetFactor: number;
  readonly maxPerRun: number;
  readonly maxPerDay: number | null;
  readonly timeLimitMinutes: number | null;
  readonly tiers: Readonly<Record<DreamTier, boolean>>;
  readonly autoTrigger: boolean;
  readonly overBudgetApprovals: number;
}

/**
 * One settings patch; omitted keys keep their resolved value.
 *
 * `enabled` and the tier switches are the two groups a settings page writes;
 * the budget knobs stay writable for completeness. `maxPerDay` and
 * `timeLimitMinutes` take `null` for "no cap", which is a real value rather
 * than an omission.
 */
export interface DreamSettingsPatch {
  readonly enabled?: boolean;
  readonly permissionMode?: DreamPermissionTier;
  readonly idleWindows?: readonly DreamIdleWindow[];
  readonly silenceMinutes?: number;
  readonly pressureThreshold?: number;
  readonly budgetFactor?: number;
  readonly maxPerRun?: number;
  readonly maxPerDay?: number | null;
  readonly timeLimitMinutes?: number | null;
  readonly tiers?: Partial<Record<DreamTier, boolean>>;
  readonly autoTrigger?: boolean;
  readonly overBudgetApprovals?: number;
}

/** Where a queued note came from. Only a conversation id today. */
export interface DreamNoteSource {
  readonly conversationId?: string;
}

/** One queued note, as the queue stores it. */
export interface DreamNote {
  readonly version: 1;
  readonly id: string;
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  readonly author: DreamNoteAuthor;
  readonly text: string;
  readonly source: DreamNoteSource;
  /** The run that read this note into its seed (not a consumption). */
  readonly claimedByRunId?: string;
  readonly claimedAt?: number;
  /** The last run that answered the note and kept it. */
  readonly lastAttemptRunId?: string;
  readonly lastOutcome?: DreamNoteOutcome;
}

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * Why a request or a decode produced no value.
 *
 * - `invalid-input` - the surface refused the input before sending anything.
 * - `queue-full` - the caller's own queue count says an append would be refused.
 * - `unsupported` - the input is valid but this link cannot express it (today:
 *   a run budget).
 * - `refused` - the engine understood the request and declined it; the
 *   sentence it gave is in `engineText`.
 * - `command-failed` - the engine answered with a failure rather than a value.
 * - `malformed-reply` - a success reply whose payload does not decode.
 * - `transport-unavailable` - the link threw or rejected; nothing is known.
 */
export type DreamFailureReason =
  | "invalid-input"
  | "queue-full"
  | "unsupported"
  | "refused"
  | "command-failed"
  | "malformed-reply"
  | "transport-unavailable";

/**
 * One failure. `message` is a sentence this repository wrote; `engineText` is
 * the untrusted text the engine (or a thrown transport error) supplied, kept
 * for display only and never used for control flow.
 */
export interface DreamFailure {
  readonly reason: DreamFailureReason;
  readonly message: string;
  readonly engineText: string | null;
}

/** Every function answers with this union; none of them rejects. */
export type DreamResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: DreamFailure };

/* ------------------------------------------------------------------------- */
/* Commands                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * One dream request, as this package states it.
 *
 * The command names no wire vocabulary: the port maps `action` to the engine's
 * message name, mints the request id and folds the runtime scope into the frame
 * it sends. `budgetTokens` is optional and only present when the caller asked
 * for a budget *and* the transport declared it can carry one.
 */
export type DreamCommand =
  | { readonly action: "status"; readonly runtime: DreamRuntime }
  | {
      readonly action: "run";
      readonly runtime: DreamRuntime;
      readonly trigger: "manual";
      readonly budgetTokens?: number;
    }
  | { readonly action: "settings-read"; readonly runtime: DreamRuntime }
  | {
      readonly action: "settings-write";
      readonly runtime: DreamRuntime;
      readonly settings: DreamSettingsPatch;
      readonly layer: DreamSettingsLayer;
    }
  | { readonly action: "note-append"; readonly runtime: DreamRuntime; readonly text: string }
  | { readonly action: "notes-list"; readonly runtime: DreamRuntime }
  | {
      readonly action: "note-remove";
      readonly runtime: DreamRuntime;
      /** The queue's note id; the port maps it to the wire's own field name. */
      readonly noteId: string;
    };

/**
 * The link one shell provides: it owns the wire and answers the decoded reply.
 *
 * `send` resolves with the decoded reply frame (an object). It may reject or
 * throw; the surface reports that as `transport-unavailable`, never as a value.
 * `carriesRunBudget` is `true` only for a link whose wire can forward a one-run
 * token budget; the engine's run request has no field for it yet, so today's
 * link omits the flag.
 */
export interface DreamTransport {
  send(command: DreamCommand): Promise<unknown>;
  readonly carriesRunBudget?: boolean;
}

/** The scope and link every request needs. */
export interface DreamLink {
  readonly scope: DreamScope;
  readonly transport: DreamTransport;
}

/* ------------------------------------------------------------------------- */
/* Small helpers                                                             */
/* ------------------------------------------------------------------------- */

/** A plain object, or `null`. Arrays are never a record reply. */
export function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string, or `null`. */
export function readString(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** A finite number, or `null`. */
export function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** A non-negative finite number, or `null`. */
function readTokenCount(value: unknown): number | null {
  const numeric = readFiniteNumber(value);
  return numeric !== null && numeric >= 0 ? numeric : null;
}

/** One member of a closed vocabulary, or `null`. */
export function readMember<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  for (const candidate of allowed) {
    if (value === candidate) return candidate;
  }
  return null;
}

/** A usable id: a non-empty string within {@link DREAM_MAX_ID_CHARS}. */
export function isUsableDreamId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= DREAM_MAX_ID_CHARS;
}

/** A successful result. */
export function dreamOk<T>(value: T): DreamResult<T> {
  return { ok: true, value };
}

/** A failure, with a sentence this repository wrote. */
export function dreamFailure(
  reason: DreamFailureReason,
  message: string,
  engineText: string | null = null,
): DreamResult<never> {
  return { ok: false, error: { reason, message, engineText } };
}

/** A success reply whose payload does not decode. */
function malformedReply(what: string): DreamResult<never> {
  return dreamFailure("malformed-reply", `The dream reply could not be read: ${what}.`);
}

/** The envelope one reply carries: the object and its success flag. */
interface DreamReplyEnvelope {
  readonly record: Record<string, unknown>;
  readonly success: boolean;
}

/**
 * Read the verdict out of one reply.
 *
 * A reply that reached this function through a shell's command layer is the
 * payload of a successful correlated answer: the transport answers an
 * unsuccessful frame as a classified failure and removes the correlation id, the
 * type and the verdict while forwarding the payload. An answer with no `success`
 * member is therefore the ordinary shape, not a malformed one.
 *
 * The removed flag decides one thing only: a correlated reply arrived. Every
 * decoder below still requires its own payload members, so an empty record is a
 * malformed reply rather than a completed operation. A payload that carries a
 * non-empty `error` sentence is a refusal even without the flag, so the engine's
 * own words are not lost. An explicit `false` refuses as before, and a
 * non-boolean verdict is a malformed answer.
 */
function readReplyEnvelope(reply: unknown): DreamResult<DreamReplyEnvelope> {
  const record = asRecord(reply);
  if (record === null) return malformedReply("the reply is not an object");
  const success = record.success;
  if (success !== undefined && typeof success !== "boolean") {
    return malformedReply("the reply has an unreadable success flag");
  }
  const refusedByAnswer =
    success === false || (success === undefined && readString(record.error) !== null);
  return dreamOk({ record, success: !refusedByAnswer });
}

/** The engine answered with a failure rather than a value. */
function commandFailed(record: Record<string, unknown>): DreamResult<never> {
  return dreamFailure("command-failed", DREAM_COMMAND_FAILED_SENTENCE, readString(record.error));
}

/* ------------------------------------------------------------------------- */
/* Status decode                                                             */
/* ------------------------------------------------------------------------- */

/** Decode the running block: `null` when idle, otherwise every field required. */
function decodeRunningRun(value: unknown): DreamResult<DreamRunningRun | null> {
  if (value === null) return dreamOk(null);
  const record = asRecord(value);
  if (record === null) return malformedReply("the running block is not an object");
  const runId = readString(record.runId);
  if (runId === null) return malformedReply("the running block has no run id");
  const startedAt = readFiniteNumber(record.startedAt);
  if (startedAt === null) return malformedReply("the running block has no start time");
  const spentTokens = readTokenCount(record.spentTokens);
  if (spentTokens === null) return malformedReply("the running block has no spent tokens");
  const budgetTokens = readTokenCount(record.budgetTokens);
  if (budgetTokens === null) return malformedReply("the running block has no budget tokens");
  let tier: DreamTier | null;
  if (record.tier === null) {
    tier = null;
  } else {
    const member = readMember(record.tier, DREAM_TIERS);
    if (member === null) return malformedReply("the running block has an unknown tier");
    tier = member;
  }
  return dreamOk({ runId, startedAt, spentTokens, budgetTokens, tier });
}

/** Decode the last-run block: `null` when no run finished yet. */
function decodeLastRun(value: unknown): DreamResult<DreamLastRun | null> {
  if (value === null) return dreamOk(null);
  const record = asRecord(value);
  if (record === null) return malformedReply("the last-run block is not an object");
  const runId = readString(record.runId);
  if (runId === null) return malformedReply("the last-run block has no run id");
  const status = readMember(record.status, DREAM_RUN_STATUSES);
  if (status === null) return malformedReply("the last-run block has an unknown status");
  const triggerSource = readMember(record.triggerSource, DREAM_TRIGGER_SOURCES);
  if (triggerSource === null) {
    return malformedReply("the last-run block has an unknown trigger source");
  }
  const startedAt = readFiniteNumber(record.startedAt);
  if (startedAt === null) return malformedReply("the last-run block has no start time");
  let endedAt: number | null;
  if (record.endedAt === null) {
    endedAt = null;
  } else {
    const numeric = readFiniteNumber(record.endedAt);
    if (numeric === null) return malformedReply("the last-run block has no end time");
    endedAt = numeric;
  }
  return dreamOk({ runId, status, triggerSource, startedAt, endedAt });
}

/** Decode one status payload; a missing field is contract drift, not idle. */
function decodeStatusValue(value: unknown): DreamResult<DreamStatus> {
  const record = asRecord(value);
  if (record === null) return malformedReply("the reply carries no status");
  const enabled = record.enabled;
  if (typeof enabled !== "boolean") return malformedReply("the status has no enabled flag");

  if (record.running === undefined) return malformedReply("the status has no running block");
  const running = decodeRunningRun(record.running);
  if (!running.ok) return running;

  let nextEligibleAt: string | null;
  if (record.nextEligibleAt === null) {
    nextEligibleAt = null;
  } else {
    const iso = readString(record.nextEligibleAt);
    if (iso === null) return malformedReply("the status has no next eligible time");
    nextEligibleAt = iso;
  }

  if (record.lastRun === undefined) return malformedReply("the status has no last-run block");
  const lastRun = decodeLastRun(record.lastRun);
  if (!lastRun.ok) return lastRun;

  return dreamOk({ enabled, running: running.value, nextEligibleAt, lastRun: lastRun.value });
}

/**
 * Decode one status reply.
 *
 * A successful reply always carries the snapshot, so `null` or a partial block
 * is a malformed reply rather than an empty reading.
 *
 * @param reply the decoded reply frame
 * @returns the status, or the failure that prevented one
 */
export function decodeDreamStatusReply(reply: unknown): DreamResult<DreamStatus> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  if (!envelope.value.success) return commandFailed(envelope.value.record);
  return decodeStatusValue(envelope.value.record.status);
}

/* ------------------------------------------------------------------------- */
/* Run decode                                                                */
/* ------------------------------------------------------------------------- */

/** The receipt a started run produces. */
export interface DreamRunReceipt {
  /** The engine's run id, or `null` when it started the run without one. */
  readonly runId: string | null;
}

/**
 * Decode one run reply.
 *
 * The three arms stay apart on purpose:
 *
 * - `success: false` - the engine failed; no value, and no claim about a run.
 * - `success: true, started: false` - the launcher declined. This is **not** a
 *   successful start: it is a `refused` failure carrying the engine's reason.
 * - `success: true, started: true` - a run exists; `runId` may be absent.
 *
 * @param reply the decoded reply frame
 * @returns the receipt for a started run, or the failure that prevented one
 */
export function decodeDreamRunReply(reply: unknown): DreamResult<DreamRunReceipt> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  const { record, success } = envelope.value;
  if (!success) return commandFailed(record);
  const started = record.started;
  if (typeof started !== "boolean") return malformedReply("the reply has no started flag");
  if (!started) {
    return dreamFailure("refused", DREAM_REFUSED_SENTENCE, readString(record.reason));
  }
  if (record.runId === undefined) return dreamOk({ runId: null });
  const runId = readString(record.runId);
  if (runId === null) return malformedReply("the run id is not a string");
  return dreamOk({ runId });
}

/* ------------------------------------------------------------------------- */
/* Settings decode                                                           */
/* ------------------------------------------------------------------------- */

/** Decode one idle-window list; the clock syntax itself is checked on write. */
function decodeIdleWindows(value: unknown): DreamResult<readonly DreamIdleWindow[]> {
  if (!Array.isArray(value)) return malformedReply("the idle windows are not a list");
  const windows: DreamIdleWindow[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (record === null) return malformedReply("an idle window is not an object");
    const start = readString(record.start);
    const end = readString(record.end);
    if (start === null || end === null) {
      return malformedReply("an idle window has no usable bounds");
    }
    windows.push({ start, end });
  }
  return dreamOk(windows);
}

/** Decode the four tier switches; the engine always sends all four. */
function decodeTierSwitches(value: unknown): DreamResult<Readonly<Record<DreamTier, boolean>>> {
  const record = asRecord(value);
  if (record === null) return malformedReply("the tier switches are not an object");
  const tiers = {} as Record<DreamTier, boolean>;
  for (const tier of DREAM_TIERS) {
    const entry = record[tier];
    if (typeof entry !== "boolean") {
      return malformedReply(`the tier switch "${tier}" is not a boolean`);
    }
    tiers[tier] = entry;
  }
  return dreamOk(tiers);
}

/** Decode one settings payload. */
function decodeSettingsValue(value: unknown): DreamResult<DreamSettings> {
  const record = asRecord(value);
  if (record === null) return malformedReply("the reply carries no settings");
  const agentId = readString(record.agent_id);
  if (agentId === null) return malformedReply("the settings have no agent id");
  if (typeof record.enabled !== "boolean") {
    return malformedReply("the settings have no enabled flag");
  }
  const permissionMode = readMember(record.permissionMode, DREAM_PERMISSION_TIERS);
  if (permissionMode === null) {
    return malformedReply("the settings have an unknown permission tier");
  }
  const idleWindows = decodeIdleWindows(record.idleWindows);
  if (!idleWindows.ok) return idleWindows;
  const silenceMinutes = readFiniteNumber(record.silenceMinutes);
  if (silenceMinutes === null) return malformedReply("the settings have no silence minutes");
  const pressureThreshold = readFiniteNumber(record.pressureThreshold);
  if (pressureThreshold === null) {
    return malformedReply("the settings have no pressure threshold");
  }
  const budgetFactor = readFiniteNumber(record.budgetFactor);
  if (budgetFactor === null) return malformedReply("the settings have no budget factor");
  const maxPerRun = readFiniteNumber(record.maxPerRun);
  if (maxPerRun === null) return malformedReply("the settings have no per-run cap");

  let maxPerDay: number | null;
  if (record.maxPerDay === null) {
    maxPerDay = null;
  } else {
    const numeric = readFiniteNumber(record.maxPerDay);
    if (numeric === null) return malformedReply("the settings have no daily cap");
    maxPerDay = numeric;
  }

  let timeLimitMinutes: number | null;
  if (record.timeLimitMinutes === null) {
    timeLimitMinutes = null;
  } else {
    const numeric = readFiniteNumber(record.timeLimitMinutes);
    if (numeric === null) return malformedReply("the settings have no time limit");
    timeLimitMinutes = numeric;
  }

  const tiers = decodeTierSwitches(record.tiers);
  if (!tiers.ok) return tiers;
  if (typeof record.autoTrigger !== "boolean") {
    return malformedReply("the settings have no auto-trigger flag");
  }
  const overBudgetApprovals = readFiniteNumber(record.overBudgetApprovals);
  if (overBudgetApprovals === null) {
    return malformedReply("the settings have no over-budget allowance");
  }

  return dreamOk({
    agentId,
    enabled: record.enabled,
    permissionMode,
    idleWindows: idleWindows.value,
    silenceMinutes,
    pressureThreshold,
    budgetFactor,
    maxPerRun,
    maxPerDay,
    timeLimitMinutes,
    tiers: tiers.value,
    autoTrigger: record.autoTrigger,
    overBudgetApprovals,
  });
}

/**
 * Decode one settings reply, from a read or from a write.
 *
 * Both requests answer with the full resolved snapshot, so a write's answer is
 * also the reading to draw; a caller still re-reads when it needs to know the
 * engine stored what it sent rather than what the request asked for.
 *
 * @param reply the decoded reply frame
 * @returns the resolved settings, or the failure that prevented one
 */
export function decodeDreamSettingsReply(reply: unknown): DreamResult<DreamSettings> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  if (!envelope.value.success) return commandFailed(envelope.value.record);
  return decodeSettingsValue(envelope.value.record.settings);
}

/* ------------------------------------------------------------------------- */
/* Notes decode                                                              */
/* ------------------------------------------------------------------------- */

/** Decode one stored note; every field the queue writes is required. */
function decodeNote(value: unknown): DreamResult<DreamNote> {
  const record = asRecord(value);
  if (record === null) return malformedReply("a queued note is not an object");
  if (record.version !== 1) return malformedReply("a queued note has an unknown version");
  const id = readString(record.id);
  if (id === null) return malformedReply("a queued note has no id");
  const createdAt = readFiniteNumber(record.createdAt);
  if (createdAt === null) return malformedReply("a queued note has no creation time");
  const author = readMember(record.author, DREAM_NOTE_AUTHORS);
  if (author === null) return malformedReply("a queued note has an unknown author");
  const text = readString(record.text);
  if (text === null) return malformedReply("a queued note has no text");
  const sourceRecord = asRecord(record.source);
  if (sourceRecord === null) return malformedReply("a queued note has no source block");

  let conversationId: string | undefined;
  if (sourceRecord.conversationId !== undefined) {
    const parsed = readString(sourceRecord.conversationId);
    if (parsed === null) {
      return malformedReply("a queued note has an unusable source conversation");
    }
    conversationId = parsed;
  }

  let claimedByRunId: string | undefined;
  if (record.claimedByRunId !== undefined) {
    const parsed = readString(record.claimedByRunId);
    if (parsed === null) return malformedReply("a queued note has an unusable claiming run");
    claimedByRunId = parsed;
  }

  let claimedAt: number | undefined;
  if (record.claimedAt !== undefined) {
    const parsed = readFiniteNumber(record.claimedAt);
    if (parsed === null) return malformedReply("a queued note has an unusable claim time");
    claimedAt = parsed;
  }

  let lastAttemptRunId: string | undefined;
  if (record.lastAttemptRunId !== undefined) {
    const parsed = readString(record.lastAttemptRunId);
    if (parsed === null) return malformedReply("a queued note has an unusable attempt run");
    lastAttemptRunId = parsed;
  }

  let lastOutcome: DreamNoteOutcome | undefined;
  if (record.lastOutcome !== undefined) {
    const parsed = readMember(record.lastOutcome, DREAM_NOTE_OUTCOMES);
    if (parsed === null) return malformedReply("a queued note has an unknown outcome");
    lastOutcome = parsed;
  }

  return dreamOk({
    version: 1,
    id,
    createdAt,
    author,
    text,
    source: conversationId === undefined ? {} : { conversationId },
    ...(claimedByRunId === undefined ? {} : { claimedByRunId }),
    ...(claimedAt === undefined ? {} : { claimedAt }),
    ...(lastAttemptRunId === undefined ? {} : { lastAttemptRunId }),
    ...(lastOutcome === undefined ? {} : { lastOutcome }),
  });
}

/**
 * Decode one append reply.
 *
 * A reply the engine answered with a failure is a `refused` failure here: the
 * queue's own rules (empty, over-long, full) are answered exactly that way, and
 * notes have no separate "declined" channel. Either way the note was not saved,
 * and `engineText` carries the sentence to show.
 *
 * @param reply the decoded reply frame
 * @returns the queued note, or the failure that prevented one
 */
export function decodeDreamNoteAppendReply(reply: unknown): DreamResult<DreamNote> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  const { record, success } = envelope.value;
  if (!success) return dreamFailure("refused", DREAM_REFUSED_SENTENCE, readString(record.error));
  if (record.note === null || record.note === undefined) {
    return malformedReply("a successful append carries no note");
  }
  return decodeNote(record.note);
}

/**
 * Decode one queue reply; the list is oldest first and may be empty.
 *
 * A note that does not decode is contract drift, not an empty queue: the queue
 * already skips corrupt lines, so everything it sends is a note it accepted.
 *
 * @param reply the decoded reply frame
 * @returns the queue, or the failure that prevented one
 */
export function decodeDreamNotesListReply(reply: unknown): DreamResult<readonly DreamNote[]> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  if (!envelope.value.success) return commandFailed(envelope.value.record);
  const notes = envelope.value.record.notes;
  if (!Array.isArray(notes)) return malformedReply("the reply has no note list");
  const decoded: DreamNote[] = [];
  for (const entry of notes) {
    const note = decodeNote(entry);
    if (!note.ok) return note;
    decoded.push(note.value);
  }
  return dreamOk(decoded);
}

/**
 * Decode one remove reply.
 *
 * `deleted: false` is a value, not an error: the queue holds no note with that
 * id (or the rewrite did not land, which the queue answers the same way). A
 * caller re-reads the queue before telling anyone the note is gone.
 *
 * @param reply the decoded reply frame
 * @returns whether the queue removed the note, or the failure that prevented it
 */
export function decodeDreamNoteRemoveReply(
  reply: unknown,
): DreamResult<{ readonly deleted: boolean }> {
  const envelope = readReplyEnvelope(reply);
  if (!envelope.ok) return envelope;
  if (!envelope.value.success) return commandFailed(envelope.value.record);
  const deleted = envelope.value.record.deleted;
  if (typeof deleted !== "boolean") return malformedReply("the reply has no deleted flag");
  return dreamOk({ deleted });
}
