/**
 * The session settings actions both shells run, and the receipt rule they share.
 *
 * ## Why this module exists
 *
 * A settings page changes three things for one `(agent, conversation)` pair - the
 * permission tier, the effective working directory and the toolset preference -
 * and draws a fourth, the permission rules, read only. None of the three writes
 * is a request/reply pair: `device.setState` answers nothing at all, and
 * `toolset.update` answers about the request rather than about the state that is
 * now in effect. The only fact that turns a click into something a page may draw
 * is a device status frame for the same runtime scope, received after this module
 * asked the engine to re-state that scope.
 *
 * Two rules follow, and they are the whole point of this module:
 *
 * - **The binding is the request's `runtime`, never the body.** The engine lets
 *   a body carry its own `agent_id` / `conversation_id` and prefers them over the
 *   scope, so a write that filled them in from anywhere but the caller's pair
 *   could land on another conversation. The body here carries only the value.
 * - **A write is answered only by a frame received after the reread was asked
 *   for**, naming the same pair and connection generation. Frames from another
 *   conversation, from before a rebind, or already travelling when the write was
 *   dispatched are dropped; with none, the outcome is "unconfirmed", and a frame
 *   that happens to carry the requested value is not proof this command produced
 *   it.
 *
 * ## Why the reread boundary, and not a watermark
 *
 * Neither the setter nor the replayed status carries a request id: the setter is
 * fire-and-forget, and `sync` answers with an empty ack whose only useful property
 * is being written *after* the forced replay. A sequence watermark would not help
 * - any later frame is newer, including another surface's, so "newer than my last
 * frame" admits exactly the frame this module must not treat as a receipt. What
 * the wire does afford is that boundary: the last status delivered before the reply
 * is the replay, because the engine emits it before writing the ack and both travel
 * in order. Frames received before the request are dropped and the latest one after
 * it is the answer - a re-read of the engine's state, not proof of causality.
 *
 * ## The permission tier: writable only where the engine says it is
 *
 * The status carries `permission_mode_locked`, and that field - not this module -
 * decides whether a tier may change. `unlocked` permits the write; `locked`
 * refuses it before anything is sent; an engine that predates the field, or a
 * frame whose field is not a boolean, is treated exactly like `locked`. The lock
 * is read live on every attempt, so a run that pinned the tier after the page drew
 * its last reading cannot be written through a stale control.
 *
 * A run that has nobody to answer an approval pins a tier for its own lifetime and
 * says so through that same lock. That is why a change is never inferred from a
 * reading that merely equals the requested tier: equality without an unlocked
 * status is not evidence that the reader's choice took effect, and the pinned tier
 * is drawn as pinned rather than adopted. The rules themselves have no write here
 * at all: they are decided by approvals, and this surface only reads them.
 *
 * ## What it reuses
 *
 * The decode is `decodeDeviceStatus`, which already refuses a frame that names
 * another scope and stamps the caller's generation. This module adds the
 * sequence - subscribe, write, ask for a replay, take the latest reading received
 * since that request - and projects the reading onto the flat shape a page draws.
 * It keeps no cache, so two surfaces cannot disagree about one scope by holding
 * different memories: every call asks the engine.
 *
 * ## Bounded by construction
 *
 * Every request carries its capability family's ceiling from the timeout table
 * instead of inheriting whatever the caller's channel was configured with, and
 * the wait for a replay is bounded by {@link SESSION_SETTINGS_SETTLE_MS}. An
 * action that confirmed nothing still answers; a page left waiting is worse than
 * an honest "unconfirmed".
 *
 * ## What the settle window is and is not
 *
 * A reading already delivered when the reply arrives is the answer, and the window
 * is never spent. It only covers local delivery trailing the reply; its expiry
 * means "nothing eligible matched", never "the engine agreed".
 */

import type { CapabilityInput, CapabilityName } from "@haruyuki/protocol";

import { asRecord, readSeq } from "../../merge/envelope.js";
import type { MergerChange } from "../../merge/types.js";
import { asPermissionMode } from "../permission-mode";
import type { PermissionMode } from "../permission-mode";
import type { EngineClientError, EngineClientErrorCode } from "./errors";
import { readingOf } from "./session-settings-reading.js";
import type {
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionReadRequest,
  SessionSettingsReading,
  SessionSettingsScope,
  SessionSettingsStatus,
  SessionToolsetWriteRequest,
} from "./session-settings-reading.js";
import { createStatusWaiter, generationMoved, sendStatusRead } from "./settings-status-read.js";
import { DEVICE_SETTINGS_MAX_PATH_CHARS, TOOLSET_PREFERENCES } from "./settings-device-status.js";
import type {
  PermissionModeLockReading,
  ToolsetCatalog,
  ToolsetPreference,
} from "./settings-device-status.js";
import { defaultTimeoutMs } from "./timeouts";
import type { CommandRequest, CommandResult, RuntimeScope } from "./types";

/**
 * The reading shapes, re-exported so a caller has one module for the surface.
 *
 * They are defined beside the projection that produces them; exporting them here
 * keeps the public surface of this module unchanged while the file stays within
 * the size a reviewer can hold.
 */
export type {
  SessionCwdWriteRequest,
  SessionModeWriteRequest,
  SessionPermissionModeLock,
  SessionReadRequest,
  SessionRuleList,
  SessionSettingsReading,
  SessionSettingsScope,
  SessionSettingsStatus,
  SessionToolsetChoice,
  SessionToolsetList,
  SessionToolsetWriteRequest,
} from "./session-settings-reading.js";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The replay switch: it makes the engine emit a scope-matched status first. */
const CONVERSATION_SYNC = "conversation.sync" satisfies CapabilityName;

/** The one-way setter; it answers nothing, which is the reason for all of this. */
const DEVICE_SET_STATE = "device.setState" satisfies CapabilityName;

/** The toolset preference write; it answers about itself, not about the effect. */
const TOOLSET_UPDATE = "toolset.update" satisfies CapabilityName;

/**
 * How long a wait looks for a replay that has not arrived yet.
 *
 * The status is emitted before the reply, so the frame is normally already on its
 * way; the window only covers local delivery, and stays short enough that an
 * unconfirmed action still answers promptly.
 */
export const SESSION_SETTINGS_SETTLE_MS = 1_000;

/**
 * Longest `agent_id` / `conversation_id` this module will put on a request.
 *
 * Ids are opaque to this build; the bound exists so a hostile or truncated value
 * cannot be forwarded, not because the engine publishes a length.
 */
export const SESSION_SETTINGS_MAX_ID_CHARS = 256;

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/** Which step of one action produced nothing. */
export type SessionSettingsPhase =
  /** The authoritative state could not be read. */
  | "read"
  /** The engine refused the write, or the value was refused before sending. */
  | "save"
  /** The write was sent and no authoritative reading confirmed it. */
  | "effect";

/**
 * This module's own refusals plus its reading of the engine's.
 *
 * The engine's codes are mapped onto this set by
 * {@link ENGINE_FAILURE_CODES} rather than passed through, so a caller branches
 * on one closed union and a new engine code is a compile error here instead of a
 * code a page silently falls through.
 */
export const SESSION_SETTINGS_FAILURE_CODES = [
  /** The request named no usable `(agent, conversation)` pair or generation. */
  "invalid-scope",
  /** The requested directory was empty or over the path bound. */
  "invalid-cwd",
  /** The requested preference is not one this build's contract knows. */
  "invalid-preference",
  /** The requested permission mode is not one of the four the engine accepts. */
  "invalid-mode",
  /** The engine reported the tier as pinned, so nothing was sent. */
  "mode-locked",
  /** The engine did not report a lock, so nothing was sent. */
  "mode-lock-unreported",
  /** The lock field was present but unreadable, so nothing was sent. */
  "mode-lock-unreadable",
  /** The engine's own post-write reading still names another mode. */
  "mode-refused",
  /** The engine reported no toolset catalogue, so nothing can be proved listed. */
  "toolset-catalogue-absent",
  /** The catalogue could not be read, so nothing can be proved listed. */
  "toolset-catalogue-unreadable",
  /** The engine listed a catalogue and this preference is not in it. */
  "toolset-not-offered",
  /** The request was written and no status frame matched the scope in time. */
  "no-status",
  /** The engine does not know the capability; nothing was sent. */
  "engine-unsupported",
  /** The connection refused the request; nothing readable came back. */
  "engine-unreachable",
  /** The channel's budget ran out. The write may or may not have landed. */
  "engine-timeout",
  /** The engine or the send path refused the request outright. */
  "engine-refused",
  /** An answer arrived that this build could not read. */
  "engine-unreadable",
] as const;

/** One closed branch key for a failed action. */
export type SessionSettingsFailureCode = (typeof SESSION_SETTINGS_FAILURE_CODES)[number];

/**
 * One failed action, attributed to the step that failed.
 *
 * `detail` is the engine's own sentence when it gave one - already redacted by
 * the layer that classified it - and `null` when nobody said anything. It is for
 * a reader, never for control flow: branch on `phase` and `code`.
 */
export interface SessionSettingsFailure {
  /** The step that failed, so a surface can say what to do next. */
  readonly phase: SessionSettingsPhase;
  /** The stable classification. */
  readonly code: SessionSettingsFailureCode;
  /** The engine's sentence, or `null` when it named none. */
  readonly detail: string | null;
}

/** The outcome of one action: a value, or the step that produced nothing. */
export type SessionSettingsSettled<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: SessionSettingsFailure };

/* ------------------------------------------------------------------------- */
/* Ports                                                                     */
/* ------------------------------------------------------------------------- */

/** The merged changes this module listens to; the shell's own merger fits. */
export interface SessionSettingsChanges {
  /** Subscribe from now on; the returned function is idempotent. */
  subscribe(callback: (change: MergerChange) => void): () => void;
}

/**
 * Timers for the settle window, so a test does not have to sleep.
 *
 * Same shape as `setTimeout`/`clearTimeout`, with the handle opaque: the only
 * thing this module does with it is give it back.
 */
export interface SessionSettingsTimers {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/**
 * What the actions need from their owner.
 *
 * `send` is the frozen `Channel`'s own `send`, so a host passes
 * `(request) => channel.send(request)` for the channel bound to the pair. This is
 * a structural port on purpose: the module is testable without a socket, and it
 * never touches a channel's lifecycle.
 */
export interface SessionSettingsPorts {
  /** Send one request on the channel bound to the request's scope. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
  /** The merged changes, in receive order. */
  readonly changes: SessionSettingsChanges;
  /**
   * The host's current connection generation, when it can name one.
   *
   * A status read retries the pre-ready `NOT_CONNECTED` (exact detail only, so
   * an in-flight close is never replayed); this accessor is
   * what stops that retry from re-entering a newly attached host after a
   * rebind. A host that never changes connections may omit it.
   */
  readonly generation?: () => number;
  /** Timers for the settle window; the process timers apply when omitted. */
  readonly timers?: SessionSettingsTimers;
}

/** The four actions a settings surface mounts. */
export interface SessionSettingsActions {
  /** Read the authoritative settings for one pair. */
  readonly readSession: (
    request: SessionReadRequest,
  ) => Promise<SessionSettingsSettled<SessionSettingsReading>>;
  /** Change the effective working directory and answer with the re-read state. */
  readonly writeCwd: (
    request: SessionCwdWriteRequest,
  ) => Promise<SessionSettingsSettled<SessionSettingsReading>>;
  /** Change the toolset preference and answer with the re-read state. */
  readonly writeToolset: (
    request: SessionToolsetWriteRequest,
  ) => Promise<SessionSettingsSettled<SessionSettingsReading>>;
  /**
   * Change the permission tier, and answer only with a re-read that agrees.
   *
   * Refused without sending when the engine reports the tier pinned, when the
   * lock is not reported at all, or when the requested tier is not one the engine
   * accepts. When it does send, success is the engine's own later status naming
   * the requested tier for this scope, in this generation - never the request.
   */
  readonly writePermissionMode: (
    request: SessionModeWriteRequest,
  ) => Promise<SessionSettingsSettled<SessionSettingsReading>>;
}

/* ------------------------------------------------------------------------- */
/* Small readers                                                             */
/* ------------------------------------------------------------------------- */

/** A non-empty string of at most `max` characters, or `null`. */
function boundedText(value: unknown, max: number): string | null {
  return typeof value === "string" && value !== "" && value.length <= max ? value : null;
}

/** A validated pair plus generation; the only shape a request may be built from. */
interface BoundTarget {
  /** The pair in wire spelling, for the request's `runtime`. */
  readonly scope: RuntimeScope;
  /** The same pair in the page's spelling, for the reading it is handed. */
  readonly pair: SessionSettingsScope;
  readonly generation: number;
}

/**
 * Read the target out of a request that crossed a seam.
 *
 * The request arrives from a page, which in both shells is another process, so
 * this treats it as data: every field is re-read, a proxy that throws costs the
 * action rather than the process, and an empty id is refused instead of being
 * forwarded as "the default conversation".
 *
 * @param request the value the caller passed
 * @returns the pair in wire spelling, or `null` when it cannot be used
 */
function boundTargetOf(request: unknown): BoundTarget | null {
  try {
    const record = asRecord(request);

    if (record === null) {
      return null;
    }

    const scope = asRecord(record["scope"]);

    if (scope === null) {
      return null;
    }

    const agentId = boundedText(scope["agentId"], SESSION_SETTINGS_MAX_ID_CHARS);
    const conversationId = boundedText(scope["conversationId"], SESSION_SETTINGS_MAX_ID_CHARS);
    const generation = readSeq(record["generation"]);

    if (agentId === null || conversationId === null || generation === null) {
      return null;
    }

    return {
      scope: { agent_id: agentId, conversation_id: conversationId },
      pair: { agentId, conversationId },
      generation,
    };
  } catch {
    return null;
  }
}

/**
 * Read the directory out of a write that crossed a seam.
 *
 * Blank is refused because the engine would read it as "no change" or repair it
 * silently, and both outcomes look like a confirmation without one. The value is
 * otherwise sent verbatim: a path can legitimately contain characters a trim
 * would remove, and resolving it is the engine's job, not this module's.
 *
 * @param request the value the caller passed
 * @returns the directory, or `null` when it cannot be sent
 */
function cwdOf(request: unknown): string | null {
  try {
    const record = asRecord(request);
    const value = record === null ? null : record["cwd"];

    if (
      typeof value !== "string" ||
      value.trim() === "" ||
      value.length > DEVICE_SETTINGS_MAX_PATH_CHARS
    ) {
      return null;
    }

    return value;
  } catch {
    return null;
  }
}

/** The preference one of the contract's ids spells, or `null` for anything else. */
function knownPreference(value: unknown): ToolsetPreference | null {
  if (typeof value !== "string") {
    return null;
  }

  for (const candidate of TOOLSET_PREFERENCES) {
    if (candidate === value) {
      return candidate;
    }
  }

  return null;
}

/** Read the preference out of a write that crossed a seam. */
function preferenceOf(request: unknown): ToolsetPreference | null {
  try {
    const record = asRecord(request);

    return record === null ? null : knownPreference(record["preference"]);
  } catch {
    return null;
  }
}

/**
 * Read the tier out of a write that crossed a seam.
 *
 * Only the four the engine accepts pass: the engine answers a mode it does not
 * know with a `loop_error` and leaves the tier alone, so sending one would be a
 * request nobody could confirm.
 *
 * @param request the value the caller passed
 * @returns the tier, or `null` when it cannot be sent
 */
function modeOf(request: unknown): PermissionMode | null {
  try {
    const record = asRecord(request);

    return record === null ? null : asPermissionMode(record["mode"]);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Requests                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * The replay body, typed against the capability row.
 *
 * `force_device_status` is the one switch this path needs: it makes the engine
 * emit a scope-matched status before the reply, which is the only confirmation
 * an untracked write has. The recovery switches on the same wire belong to other
 * paths and are deliberately not sent.
 */
const SYNC_BODY: CapabilityInput<"conversation.sync"> = { force_device_status: true };

/**
 * The state fields the engine reads.
 *
 * The capability row names the fields flat; the frame the engine validates reads
 * them under `payload` (`candidate.payload.mode`, `candidate.payload.cwd`), so
 * the request nests them. No id is ever put here: the engine prefers a body's
 * `agent_id` / `conversation_id` over the runtime scope, and a body that could
 * name another conversation would not be bound to the one that asked.
 */
type DeviceStateFields = CapabilityInput<"device.setState">;

/** The one request that makes the engine replay this scope's device status. */
function syncRequest(scope: RuntimeScope): CommandRequest {
  return {
    capability: CONVERSATION_SYNC,
    body: { ...SYNC_BODY },
    runtime: scope,
    timeoutMs: defaultTimeoutMs(CONVERSATION_SYNC),
  };
}

/** The one-way directory change for `scope`. */
function cwdRequest(scope: RuntimeScope, cwd: string): CommandRequest {
  const fields: DeviceStateFields = { cwd };

  return {
    capability: DEVICE_SET_STATE,
    body: { payload: fields },
    runtime: scope,
    timeoutMs: defaultTimeoutMs(DEVICE_SET_STATE),
  };
}

/** The toolset preference change for `scope`. */
function toolsetRequest(scope: RuntimeScope, preference: ToolsetPreference): CommandRequest {
  const body: CapabilityInput<"toolset.update"> = { toolset_preference: preference };

  return {
    capability: TOOLSET_UPDATE,
    body: { ...body },
    runtime: scope,
    timeoutMs: defaultTimeoutMs(TOOLSET_UPDATE),
  };
}

/**
 * The permission-tier change for `scope`.
 *
 * The same untracked setter as the directory: `payload.mode` is what the engine
 * reads, and the scope is the request's `runtime`, never the body. A locked tier
 * is refused before this is built, so a request that reaches the wire is always
 * one the engine had just said it would take - and if it changed its mind in
 * between, the authoritative reading is what says so.
 *
 * @param scope the pair to change
 * @param mode one of the four tiers the engine accepts
 * @returns the request
 */
function modeRequest(scope: RuntimeScope, mode: PermissionMode): CommandRequest {
  const fields: DeviceStateFields = { mode };

  return {
    capability: DEVICE_SET_STATE,
    body: { payload: fields },
    runtime: scope,
    timeoutMs: defaultTimeoutMs(DEVICE_SET_STATE),
  };
}

/** The process timers, used when a caller injects none. */
const SYSTEM_TIMERS: SessionSettingsTimers = {
  setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>);
  },
};

/**
 * The detail for a request whose connection generation moved before it finished.
 *
 * The phase still says whether a write may have landed; the detail says why no
 * confirmation exists. It is not a new failure code: the code set is the frozen
 * action surface, and a rebind is a kind of "this engine is no longer the one
 * being asked" rather than a fourth kind of refusal.
 */
const STALE_DETAIL = "the connection changed before this request completed";

/* ------------------------------------------------------------------------- */
/* Receipts                                                                  */
/* ------------------------------------------------------------------------- */

/** A failure no caller should ever unwrap as a value. */
function refused<T>(
  phase: SessionSettingsPhase,
  code: SessionSettingsFailureCode,
  detail: string | null,
): SessionSettingsSettled<T> {
  return { ok: false, failure: { phase, code, detail } };
}

/**
 * How each engine client code reads as a settings failure.
 *
 * A total map rather than a default arm: a new `EngineClientErrorCode` is a
 * compile error here, which is the only way this table stays honest without a
 * test enumerating the union.
 */
const ENGINE_FAILURE_CODES = {
  TIMEOUT: "engine-timeout",
  UNKNOWN_COMMAND: "engine-unsupported",
  REJECTED: "engine-refused",
  NOT_CONNECTED: "engine-unreachable",
  SEND_FAILED: "engine-refused",
  MALFORMED_RESPONSE: "engine-unreadable",
  AUTH_FAILED: "engine-unreachable",
} as const satisfies Record<EngineClientErrorCode, SessionSettingsFailureCode>;

/**
 * Translate one failed request.
 *
 * The engine's own sentence travels as `detail` when it wrote one, so a reader
 * sees what it said instead of a classification standing in for it.
 *
 * @param phase the step that failed
 * @param error the classified failure
 * @returns the action failure
 */
function engineFailure<T>(
  phase: SessionSettingsPhase,
  error: EngineClientError,
): SessionSettingsSettled<T> {
  return refused(phase, ENGINE_FAILURE_CODES[error.code], error.engineText ?? null);
}

/**
 * Ask for a replay and take the latest reading it produced.
 *
 * The reply is required as well as the reading. A status with no reply could be
 * traffic this request did not cause, and a read is a question, so the answer
 * needs both halves: the engine said it replayed, and this process saw the frame.
 * The reply's content is never read: a request-level ack says the command was
 * received, not what the state is.
 *
 * The waiter starts counting when the replay is requested, so a frame that was
 * already in flight before this read cannot become its answer.
 *
 * A retry after a pre-ready `NOT_CONNECTED` is bounded by
 * {@link sendStatusRead}; the generation is asked again after the answer and
 * after the wait, so a rebind during either window is a refusal rather than a
 * reading stamped with a connection that is gone.
 *
 * @param ports the sender and change stream
 * @param timers the deadline's timers
 * @param target the pair and generation the reading must match
 * @returns the matched reading, or the step that produced none
 */
async function requestStatus(
  ports: SessionSettingsPorts,
  timers: SessionSettingsTimers,
  target: BoundTarget,
): Promise<SessionSettingsSettled<SessionSettingsStatus>> {
  const waiter = createStatusWaiter({
    changes: ports.changes,
    scope: target.scope,
    generation: target.generation,
    timers,
  });

  try {
    const sent = await sendStatusRead({
      send: () => ports.send(syncRequest(target.scope)),
      waiter,
      timers,
      generation: target.generation,
      ...(ports.generation === undefined ? {} : { currentGeneration: ports.generation }),
    });

    if (sent.kind === "stale" || generationMoved(ports.generation, target.generation)) {
      return refused("read", "engine-unreachable", STALE_DETAIL);
    }

    if (!sent.reply.ok) {
      return engineFailure("read", sent.reply.error);
    }

    const reading = await waiter.wait(SESSION_SETTINGS_SETTLE_MS);

    // The answer belongs to the connection that was asked, not to whatever host
    // is current after the wait: a rebind during the settle window is a refusal,
    // never a reading stamped with the old generation.
    if (generationMoved(ports.generation, target.generation)) {
      return refused("read", "engine-unreachable", STALE_DETAIL);
    }

    return reading === null ? refused("read", "no-status", null) : { ok: true, value: reading };
  } finally {
    waiter.close();
  }
}

/**
 * Write one value, then re-read the state it names.
 *
 * The waiter subscribes before the write but counts only from each forced replay
 * request: every answer was received after this write was dispatched *and* after
 * the engine was asked to re-state the session.
 * Frames that were already travelling are dropped, which is what keeps an
 * unrelated same-scope change from becoming this write's receipt.
 *
 * It is the engine's authoritative state for this pair, observed after the command
 * and the replay - not proof the command caused it: with no request id on either
 * frame, a value equal to the request is a state that agrees, not an obedience.
 *
 * A refused write is a save failure - nothing was applied. A write the engine took
 * with no eligible status, or whose reread failed, is an *effect* failure: it may
 * have landed, and a failed reread is never upgraded to a confirmation.
 *
 * @param ports the sender and change stream
 * @param timers the deadline's timers
 * @param target the pair and generation the write is bound to
 * @param write the one request that carries the value
 * @returns the matched reading, or the step that produced none
 */
async function writeAndConfirm(
  ports: SessionSettingsPorts,
  timers: SessionSettingsTimers,
  target: BoundTarget,
  write: CommandRequest,
): Promise<SessionSettingsSettled<SessionSettingsStatus>> {
  const waiter = createStatusWaiter({
    changes: ports.changes,
    scope: target.scope,
    generation: target.generation,
    timers,
  });

  try {
    // The write itself is sent once and never retried. Checking the generation
    // first keeps a mutation from writing to a host that replaced the one the
    // page stamped; the readback below has no such freedom either.
    if (generationMoved(ports.generation, target.generation)) {
      return refused("save", "engine-unreachable", STALE_DETAIL);
    }

    const sent = await ports.send(write);

    if (!sent.ok) {
      return engineFailure("save", sent.error);
    }

    const read = await sendStatusRead({
      send: () => ports.send(syncRequest(target.scope)),
      waiter,
      timers,
      generation: target.generation,
      ...(ports.generation === undefined ? {} : { currentGeneration: ports.generation }),
    });

    if (read.kind === "stale" || generationMoved(ports.generation, target.generation)) {
      return refused("effect", "engine-unreachable", STALE_DETAIL);
    }

    // An error from the reread is never a receipt, even with an eligible frame in
    // hand: without the ack this module cannot say the re-read happened.
    if (!read.reply.ok) {
      return engineFailure("effect", read.reply.error);
    }

    const reading = await waiter.wait(SESSION_SETTINGS_SETTLE_MS);

    // The write may have landed on the connection that was asked; it is never
    // confirmed by a reading from the connection that replaced it.
    if (generationMoved(ports.generation, target.generation)) {
      return refused("effect", "engine-unreachable", STALE_DETAIL);
    }

    return reading === null ? refused("effect", "no-status", null) : { ok: true, value: reading };
  } finally {
    waiter.close();
  }
}

/**
 * Why this preference cannot be written, or `null` when it can.
 *
 * The engine drops a preference it does not list without answering at all, so
 * "offered" has to be proved against a catalogue read live. A catalogue that is
 * absent or unreadable proves nothing and is a read failure; a catalogue that is
 * readable and lacks the id is a save failure, because the value cannot be
 * honoured whichever way the engine would react.
 *
 * @param catalogue the catalogue from the reading taken before the write
 * @param preference the id the caller chose
 * @returns the refusal, or `null` when the write may proceed
 */
function listingRefusal(
  catalogue: ToolsetCatalog,
  preference: ToolsetPreference,
): SessionSettingsSettled<never> | null {
  switch (catalogue.state) {
    case "absent":
      return refused("read", "toolset-catalogue-absent", null);
    case "invalid":
    case "oversized":
      return refused("read", "toolset-catalogue-unreadable", null);
    case "empty":
      return refused("save", "toolset-not-offered", null);
    case "listed":
      return catalogue.toolsets.some((option) => option.id === preference)
        ? null
        : refused("save", "toolset-not-offered", null);
  }
}

/* ------------------------------------------------------------------------- */
/* The actions                                                               */
/* ------------------------------------------------------------------------- */

/**
 * Why the tier may not be written, or `null` when it may.
 *
 * Only the engine's own `unlocked` passes. Every other arm is a refusal with its
 * own code so the surface can say which fact it is up against - a pinned tier, an
 * engine that does not report one, or a lock this build could not read - instead
 * of a single vague "not editable".
 *
 * @param reading the lock from the live reading
 * @returns the refusal code, or `null` when a write may be sent
 */
function lockGate(reading: PermissionModeLockReading): SessionSettingsFailureCode | null {
  switch (reading.state) {
    case "unlocked":
      return null;
    case "locked":
      return "mode-locked";
    case "absent":
      return "mode-lock-unreported";
    case "invalid":
      return "mode-lock-unreadable";
  }
}

/**
 * Build the three settings actions over one host's ports.
 *
 * The returned object holds no state: no cached reading, no remembered scope, no
 * queue. Two surfaces asking about the same pair therefore cannot disagree by
 * holding different memories, and a rebind needs no invalidation - the caller
 * stamps a new generation and the old answers stop matching it.
 *
 * @param ports the host's sender, change stream and optional timers
 * @returns the actions a settings surface mounts
 */
export function createSessionSettings(ports: SessionSettingsPorts): SessionSettingsActions {
  const timers = ports.timers ?? SYSTEM_TIMERS;

  return {
    readSession: async (request) => {
      const target = boundTargetOf(request);

      if (target === null) {
        return refused("read", "invalid-scope", null);
      }

      const status = await requestStatus(ports, timers, target);

      return status.ok ? { ok: true, value: readingOf(target, status.value) } : status;
    },

    writeCwd: async (request) => {
      const target = boundTargetOf(request);

      if (target === null) {
        return refused("save", "invalid-scope", null);
      }

      const cwd = cwdOf(request);

      if (cwd === null) {
        return refused("save", "invalid-cwd", null);
      }

      const status = await writeAndConfirm(ports, timers, target, cwdRequest(target.scope, cwd));

      return status.ok ? { ok: true, value: readingOf(target, status.value) } : status;
    },

    writeToolset: async (request) => {
      const target = boundTargetOf(request);

      if (target === null) {
        return refused("save", "invalid-scope", null);
      }

      const preference = preferenceOf(request);

      if (preference === null) {
        return refused("save", "invalid-preference", null);
      }

      const current = await requestStatus(ports, timers, target);

      if (!current.ok) {
        return current;
      }

      const unoffered = listingRefusal(current.value.view.toolsets, preference);

      if (unoffered !== null) {
        return unoffered;
      }

      const status = await writeAndConfirm(
        ports,
        timers,
        target,
        toolsetRequest(target.scope, preference),
      );

      return status.ok ? { ok: true, value: readingOf(target, status.value) } : status;
    },

    writePermissionMode: async (request) => {
      const target = boundTargetOf(request);

      if (target === null) {
        return refused("save", "invalid-scope", null);
      }

      const mode = modeOf(request);

      if (mode === null) {
        return refused("save", "invalid-mode", null);
      }

      // The lock is read live, not remembered: a run can pin the tier between the
      // reading the page drew and this click, and a control built on a stale
      // "unlocked" would send a write the engine has already stopped accepting.
      const current = await requestStatus(ports, timers, target);

      if (!current.ok) {
        return current;
      }

      const locked = lockGate(current.value.view.permissionModeLock);

      if (locked !== null) {
        return refused("save", locked, null);
      }

      const status = await writeAndConfirm(ports, timers, target, modeRequest(target.scope, mode));

      if (!status.ok) {
        return status;
      }

      // The answer is the engine's own reread for this scope, in this generation,
      // taken after the replay was requested. Anything else is a refusal: a reading
      // that still carries the previous tier is the engine's answer that the mode
      // did not take - it pushes one on the refusal path too - and a reading that
      // now reports the tier pinned cannot be a confirmation of a change to it.
      // Neither is ever reported as success.
      const pinned = lockGate(status.value.view.permissionModeLock);

      if (pinned !== null) {
        return refused("save", pinned, null);
      }

      if (status.value.view.permissionMode !== mode) {
        return refused("save", "mode-refused", null);
      }

      return { ok: true, value: readingOf(target, status.value) };
    },
  };
}
