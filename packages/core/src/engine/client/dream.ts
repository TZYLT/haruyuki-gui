/**
 * The dream surface: validated requests, the injected link that carries them,
 * and the run's follow-up reading.
 *
 * ## What the engine offers, and why this module does not send by itself
 *
 * Dream is the engine's background run over an agent's own memory. The engine
 * answers seven requests for it: a status read, a manual run, a settings read,
 * a settings patch, and three queue operations (append one note, list the
 * queue, remove one note). Two of them - the settings read and the settings
 * patch - are capabilities in the contract this build ships
 * (`settings.getDream` and `settings.setDream`), so a caller may send them over
 * the command channel; the names and their request bodies live in
 * `./dream-capabilities`. The other five are local-only answers on the dream
 * route, which the engine does not offer as capabilities. This module therefore
 * stays a surface: it validates an input, builds a typed command, hands it to an
 * injected {@link DreamTransport}, and decodes whatever comes back. The port
 * owns everything the wire adds - the message name, the request id and the frame
 * - so no wire vocabulary is needed here, and a build with no dream link can
 * still use every decoder and validator.
 *
 * ## A refusal is not a success
 *
 * The run answer is the one place the engine distinguishes "asked and declined"
 * from "failed". A manual run the launcher refuses comes back as a *successful*
 * reply with `started: false` and a `reason` sentence (dream disabled, another
 * run holds the lock, a run is already live). Treating that as a started run is
 * the failure this module exists to prevent, so it decodes as a failure whose
 * reason is `refused` and whose `engineText` is the engine's sentence. Only a
 * reply that says `started: true` produces a value, and an engine-side exception
 * (`success: false`) is a different failure again (`command-failed`). See
 * `./dream-protocol` for the decode itself.
 *
 * ## Notes are refused, never truncated
 *
 * The queue accepts 1-2000 characters after trimming, at most 50 notes, and it
 * refuses anything else with a reason instead of shortening it. This module
 * repeats the length and emptiness rules before sending, so an over-long note
 * cannot be silently cut by a later layer, and it repeats the queue cap when the
 * caller passes the count it last read. Both checks are courtesies, not
 * authority: the engine re-checks its own queue, and two writers can overflow the
 * cap by one note. Removing a note answers `deleted: false` when the queue does
 * not hold that id - "already gone", not an error; it is also what a failed
 * rewrite answers, so a caller re-reads the queue before claiming the note is
 * gone.
 *
 * ## The per-run budget has no wire field yet
 *
 * The engine's run launcher accepts a one-run token override (its command line
 * has a budget flag), but the request shape the wire carries does not include
 * it. So a budget is modelled here as an optional, validated parameter and
 * forwarded only through a transport that declares it can carry one
 * ({@link DreamTransport.carriesRunBudget}). A valid budget offered to a
 * transport that cannot carry it is refused (`unsupported`) instead of being
 * dropped: a request that silently loses its budget would let a page claim a cap
 * the run never had. When the engine grows the field, a transport sets the flag
 * and nothing else in this module changes.
 *
 * ## A run answer is a receipt; the reading that follows is the state
 *
 * `started: true` says the launcher accepted the request. The status and the
 * queue that follow are a separate read, and they are the only facts a page may
 * draw. After a started run this module asks for both through injected
 * {@link DreamReadBack} hooks (defaulting to its own send-based reads) and
 * reports their failures beside the value instead of folding them into it: the
 * run really started even when the follow-up read did not land, and a page can
 * say "started, state not read" rather than invent one.
 *
 * ## What this module keeps out
 *
 * No cache, no timer, no connection state, no request-id minting, no wire name,
 * no capability registration. Every call is one question to the caller's link.
 */

import {
  DREAM_EMPTY_REPLY_SENTENCE,
  DREAM_PERMISSION_TIERS,
  DREAM_TIERS,
  asRecord,
  decodeDreamNoteAppendReply,
  decodeDreamNoteRemoveReply,
  decodeDreamNotesListReply,
  decodeDreamRunReply,
  decodeDreamSettingsReply,
  decodeDreamStatusReply,
  dreamFailure,
  dreamOk,
  isUsableDreamId,
  readMember,
  readString,
} from "./dream-protocol.js";
import type {
  DreamCommand,
  DreamFailure,
  DreamIdleWindow,
  DreamLink,
  DreamNote,
  DreamPermissionTier,
  DreamResult,
  DreamScope,
  DreamSettings,
  DreamSettingsLayer,
  DreamSettingsPatch,
  DreamStatus,
  DreamTier,
  DreamTransport,
  DreamRuntime,
} from "./dream-protocol.js";

/* ------------------------------------------------------------------------- */
/* Re-exported protocol surface                                              */
/* ------------------------------------------------------------------------- */

/**
 * The protocol module's vocabulary, re-exported so a caller has one entry point.
 *
 * The split exists because the decoder has one responsibility and this surface
 * has another; a shell should still import everything dream-related from here.
 */
export {
  DREAM_COMMAND_FAILED_SENTENCE,
  DREAM_EMPTY_REPLY_SENTENCE,
  DREAM_MAX_ID_CHARS,
  DREAM_NOTE_AUTHORS,
  DREAM_NOTE_OUTCOMES,
  DREAM_PERMISSION_TIERS,
  DREAM_REFUSED_SENTENCE,
  DREAM_RUN_STATUSES,
  DREAM_TIERS,
  DREAM_TRIGGER_SOURCES,
  decodeDreamNoteAppendReply,
  decodeDreamNoteRemoveReply,
  decodeDreamNotesListReply,
  decodeDreamRunReply,
  decodeDreamSettingsReply,
  decodeDreamStatusReply,
} from "./dream-protocol.js";

export type {
  DreamCommand,
  DreamFailure,
  DreamFailureReason,
  DreamIdleWindow,
  DreamLastRun,
  DreamLink,
  DreamNote,
  DreamNoteAuthor,
  DreamNoteOutcome,
  DreamNoteSource,
  DreamPermissionTier,
  DreamResult,
  DreamRunReceipt,
  DreamRunStatus,
  DreamRunningRun,
  DreamRuntime,
  DreamScope,
  DreamSettings,
  DreamSettingsLayer,
  DreamSettingsPatch,
  DreamStatus,
  DreamTier,
  DreamTransport,
  DreamTriggerSource,
} from "./dream-protocol.js";

/**
 * The two capability names and the bodies a command-channel caller builds.
 *
 * A shell that reaches the engine over the shared command channel reads the
 * names from here instead of spelling them, and the dream route's table in
 * `./index.ts` takes the same two entries, so the spellings exist once. The
 * module is part of this surface so `@haruyuki/core/dream` publishes it.
 */
export {
  DREAM_SETTINGS_CAPABILITIES,
  dreamSettingsReadRequest,
  dreamSettingsWriteRequest,
} from "./dream-capabilities.js";

export type { DreamSettingsCapability, DreamSettingsRequest } from "./dream-capabilities.js";

/**
 * Linking a recorded run to the hidden conversation that holds its transcript.
 *
 * A host that opens a run's record needs this beside the status read that named
 * the run: the status carries no conversation id, so the record is found by the
 * run id its provenance states, or by the run's origin and start as a fallback.
 * Re-exported here so `@haruyuki/core/dream` stays the one entry point a shell
 * imports for everything dream-related.
 */
export {
  DREAM_RUN_LINK_FAILURE_CODES,
  DREAM_RUN_LINK_MAX_PAGES,
  DREAM_RUN_TIME_WINDOW_MS,
  resolveDreamRunTranscript,
} from "./dream-run-link.js";

export type {
  DreamRunLinkFailure,
  DreamRunLinkFailureCode,
  DreamRunLinkMatch,
  DreamRunLinkPorts,
  DreamRunLinkRequest,
  DreamRunLinkSettled,
  DreamRunReference,
} from "./dream-run-link.js";

/* ------------------------------------------------------------------------- */
/* Bounds                                                                    */
/* ------------------------------------------------------------------------- */

/** Longest accepted note text, measured after trimming; longer is refused. */
export const DREAM_NOTE_MAX_TEXT_CHARS = 2_000;

/** How many notes one agent may queue; an append past this is refused. */
export const DREAM_NOTE_MAX_QUEUE = 50;

/**
 * This client's ceiling for a one-run token budget.
 *
 * The engine's default hard per-run cap is 100,000 tokens, and the wire has no
 * budget field yet, so a larger override would be a number nobody can honour.
 * Refusing it locally keeps a page from promising an allowance it cannot see.
 */
export const DREAM_RUN_BUDGET_MAX_TOKENS = 100_000;

/** Longest idle-window requirement the engine will keep; larger values fall back. */
export const DREAM_MAX_SILENCE_MINUTES = 24 * 60;

/** Most over-budget extensions the engine will keep; larger values fall back. */
export const DREAM_MAX_OVER_BUDGET_APPROVALS = 100;

/* ------------------------------------------------------------------------- */
/* Fixed sentences                                                           */
/* ------------------------------------------------------------------------- */

/** Shown when the link could not deliver the request at all. */
export const DREAM_TRANSPORT_FAILED_SENTENCE =
  "The dream request could not be delivered to the engine.";

/** Shown when the local queue count says another note would be refused. */
export const DREAM_QUEUE_FULL_SENTENCE =
  "The dream note queue is full; remove a note before adding another.";

/** Shown when a valid budget cannot travel on this build's dream link. */
export const DREAM_BUDGET_UNSUPPORTED_SENTENCE =
  "This dream link cannot carry a per-run token budget yet; nothing was sent.";

/* ------------------------------------------------------------------------- */
/* Input shapes                                                              */
/* ------------------------------------------------------------------------- */

/** One append: the text to queue, plus the queue size the caller last read. */
export interface DreamNoteAppendInput extends DreamLink {
  readonly text: string;
  /**
   * How many notes the caller last saw queued. When it is at or over the cap the
   * append is refused locally; when it is omitted the engine decides.
   */
  readonly queuedNotes?: number;
}

/** One settings write: the patch and the layer it lands in. */
export interface DreamSettingsWriteInput extends DreamLink {
  readonly patch: DreamSettingsPatch;
  /** Omitted means the global layer, which is what a settings page writes. */
  readonly layer?: DreamSettingsLayer;
}

/**
 * The reads a started run is followed by.
 *
 * Both hooks are optional and default to this module's own send-based reads, so
 * a caller with one link needs to inject nothing; a caller with a pooled or
 * generation-fenced channel injects its own so the follow-up read uses the same
 * connection as the run.
 */
export interface DreamReadBack {
  readonly status?: (scope: DreamScope) => Promise<DreamResult<DreamStatus>>;
  readonly notes?: (scope: DreamScope) => Promise<DreamResult<readonly DreamNote[]>>;
}

/** What a started run returns: the receipt plus whatever the follow-up read saw. */
export interface DreamRunStarted {
  /**
   * The engine's run id. A started run answered without one is reported as
   * `null` rather than invented; the run still started.
   */
  readonly runId: string | null;
  /** The status read after the run started, or `null` when that read failed. */
  readonly status: DreamStatus | null;
  /** The queue read after the run started, or `null` when that read failed. */
  readonly notes: readonly DreamNote[] | null;
  /**
   * The follow-up reads that produced nothing, in the order they were asked for:
   * status first, then notes. Empty when both landed. The run itself still
   * started, which is why these are reported beside the value.
   */
  readonly readBackFailures: readonly DreamFailure[];
}

/** The inputs one manual run accepts. */
export interface DreamRunInput extends DreamLink {
  /**
   * A one-run token override. The engine's run request has no field for it yet,
   * so a transport that cannot carry one answers `unsupported`.
   */
  readonly budgetTokens?: number;
  /** The follow-up reads; omitted hooks use this module's send-based reads. */
  readonly readBack?: DreamReadBack;
}

/* ------------------------------------------------------------------------- */
/* Input validation                                                          */
/* ------------------------------------------------------------------------- */

/**
 * Turn a scope into the wire's runtime, or refuse it.
 *
 * Both ids are required and bounded: the engine drops a frame without a
 * conversation id, and an oversized id is a truncated value, not a target.
 *
 * @param scope the agent and conversation a request is bound to
 * @returns the runtime to put on the command, or the failure that prevented it
 */
export function dreamRuntimeOf(scope: DreamScope): DreamResult<DreamRuntime> {
  if (!isUsableDreamId(scope.agentId)) {
    return dreamFailure("invalid-input", "The dream scope has no usable agent id.");
  }
  if (!isUsableDreamId(scope.conversationId)) {
    return dreamFailure("invalid-input", "The dream scope has no usable conversation id.");
  }
  return dreamOk({ agent_id: scope.agentId, conversation_id: scope.conversationId });
}

/**
 * Validate one note's text and return the form the queue stores.
 *
 * The rules are the queue's own: 1-2000 characters after trimming. An over-long
 * note is refused with the limit in the sentence and is never shortened, because
 * a truncated reminder is a worse outcome than none.
 *
 * @param text what the reader typed
 * @returns the trimmed text to send, or the failure that prevented it
 */
export function validateDreamNoteText(text: unknown): DreamResult<string> {
  if (typeof text !== "string") {
    return dreamFailure("invalid-input", "A dream note must be text.");
  }
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return dreamFailure("invalid-input", "A dream note must contain something to remember.");
  }
  if (trimmed.length > DREAM_NOTE_MAX_TEXT_CHARS) {
    return dreamFailure(
      "invalid-input",
      `A dream note may be at most ${DREAM_NOTE_MAX_TEXT_CHARS} characters; it was not saved or shortened.`,
    );
  }
  return dreamOk(trimmed);
}

/** A whole number within an inclusive range, or `null`. */
function readBoundedInteger(value: unknown, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < min || value > max) return null;
  return value;
}

/** `HH:mm`, 24-hour, the only form the engine keeps. */
const IDLE_WINDOW_CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Validate one idle-window list: at least one usable window, none all-day. */
function validateIdleWindows(value: unknown): DreamResult<readonly DreamIdleWindow[]> {
  if (!Array.isArray(value)) {
    return dreamFailure("invalid-input", "The idle windows must be a list.");
  }
  if (value.length === 0) {
    return dreamFailure(
      "invalid-input",
      "At least one idle window is needed for the automatic trigger.",
    );
  }
  const windows: DreamIdleWindow[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    if (record === null) {
      return dreamFailure("invalid-input", "An idle window must be an object.");
    }
    const start = readString(record.start);
    const end = readString(record.end);
    if (start === null || end === null) {
      return dreamFailure("invalid-input", "An idle window needs a start and an end.");
    }
    if (!IDLE_WINDOW_CLOCK.test(start) || !IDLE_WINDOW_CLOCK.test(end)) {
      return dreamFailure("invalid-input", `An idle window must use HH:mm (got ${start}-${end}).`);
    }
    if (start === end) {
      return dreamFailure(
        "invalid-input",
        "An idle window whose start equals its end means all day or never.",
      );
    }
    windows.push({ start, end });
  }
  return dreamOk(windows);
}

/** The patch keys this module understands; a misspelling is refused. */
const DREAM_PATCH_KEYS: ReadonlySet<string> = new Set([
  "enabled",
  "permissionMode",
  "idleWindows",
  "silenceMinutes",
  "pressureThreshold",
  "budgetFactor",
  "maxPerRun",
  "maxPerDay",
  "timeLimitMinutes",
  "tiers",
  "autoTrigger",
  "overBudgetApprovals",
]);

/**
 * Validate one settings patch and return the copy to send.
 *
 * The bounds are the ones the engine keeps. A value outside them is either
 * rejected by the request validator or silently replaced by the default when the
 * settings resolve, and a page that reported "saved" for a value that was
 * quietly replaced would be lying. So the module refuses that value here, with
 * the same numbers the engine uses, before anything is sent. An unknown key is
 * refused too: a misspelled knob that is ignored looks exactly like one that
 * saved.
 *
 * @param patch the requested knobs
 * @returns the validated patch, or the failure that prevented it
 */
export function validateDreamSettingsPatch(patch: unknown): DreamResult<DreamSettingsPatch> {
  const record = asRecord(patch);
  if (record === null) {
    return dreamFailure("invalid-input", "A dream settings patch must be an object.");
  }
  for (const key of Object.keys(record)) {
    if (!DREAM_PATCH_KEYS.has(key)) {
      return dreamFailure(
        "invalid-input",
        `Unknown dream settings knob "${key}"; nothing was saved.`,
      );
    }
  }
  if (Object.keys(record).length === 0) {
    return dreamFailure(
      "invalid-input",
      "The dream settings patch is empty; there is nothing to save.",
    );
  }

  const patchOut: {
    enabled?: boolean;
    permissionMode?: DreamPermissionTier;
    idleWindows?: readonly DreamIdleWindow[];
    silenceMinutes?: number;
    pressureThreshold?: number;
    budgetFactor?: number;
    maxPerRun?: number;
    maxPerDay?: number | null;
    timeLimitMinutes?: number | null;
    tiers?: Partial<Record<DreamTier, boolean>>;
    autoTrigger?: boolean;
    overBudgetApprovals?: number;
  } = {};

  if (record.enabled !== undefined) {
    if (typeof record.enabled !== "boolean") {
      return dreamFailure("invalid-input", "The dream switch must be true or false.");
    }
    patchOut.enabled = record.enabled;
  }

  if (record.permissionMode !== undefined) {
    const tier = readMember(record.permissionMode, DREAM_PERMISSION_TIERS);
    if (tier === null) {
      return dreamFailure(
        "invalid-input",
        `The dream permission tier must be one of ${DREAM_PERMISSION_TIERS.join(", ")}.`,
      );
    }
    patchOut.permissionMode = tier;
  }

  if (record.idleWindows !== undefined) {
    const windows = validateIdleWindows(record.idleWindows);
    if (!windows.ok) return windows;
    patchOut.idleWindows = windows.value;
  }

  if (record.silenceMinutes !== undefined) {
    const value = readBoundedInteger(record.silenceMinutes, 0, DREAM_MAX_SILENCE_MINUTES);
    if (value === null) {
      return dreamFailure(
        "invalid-input",
        `The silence requirement must be a whole number of minutes from 0 to ${DREAM_MAX_SILENCE_MINUTES}.`,
      );
    }
    patchOut.silenceMinutes = value;
  }

  if (record.pressureThreshold !== undefined) {
    const value = readBoundedInteger(record.pressureThreshold, 1, Number.MAX_SAFE_INTEGER);
    if (value === null) {
      return dreamFailure(
        "invalid-input",
        "The pressure threshold must be a whole number of tokens above zero.",
      );
    }
    patchOut.pressureThreshold = value;
  }

  if (record.budgetFactor !== undefined) {
    const value = record.budgetFactor;
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
      return dreamFailure("invalid-input", "The budget factor must be a finite number above zero.");
    }
    patchOut.budgetFactor = value;
  }

  if (record.maxPerRun !== undefined) {
    const value = readBoundedInteger(record.maxPerRun, 1, Number.MAX_SAFE_INTEGER);
    if (value === null) {
      return dreamFailure(
        "invalid-input",
        "The per-run token cap must be a whole number of tokens above zero.",
      );
    }
    patchOut.maxPerRun = value;
  }

  if (record.maxPerDay !== undefined) {
    if (record.maxPerDay === null) {
      patchOut.maxPerDay = null;
    } else {
      const value = readBoundedInteger(record.maxPerDay, 1, Number.MAX_SAFE_INTEGER);
      if (value === null) {
        return dreamFailure(
          "invalid-input",
          "The daily token cap must be a whole number of tokens above zero, or empty for no cap.",
        );
      }
      patchOut.maxPerDay = value;
    }
  }

  if (record.timeLimitMinutes !== undefined) {
    if (record.timeLimitMinutes === null) {
      patchOut.timeLimitMinutes = null;
    } else {
      const value = readBoundedInteger(record.timeLimitMinutes, 1, Number.MAX_SAFE_INTEGER);
      if (value === null) {
        return dreamFailure(
          "invalid-input",
          "The run time limit must be a whole number of minutes above zero, or empty for no limit.",
        );
      }
      patchOut.timeLimitMinutes = value;
    }
  }

  if (record.tiers !== undefined) {
    const tiersRecord = asRecord(record.tiers);
    if (tiersRecord === null) {
      return dreamFailure("invalid-input", "The tier switches must be an object.");
    }
    const keys = Object.keys(tiersRecord);
    if (keys.length === 0) {
      return dreamFailure("invalid-input", "The tier switch patch is empty.");
    }
    const tiers: Record<string, boolean> = {};
    for (const key of keys) {
      const tier = readMember(key, DREAM_TIERS);
      if (tier === null) {
        return dreamFailure("invalid-input", `Unknown dream tier "${key}"; nothing was saved.`);
      }
      const entry = tiersRecord[key];
      if (typeof entry !== "boolean") {
        return dreamFailure("invalid-input", `The tier switch "${key}" must be true or false.`);
      }
      tiers[tier] = entry;
    }
    patchOut.tiers = tiers;
  }

  if (record.autoTrigger !== undefined) {
    if (typeof record.autoTrigger !== "boolean") {
      return dreamFailure("invalid-input", "The automatic trigger must be true or false.");
    }
    patchOut.autoTrigger = record.autoTrigger;
  }

  if (record.overBudgetApprovals !== undefined) {
    const value = readBoundedInteger(
      record.overBudgetApprovals,
      0,
      DREAM_MAX_OVER_BUDGET_APPROVALS,
    );
    if (value === null) {
      return dreamFailure(
        "invalid-input",
        `The over-budget allowance must be a whole number from 0 to ${DREAM_MAX_OVER_BUDGET_APPROVALS}.`,
      );
    }
    patchOut.overBudgetApprovals = value;
  }

  return dreamOk(patchOut);
}

/**
 * Validate one one-run budget override.
 *
 * The engine's launcher takes a positive integer number of tokens; this module
 * also refuses anything above {@link DREAM_RUN_BUDGET_MAX_TOKENS}, which the
 * engine's own default per-run cap makes meaningless. A fractional or
 * non-positive value is refused rather than rounded: the reader asked for a
 * number and would never see the one that was used.
 *
 * @param budgetTokens the requested override, when one was given
 * @returns the validated override, or the failure that prevented it
 */
export function validateDreamRunBudget(budgetTokens: unknown): DreamResult<number> {
  if (typeof budgetTokens !== "number" || !Number.isInteger(budgetTokens) || budgetTokens <= 0) {
    return dreamFailure(
      "invalid-input",
      "A dream run budget must be a whole number of tokens above zero.",
    );
  }
  if (budgetTokens > DREAM_RUN_BUDGET_MAX_TOKENS) {
    return dreamFailure(
      "invalid-input",
      `A dream run budget may be at most ${DREAM_RUN_BUDGET_MAX_TOKENS} tokens.`,
    );
  }
  return dreamOk(budgetTokens);
}

/* ------------------------------------------------------------------------- */
/* Sending                                                                   */
/* ------------------------------------------------------------------------- */

/** One reply the link produced, or the failure that prevented one. */
async function sendCommand(
  transport: DreamTransport,
  command: DreamCommand,
): Promise<DreamResult<unknown>> {
  let reply: unknown;
  try {
    reply = await transport.send(command);
  } catch (error) {
    const engineText = error instanceof Error ? error.message : null;
    return dreamFailure("transport-unavailable", DREAM_TRANSPORT_FAILED_SENTENCE, engineText);
  }
  if (reply === undefined || reply === null) {
    return dreamFailure("malformed-reply", DREAM_EMPTY_REPLY_SENTENCE);
  }
  return dreamOk(reply);
}

/** A follow-up read that threw is reported, never thrown. */
async function settleRead<T>(
  read: () => Promise<DreamResult<T>>,
  sentence: string,
): Promise<DreamResult<T>> {
  try {
    return await read();
  } catch (error) {
    const engineText = error instanceof Error ? error.message : null;
    return dreamFailure("transport-unavailable", sentence, engineText);
  }
}

/**
 * Read the agent's dream status.
 *
 * @param link the scope and the link that carries the request
 * @returns the status, or the failure that prevented one
 */
export async function readDreamStatus(link: DreamLink): Promise<DreamResult<DreamStatus>> {
  const runtime = dreamRuntimeOf(link.scope);
  if (!runtime.ok) return runtime;
  const reply = await sendCommand(link.transport, { action: "status", runtime: runtime.value });
  if (!reply.ok) return reply;
  return decodeDreamStatusReply(reply.value);
}

/**
 * Read the agent's resolved dream settings.
 *
 * @param link the scope and the link that carries the request
 * @returns the settings, or the failure that prevented one
 */
export async function readDreamSettings(link: DreamLink): Promise<DreamResult<DreamSettings>> {
  const runtime = dreamRuntimeOf(link.scope);
  if (!runtime.ok) return runtime;
  const reply = await sendCommand(link.transport, {
    action: "settings-read",
    runtime: runtime.value,
  });
  if (!reply.ok) return reply;
  return decodeDreamSettingsReply(reply.value);
}

/**
 * Write one settings patch.
 *
 * The answer is the resolved snapshot, so the caller can draw it; the write
 * itself is a receipt, and a caller that needs proof the value took effect
 * re-reads rather than trusting the answer.
 *
 * @param input the scope, link, patch and layer
 * @returns the resolved settings after the write, or the failure that prevented it
 */
export async function writeDreamSettings(
  input: DreamSettingsWriteInput,
): Promise<DreamResult<DreamSettings>> {
  const runtime = dreamRuntimeOf(input.scope);
  if (!runtime.ok) return runtime;
  const patch = validateDreamSettingsPatch(input.patch);
  if (!patch.ok) return patch;
  const layer: DreamSettingsLayer = input.layer ?? "global";
  if (layer !== "global" && layer !== "agent") {
    return dreamFailure(
      "invalid-input",
      "Dream settings land in the global layer or this agent's layer.",
    );
  }
  const reply = await sendCommand(input.transport, {
    action: "settings-write",
    runtime: runtime.value,
    settings: patch.value,
    layer,
  });
  if (!reply.ok) return reply;
  return decodeDreamSettingsReply(reply.value);
}

/**
 * Queue one note for the agent's next dream run.
 *
 * Text is validated here (1-2000 characters after trimming); an over-long note
 * is refused, never shortened. When the caller passes the queue size it last
 * read, a full queue is refused locally as well - a courtesy that avoids a
 * doomed round trip, not authority: the engine re-checks, and two writers can
 * overflow its cap by one note.
 *
 * @param input the scope, link, text and (optionally) the last known queue size
 * @returns the queued note, or the failure that prevented one
 */
export async function appendDreamNote(
  input: DreamNoteAppendInput,
): Promise<DreamResult<DreamNote>> {
  const runtime = dreamRuntimeOf(input.scope);
  if (!runtime.ok) return runtime;
  const text = validateDreamNoteText(input.text);
  if (!text.ok) return text;
  if (input.queuedNotes !== undefined) {
    if (!Number.isInteger(input.queuedNotes) || input.queuedNotes < 0) {
      return dreamFailure("invalid-input", "The known queue size must be a whole number.");
    }
    if (input.queuedNotes >= DREAM_NOTE_MAX_QUEUE) {
      return dreamFailure("queue-full", DREAM_QUEUE_FULL_SENTENCE);
    }
  }
  const reply = await sendCommand(input.transport, {
    action: "note-append",
    runtime: runtime.value,
    text: text.value,
  });
  if (!reply.ok) return reply;
  return decodeDreamNoteAppendReply(reply.value);
}

/**
 * Read the agent's queued notes, oldest first.
 *
 * @param link the scope and the link that carries the request
 * @returns the queue (possibly empty), or the failure that prevented one
 */
export async function readDreamNotes(link: DreamLink): Promise<DreamResult<readonly DreamNote[]>> {
  const runtime = dreamRuntimeOf(link.scope);
  if (!runtime.ok) return runtime;
  const reply = await sendCommand(link.transport, {
    action: "notes-list",
    runtime: runtime.value,
  });
  if (!reply.ok) return reply;
  return decodeDreamNotesListReply(reply.value);
}

/**
 * Remove one queued note.
 *
 * `deleted: false` is a successful answer: the queue holds no note with that id
 * (or its rewrite did not land), so the caller re-reads the queue before
 * claiming the note is gone.
 *
 * @param input the scope, link and note id
 * @returns whether the queue removed the note, or the failure that prevented it
 */
export async function removeDreamNote(
  input: DreamLink & { readonly noteId: string },
): Promise<DreamResult<{ readonly deleted: boolean }>> {
  const runtime = dreamRuntimeOf(input.scope);
  if (!runtime.ok) return runtime;
  if (!isUsableDreamId(input.noteId)) {
    return dreamFailure("invalid-input", "A dream note id is needed to remove a note.");
  }
  const reply = await sendCommand(input.transport, {
    action: "note-remove",
    runtime: runtime.value,
    noteId: input.noteId,
  });
  if (!reply.ok) return reply;
  return decodeDreamNoteRemoveReply(reply.value);
}

/**
 * Start one manual dream run and read back what it changed.
 *
 * A declined run is a `refused` failure, never a value. A started run is
 * followed by a status read and a queue read through the injected
 * {@link DreamReadBack}; those reads are what a page draws, and a read that
 * fails is reported in `readBackFailures` beside the receipt rather than turning
 * a started run into a failure or being papered over with a guess.
 *
 * A budget override is validated here and forwarded only to a link that says it
 * can carry one; otherwise the request is refused as `unsupported` before
 * anything is sent.
 *
 * @param input the scope, link, optional budget and optional read-back hooks
 * @returns the receipt plus the follow-up reading, or the failure that prevented a run
 */
export async function startDreamRun(input: DreamRunInput): Promise<DreamResult<DreamRunStarted>> {
  const runtime = dreamRuntimeOf(input.scope);
  if (!runtime.ok) return runtime;

  let budget: number | undefined;
  if (input.budgetTokens !== undefined) {
    const validated = validateDreamRunBudget(input.budgetTokens);
    if (!validated.ok) return validated;
    if (input.transport.carriesRunBudget !== true) {
      return dreamFailure("unsupported", DREAM_BUDGET_UNSUPPORTED_SENTENCE);
    }
    budget = validated.value;
  }

  const reply = await sendCommand(input.transport, {
    action: "run",
    runtime: runtime.value,
    trigger: "manual",
    ...(budget === undefined ? {} : { budgetTokens: budget }),
  });
  if (!reply.ok) return reply;
  const receipt = decodeDreamRunReply(reply.value);
  if (!receipt.ok) return receipt;

  const readBack = input.readBack ?? {};
  const statusRead =
    readBack.status ??
    ((scope: DreamScope) => readDreamStatus({ scope, transport: input.transport }));
  const notesRead =
    readBack.notes ??
    ((scope: DreamScope) => readDreamNotes({ scope, transport: input.transport }));

  const [status, notes] = await Promise.all([
    settleRead(() => statusRead(input.scope), DREAM_TRANSPORT_FAILED_SENTENCE),
    settleRead(() => notesRead(input.scope), DREAM_TRANSPORT_FAILED_SENTENCE),
  ]);

  const readBackFailures: DreamFailure[] = [];
  if (!status.ok) readBackFailures.push(status.error);
  if (!notes.ok) readBackFailures.push(notes.error);

  return dreamOk({
    runId: receipt.value.runId,
    status: status.ok ? status.value : null,
    notes: notes.ok ? notes.value : null,
    readBackFailures,
  });
}
