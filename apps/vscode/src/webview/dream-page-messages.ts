/**
 * The dream page document's vocabulary: the messages it posts, the answers it
 * accepts, and the readers that narrow one window message into one of them.
 *
 * This module is the panel's wire format, separated from the container that owns
 * the panel's state. The separation is what lets the container stay about "which
 * request is in flight and what the page draws": a frame this module does not
 * recognise never reaches that logic, and a shape added later is added here
 * first.
 *
 * A frame carries the pair it was read for, and the document compares that pair
 * with the one it currently shows. A started run carries the readings the host
 * obtained after the launch; a clear carries only its count, because the queue
 * the page draws comes from the read that follows. Anything short of those
 * shapes is refused rather than drawn half-read.
 */

import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

/** The two ids a dream request is scoped by; the host's confirmed pair. */
export interface DreamPageScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** The three readings this page may ask for. */
export type DreamPageReading = "status" | "settings" | "notes";

/** One finished read, in the shape the body draws. */
export type DreamPageReadingValue =
  | { readonly reading: "status"; readonly value: DreamStatusView }
  | { readonly reading: "settings"; readonly value: DreamSettingsView }
  | { readonly reading: "notes"; readonly notes: readonly DreamNoteView[] };

/** One started run, with the readings the host obtained after it. */
export interface DreamPageStartedRun {
  readonly started: true;
  readonly runId: string | null;
  readonly status: DreamStatusView | null;
  readonly notes: readonly DreamNoteView[] | null;
  readonly readBackFailures: readonly DreamFailureView[];
}

/** One confirmed write, answered from the read that followed it. */
export type DreamPageWriteValue =
  | { readonly write: "settings"; readonly value: DreamSettingsView }
  | { readonly write: "note-added"; readonly note: DreamNoteView }
  | { readonly write: "note-removed"; readonly deleted: boolean }
  | { readonly write: "notes-cleared"; readonly cleared: number }
  | { readonly write: "run"; readonly value: DreamPageStartedRun };

/** Every message this document posts, as one closed union. */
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
      readonly budgetTokens: number | null;
    };

/** Every message this document accepts, as one closed union. */
export type DreamPageInboundMessage =
  | {
      readonly kind: "dream.page.binding";
      readonly scope: DreamPageScope | null;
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
      readonly scope: DreamPageScope | null;
      readonly failure: DreamFailureView;
    };

/** The panel channel this page needs: one send, one subscription. */
export interface DreamPagePort {
  /** Hand one request to the extension host. */
  post(message: DreamPageRequestMessage): void;
  /**
   * Listen for the host's statements and answers.
   *
   * @param listener called once per message that reaches the document
   * @returns a function that stops the listening
   */
  subscribe(listener: (message: unknown) => void): () => void;
}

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

/** @param value any value @returns the pair, or `null` when it is not one */
function readScope(value: unknown): DreamPageScope | null {
  const record = readRecord(value);

  if (record === null) return null;

  const agentId = readText(record["agentId"]);
  const conversationId = readText(record["conversationId"]);

  return agentId === null || conversationId === null ? null : { agentId, conversationId };
}

/** @param value any value @returns the switches record, or `null` */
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

/** @param value any value @returns the status reading, or `null` */
function readStatusView(value: unknown): DreamStatusView | null {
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
    const run = readRecord(runningRaw);

    if (run === null) return null;

    const runId = readText(run["runId"]);
    const startedAt = readFiniteNumber(run["startedAt"]);
    const spentTokens = readFiniteNumber(run["spentTokens"]);
    const budgetTokens = readFiniteNumber(run["budgetTokens"]);
    const tier = run["tier"];

    if (runId === null || startedAt === null || spentTokens === null) return null;
    if (budgetTokens === null || (tier !== null && typeof tier !== "string")) return null;

    running = { runId, startedAt, spentTokens, budgetTokens, tier: tier === null ? null : tier };
  }

  let lastRun: DreamStatusView["lastRun"] = null;

  if (lastRunRaw !== null) {
    const last = readRecord(lastRunRaw);

    if (last === null) return null;

    const runId = readText(last["runId"]);
    const status = readText(last["status"]);
    const triggerSource = readText(last["triggerSource"]);
    const startedAt = readFiniteNumber(last["startedAt"]);
    const endedAt = last["endedAt"];

    if (runId === null || status === null || triggerSource === null || startedAt === null)
      return null;
    if (endedAt !== null && readFiniteNumber(endedAt) === null) return null;

    lastRun = {
      runId,
      status,
      triggerSource,
      startedAt,
      endedAt: endedAt === null ? null : readFiniteNumber(endedAt),
    };
  }

  return { enabled, running, nextEligibleAt, lastRun };
}

/** @param value any value @returns the settings reading, or `null` */
function readSettingsView(value: unknown): DreamSettingsView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const enabled = record["enabled"];
  const maxPerRun = readFiniteNumber(record["maxPerRun"]);
  const tiers = readSwitches(record["tiers"]);

  return typeof enabled === "boolean" && maxPerRun !== null && tiers !== null
    ? { enabled, maxPerRun, tiers }
    : null;
}

/** @param value any value @returns the note row, or `null` */
function readNoteView(value: unknown): DreamNoteView | null {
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

/** @param value any value @returns the note rows, or `null` */
function readNoteViews(value: unknown): readonly DreamNoteView[] | null {
  if (!Array.isArray(value)) return null;

  const rows: DreamNoteView[] = [];

  for (const entry of value) {
    const row = readNoteView(entry);

    if (row === null) return null;

    rows.push(row);
  }

  return rows;
}

/** The failure classes the page branches on. */
const FAILURE_KINDS: readonly DreamFailureKind[] = [
  "refused",
  "transport",
  "permission",
  "engine",
  "invalid",
  "malformed",
];

/** @param value any value @returns the failure, or `null` */
function readFailure(value: unknown): DreamFailureView | null {
  const record = readRecord(value);

  if (record === null) return null;

  const kind = record["kind"];
  const message = record["message"];
  const engineText = record["engineText"];

  if (typeof kind !== "string" || !FAILURE_KINDS.includes(kind as DreamFailureKind)) return null;
  if (typeof message !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { kind: kind as DreamFailureKind, message, engineText: engineText ?? null };
}

/** @param value any value @returns the reading value, or `null` */
function readReadingValue(value: unknown): DreamPageReadingValue | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["reading"] === "status") {
    const reading = readStatusView(record["value"]);

    return reading === null ? null : { reading: "status", value: reading };
  }

  if (record["reading"] === "settings") {
    const reading = readSettingsView(record["value"]);

    return reading === null ? null : { reading: "settings", value: reading };
  }

  if (record["reading"] !== "notes") return null;

  const notes = readNoteViews(record["notes"]);

  return notes === null ? null : { reading: "notes", notes };
}

/** @param value any value @returns the started run, or `null` when it is not one */
function readStartedRun(value: unknown): DreamPageStartedRun | null {
  const record = readRecord(value);

  if (record === null) return null;
  if (record["started"] !== true) return null;

  const runId = record["runId"];

  if (runId !== null && readText(runId) === null) return null;

  const statusRaw = record["status"];
  const status = statusRaw === null ? null : readStatusView(statusRaw);

  if (statusRaw !== null && status === null) return null;

  const notesRaw = record["notes"];
  const notes = notesRaw === null ? null : readNoteViews(notesRaw);

  if (notesRaw !== null && notes === null) return null;

  const failuresRaw = record["readBackFailures"];

  if (!Array.isArray(failuresRaw)) return null;

  const readBackFailures: DreamFailureView[] = [];

  for (const entry of failuresRaw) {
    const failure = readFailure(entry);

    if (failure === null) return null;

    readBackFailures.push(failure);
  }

  return {
    started: true,
    runId: runId === null ? null : (runId as string),
    status,
    notes,
    readBackFailures,
  };
}

/** @param value any value @returns the write value, or `null` */
function readWriteValue(value: unknown): DreamPageWriteValue | null {
  const record = readRecord(value);

  if (record === null) return null;

  if (record["write"] === "settings") {
    const reading = readSettingsView(record["value"]);

    return reading === null ? null : { write: "settings", value: reading };
  }

  if (record["write"] === "note-added") {
    const note = readNoteView(record["note"]);

    return note === null ? null : { write: "note-added", note };
  }

  if (record["write"] === "notes-cleared") {
    const cleared = record["cleared"];

    return typeof cleared === "number" && Number.isInteger(cleared) && cleared >= 0
      ? { write: "notes-cleared", cleared }
      : null;
  }

  if (record["write"] === "run") {
    const run = readStartedRun(record["value"]);

    return run === null ? null : { write: "run", value: run };
  }

  if (record["write"] !== "note-removed") return null;

  const deleted = record["deleted"];

  return typeof deleted === "boolean" ? { write: "note-removed", deleted } : null;
}

/**
 * Narrow one window message to a statement or an answer this page may apply.
 *
 * @param raw whatever reached the listener, unvalidated
 * @returns the message, or `null` when this message is not one of the family
 */
export function readDreamPageMessage(raw: unknown): DreamPageInboundMessage | null {
  const record = readRecord(raw);

  if (record === null) return null;

  const kind = record["kind"];

  if (kind === "dream.page.binding") {
    const reason = record["reason"];

    if (reason !== undefined && typeof reason !== "string") return null;

    if (record["scope"] === null) {
      return reason === undefined
        ? { kind: "dream.page.binding", scope: null }
        : { kind: "dream.page.binding", scope: null, reason };
    }

    const scope = readScope(record["scope"]);

    return scope === null ? null : { kind: "dream.page.binding", scope };
  }

  const requestId = readText(record["requestId"]);

  if (requestId === null) return null;

  if (kind === "dream.page.reading") {
    const scope = readScope(record["scope"]);
    const result = readReadingValue(record["result"]);

    return scope === null || result === null ? null : { kind, requestId, scope, result };
  }

  if (kind === "dream.page.written") {
    const scope = readScope(record["scope"]);
    const result = readWriteValue(record["result"]);

    return scope === null || result === null ? null : { kind, requestId, scope, result };
  }

  if (kind !== "dream.page.failed") return null;

  const failure = readFailure(record["failure"]);
  const scope = record["scope"] === null ? null : readScope(record["scope"]);

  return failure === null ? null : { kind, requestId, scope, failure };
}
