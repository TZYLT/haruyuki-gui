/**
 * The dream page host's decoders: engine payloads and command failures, read once.
 *
 * The link's phases share these readers. A status drawn from a read, the same
 * status drawn from a run's follow-up read, and a queue row from an append's
 * confirming read are the same shapes, and a second decoder would be a second
 * answer to "what is a run". Keeping them here also keeps the link about
 * orchestration: which request to send, in what order, and what to answer.
 */

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";
import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

/** The two ids a dream request is scoped by; carried on answers, never requests. */
export interface DreamPageScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** One capability answer, read: its record, success flag and engine sentence. */
export interface DreamEnvelope {
  readonly record: Record<string, unknown>;
  readonly success: boolean;
  /** The engine's own sentence when it wrote one. */
  readonly error: string | null;
}

/** One command's envelope, or the failure the page draws. */
export type Sent =
  | { readonly ok: true; readonly envelope: DreamEnvelope }
  | { readonly ok: false; readonly failure: DreamFailureView };

/** An answer that arrived where an answer was owed is not a value. */
export const NO_ANSWER_SENTENCE = "The dream command reported acceptance where an answer was owed.";

/** A reply that is not the envelope every dream capability answers with. */
export const UNREADABLE_ANSWER_SENTENCE = "The dream answer could not be read.";

/** The engine declined a request it understood. */
export const REFUSED_ANSWER_SENTENCE = "The engine declined the dream request.";

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns the non-blank string, or `null` */
export function readText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** @param value any value @returns the finite number, or `null` */
function readFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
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
export function readPatch(value: unknown): DreamSettingsPatch | null {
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
export function statusViewOf(value: unknown): DreamStatusView | null {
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
export function settingsViewOf(value: unknown): DreamSettingsView | null {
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
export function noteViewOf(value: unknown): DreamNoteView | null {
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
export function notesViewOf(value: unknown): readonly DreamNoteView[] | null {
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
export function failureViewOf(
  kind: DreamFailureKind,
  message: string,
  engineText: string | null = null,
): DreamFailureView {
  return { kind, message, engineText };
}

/** @param reply the failed reply @returns the failure the page draws */
export function replyFailureOf(
  reply: Extract<CommandReply, { readonly ok: false }>,
): DreamFailureView {
  return failureViewOf(
    kindOfCommandCode(reply.code),
    reply.detail ?? "The dream command was refused.",
    reply.engineText ?? null,
  );
}

/**
 * Read one capability answer's envelope.
 *
 * The command layer forwards the payload of a *successful* correlated reply and
 * nothing else: an unsuccessful frame is answered as a classified failure before
 * this point, and the transport removes the correlation id, the type and the
 * verdict on the way through. An answer with no `success` member is therefore the
 * normal shape, not a malformed one; requiring the member marked every real
 * answer unreadable.
 *
 * The absent flag says only "a correlated reply arrived". It never says the
 * operation succeeded: each caller still requires its own payload member, and a
 * missing member is reported as unreadable rather than as a completed write. A
 * payload that carries the engine's non-empty `error` sentence refuses even
 * without the flag, so the sentence is shown instead of being lost behind a
 * removed field. An explicit `false` refuses as before, and a non-boolean is a
 * malformed answer.
 *
 * @param data the command's decoded answer
 * @returns the envelope, or `null` when it is not one
 */
export function envelopeOf(data: unknown): DreamEnvelope | null {
  const record = readRecord(data);

  if (record === null) return null;

  const success = record["success"];
  const error = record["error"];

  if (success !== undefined && typeof success !== "boolean") return null;
  if (error !== undefined && error !== null && typeof error !== "string") return null;

  const refusedByAnswer =
    success === false || (success === undefined && typeof error === "string" && error !== "");

  return {
    record,
    success: !refusedByAnswer,
    error: error === null || error === undefined ? null : error,
  };
}

/** @param envelope the answer @returns the failure the page draws */
export function refusalOf(envelope: DreamEnvelope): DreamFailureView {
  return failureViewOf("refused", REFUSED_ANSWER_SENTENCE, envelope.error);
}

/**
 * Whether a fresh settings read carries the values a write asked for. Only the
 * three knobs the page draws are compared: the resolved snapshot also carries
 * knobs this page never wrote, and comparing those would fail a correct save.
 */
export function settingsAgree(patch: DreamSettingsPatch, reading: DreamSettingsView): boolean {
  if (reading.enabled !== patch.enabled) return false;
  if (reading.maxPerRun !== patch.maxPerRun) return false;

  for (const [tier, on] of Object.entries(patch.tiers)) {
    if (reading.tiers[tier] !== on) return false;
  }

  return true;
}
