/**
 * The dream page's desktop-side vocabulary: the transport port the pane injects,
 * the decoders that turn its answers into the page's readings, the failure
 * classification, and the pane facts the page is keyed by.
 *
 * ## What this module owns
 *
 * Everything here is a pure function of an answer or of the pane's facts: no
 * claim, no bridge, no clock and no React. The container beside this file only
 * builds verbs from these pieces, so what a dream answer *means* can be tested
 * without a DOM and the container stays about timing.
 *
 * ## Why the port is declared here
 *
 * Dream has no capability row in the contract this build ships, so the main
 * process answers it over one route and the renderer wraps that route in a
 * transport. The transport module is the host's to write; this module states the
 * shape the page's container consumes, so the two sides can be checked against
 * one declaration instead of a call site. Every reading is `unknown` until a
 * decoder below says otherwise: the route forwards the data surface's own
 * resolved reading, and a member this page does not read is still a member the
 * route may send.
 *
 * The methods take the page's own shapes (`DreamSettingsPatch` for a write, a
 * text and the queue size the reader last saw for an append). A transport that
 * needs the engine's spelling maps it inside the transport; the page layer never
 * learns it.
 *
 * ## Why a missing claim is answered instead of sent
 *
 * A pane's claim is what makes a request attributable to one agent and one
 * conversation. A container whose pane is not bound yet (no home, no agent, no
 * conversation, no generation, or no claim) has nothing to attribute, so every
 * verb answers the same local failure and the transport is never called. The
 * page then draws its own error arm for each section, which is the honest state:
 * nothing was asked, so nothing is unknown about the engine.
 *
 * ## Why `runNow` is absent
 *
 * The manual run is the one dream request that is not registered as a capability
 * in this build, and the route does not offer it yet. A run verb invented here
 * would have to reach the engine through a channel that does not exist. The port
 * therefore stops at the queue and the settings, and the page's own contract
 * draws its "This host does not provide a manual dream run" hint because
 * `actions.runNow` is missing. When the run request is registered, the verb and
 * its receipt mapping are added here together -- the page already models the
 * engine's `started: false` refusal as a refusal, not a success.
 */

import type {
  DreamFailureKind,
  DreamFailureView,
  DreamNoteView,
  DreamSettingsPatch,
  DreamSettingsView,
  DreamStatusView,
} from "@haruyuki/ui";

/* ------------------------------------------------------------------------- */
/* The transport port                                                        */
/* ------------------------------------------------------------------------- */

/**
 * The failure codes a dream answer can carry.
 *
 * Restated here rather than imported because the renderer may not reach into a
 * main-process module. They mirror the vocabulary the other page routes use, so
 * one topology (a payload the route could not accept, a claim that is gone, a
 * link that dropped, an answer that did not decode) is classified once.
 */
export const DREAM_TRANSPORT_FAILURE_CODES = [
  /** The payload is not a dream request with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine understood the request and declined it; its words are in `engineText`. */
  "refused",
  /** The engine answered with a failure rather than a value. */
  "engine-failed",
  /** Nothing could be read (the route or the engine is not able to answer). */
  "unavailable",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the request on. */
  "disconnected",
  /** The answer arrived but could not be read as a reading or a receipt. */
  "unreadable-answer",
  /** The transport itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the request was out; the answer is not delivered. */
  "stale",
] as const;

/** One code from {@link DREAM_TRANSPORT_FAILURE_CODES}. */
export type DreamTransportFailureCode = (typeof DREAM_TRANSPORT_FAILURE_CODES)[number];

/** One classified failure: the route's code, its sentence and the engine's words. */
export interface DreamTransportFailure {
  readonly ok: false;
  readonly code: DreamTransportFailureCode;
  /** English ASCII sentence for a log; shown as the host's message. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/** One reading answer: the raw reading, or a classified failure. */
export type DreamTransportReply =
  { readonly ok: true; readonly reading: unknown } | DreamTransportFailure;

/**
 * What the container needs from the pane's transport.
 *
 * A transport is built once per pane from the claim that pane's bind issued; the
 * methods carry no scope of their own, exactly like the topic and memory
 * transports next door. The three reads are required because the page's contract
 * requires them; the three writes are required here too, because whether a host
 * offers a write is the container's choice (it passes the verbs only when the
 * transport can honour them), not a hole the page has to draw around.
 */
export interface DreamPageTransport {
  readStatus(): Promise<DreamTransportReply>;
  readSettings(): Promise<DreamTransportReply>;
  readNotes(): Promise<DreamTransportReply>;
  writeSettings(patch: DreamSettingsPatch): Promise<DreamTransportReply>;
  addNote(text: string, queuedNotes: number | null): Promise<DreamTransportReply>;
  removeNote(noteId: string): Promise<DreamTransportReply>;
}

/* ------------------------------------------------------------------------- */
/* The pane's facts                                                          */
/* ------------------------------------------------------------------------- */

/**
 * The pane facts one dream page is drawn from.
 *
 * Every identifier is `null` while the host cannot name it: a home, an agent, a
 * conversation or a generation that has not been bound is not the empty string
 * and not generation zero. `claimAvailable` is the host's own statement that a
 * claim was issued for this pane; it is not inferred from the identifiers,
 * because a re-bind can move the claim while the pair stays the same.
 */
export interface DreamPaneFacts {
  /** The home the dream queue lives under, or `null` before one is known. */
  readonly homeId: string | null;
  /** The agent whose queue is read, or `null` when none is selected. */
  readonly agentId: string | null;
  /** The conversation the engine's scoped frame needs, or `null` before a bind. */
  readonly conversationId: string | null;
  /** The host's connection generation, or `null` before a link exists. */
  readonly generation: number | null;
  /** Whether this pane holds a verified claim right now. */
  readonly claimAvailable: boolean;
}

/** A separator two identifier strings cannot contain, so one key is comparable. */
const SCOPE_KEY_SEPARATOR = "\u0000";

/**
 * The key the page resets on.
 *
 * It folds every fact that makes an answer belong to one pane: the home, the
 * agent, the conversation, the connection generation and whether the claim is
 * still held. A host that changes any of them gets a page that starts over, and
 * an answer that arrives after the change is dropped by the page's generation
 * guard instead of being painted under the new heading.
 *
 * @param pane the pane facts
 * @returns one comparable key
 */
export function dreamScopeKeyOf(pane: DreamPaneFacts): string {
  return [
    pane.homeId ?? "",
    pane.agentId ?? "",
    pane.conversationId ?? "",
    pane.generation === null ? "" : String(pane.generation),
    pane.claimAvailable ? "claimed" : "unclaimed",
  ].join(SCOPE_KEY_SEPARATOR);
}

/**
 * Whether the pane names everything a dream request needs, with a claim held.
 *
 * A read whose claim is not bound yet would be attributed by the route to
 * whatever the pane resolves to at that moment, which is not a scope this
 * container can stamp. It therefore waits for all five facts rather than reading
 * under a placeholder.
 *
 * @param pane the pane facts
 * @returns whether the container may send a request
 */
export function dreamPaneIsReadable(pane: DreamPaneFacts): boolean {
  return (
    pane.claimAvailable &&
    pane.homeId !== null &&
    pane.homeId !== "" &&
    pane.agentId !== null &&
    pane.agentId !== "" &&
    pane.conversationId !== null &&
    pane.conversationId !== "" &&
    pane.generation !== null
  );
}

/* ------------------------------------------------------------------------- */
/* Failures                                                                  */
/* ------------------------------------------------------------------------- */

/** Which page failure kind each transport code becomes. */
const FAILURE_KIND_BY_CODE: Readonly<Record<string, DreamFailureKind>> = {
  "not-claimed": "permission",
  "claim-mismatch": "permission",
  "invalid-request": "invalid",
  "invalid-input": "invalid",
  refused: "refused",
  "engine-failed": "engine",
  "command-failed": "engine",
  "unreadable-answer": "malformed",
  "malformed-reply": "malformed",
  unavailable: "transport",
  timeout: "transport",
  disconnected: "transport",
  "transport-failed": "transport",
  stale: "transport",
};

/**
 * Classify one transport code.
 *
 * A code the table does not name is treated as an unreadable answer: this layer
 * cannot say what it meant, and claiming it was a transport failure would be a
 * guess about a link that may be perfectly healthy.
 *
 * @param code the route's code
 * @returns the page's failure kind
 */
export function dreamFailureKindOf(code: string): DreamFailureKind {
  return FAILURE_KIND_BY_CODE[code] ?? "malformed";
}

/**
 * Turn one transport failure into the page's failure view.
 *
 * The engine's sentence travels untouched; nothing here parses it. The route's
 * `detail` becomes the message, so a refusal keeps both the headline the page
 * writes and the words the engine wrote.
 *
 * @param failure the classified failure
 * @returns the page's failure
 */
export function dreamFailureViewOf(failure: DreamTransportFailure): DreamFailureView {
  return {
    kind: dreamFailureKindOf(failure.code),
    message: failure.detail,
    engineText: failure.engineText,
  };
}

/** Shown when the pane has no claim, so nothing could be attributed or sent. */
export const DREAM_PAGE_NO_CLAIM_SENTENCE =
  "This pane has no verified claim, so nothing was sent to the engine.";

/** Shown when the transport broke its own "never rejects" contract. */
export const DREAM_PAGE_TRANSPORT_THREW_SENTENCE = "The dream channel failed to carry the request.";

/** Shown when a queued note's answer could not be read; the note may have landed. */
export const DREAM_PAGE_UNREADABLE_NOTE_SENTENCE =
  "The queued note's answer could not be read; refresh the queue before adding it again.";

/** Shown when a removal's answer could not be read; the note may be gone. */
export const DREAM_PAGE_UNREADABLE_REMOVAL_SENTENCE =
  "The removal's answer could not be read; refresh the queue before trying again.";

/**
 * The failure for a pane whose claim is not usable.
 *
 * It is the transport kind because nothing reached the engine: the request was
 * stopped here, and the message says exactly that instead of blaming the engine.
 *
 * @returns the page's failure
 */
export function dreamNoClaimFailure(): DreamFailureView {
  return {
    kind: "transport",
    message: DREAM_PAGE_NO_CLAIM_SENTENCE,
    engineText: null,
  };
}

/**
 * The failure for a transport call that threw.
 *
 * @returns the page's failure
 */
export function dreamThrewFailure(): DreamFailureView {
  return {
    kind: "transport",
    message: DREAM_PAGE_TRANSPORT_THREW_SENTENCE,
    engineText: null,
  };
}

/**
 * The failure for an answer that was not the reading the page asked for.
 *
 * @param sentence the sentence naming what could not be read
 * @returns the page's failure
 */
export function dreamUnreadableFailure(sentence: string): DreamFailureView {
  return { kind: "malformed", message: sentence, engineText: null };
}

/* ------------------------------------------------------------------------- */
/* Decoders                                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns the value when it is a string, else `null` */
function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns the value when it is a finite number, else `null` */
function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** @param value any value @returns the value when it is a boolean, else `null` */
function readBoolean(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** One live run, decoded. @param raw the engine's running run @returns the view or `null` */
function runningViewOf(raw: unknown): DreamStatusView["running"] {
  const record = asRecord(raw);

  if (record === null) return null;

  const runId = readString(record["runId"]);
  const startedAt = readNumber(record["startedAt"]);
  const spentTokens = readNumber(record["spentTokens"]);
  const budgetTokens = readNumber(record["budgetTokens"]);
  const tierRaw = record["tier"];
  const tier = tierRaw === null ? null : readString(tierRaw);

  if (
    runId === null ||
    startedAt === null ||
    spentTokens === null ||
    spentTokens < 0 ||
    budgetTokens === null ||
    budgetTokens < 0 ||
    (tierRaw !== null && tier === null)
  ) {
    return null;
  }

  return { runId, startedAt, spentTokens, budgetTokens, tier };
}

/** The newest finished run, decoded. @param raw the engine's last run @returns the view or `null` */
function lastRunViewOf(raw: unknown): DreamStatusView["lastRun"] {
  const record = asRecord(raw);

  if (record === null) return null;

  const runId = readString(record["runId"]);
  const status = readString(record["status"]);
  const triggerSource = readString(record["triggerSource"]);
  const startedAt = readNumber(record["startedAt"]);
  const endedRaw = record["endedAt"];
  const endedAt = endedRaw === null ? null : readNumber(endedRaw);

  if (
    runId === null ||
    status === null ||
    triggerSource === null ||
    startedAt === null ||
    (endedRaw !== null && endedAt === null)
  ) {
    return null;
  }

  return { runId, status, triggerSource, startedAt, endedAt };
}

/**
 * Decode one status reading.
 *
 * `null` is a real value in both nullable members (no live run, no recorded run,
 * no eligible window), so a missing member is not read as `null`: it is a
 * malformed answer, and the page says so instead of drawing "nothing is running"
 * from a payload that never said it.
 *
 * @param raw the route's forwarded status reading
 * @returns the page's view, or `null` when the answer is not one
 */
export function dreamStatusViewOf(raw: unknown): DreamStatusView | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const enabled = readBoolean(record["enabled"]);

  if (enabled === null) return null;

  const runningRaw = record["running"];
  const running = runningRaw === null ? null : runningViewOf(runningRaw);

  if (runningRaw !== null && running === null) return null;

  const nextEligibleRaw = record["nextEligibleAt"];
  const nextEligibleAt = nextEligibleRaw === null ? null : readString(nextEligibleRaw);

  if (nextEligibleRaw !== null && nextEligibleAt === null) return null;

  const lastRunRaw = record["lastRun"];
  const lastRun = lastRunRaw === null ? null : lastRunViewOf(lastRunRaw);

  if (lastRunRaw !== null && lastRun === null) return null;

  return { enabled, running, nextEligibleAt, lastRun };
}

/**
 * Decode one resolved settings reading.
 *
 * The page draws three knobs, so only those are required to be readable; the
 * other resolved members are the route's business. A tier map whose values are
 * not booleans would make a switch draw a value nobody resolved, so it is a
 * malformed answer rather than a coerced `false`.
 *
 * @param raw the route's forwarded settings reading
 * @returns the page's view, or `null` when the answer is not one
 */
export function dreamSettingsViewOf(raw: unknown): DreamSettingsView | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const enabled = readBoolean(record["enabled"]);
  const maxPerRun = readNumber(record["maxPerRun"]);
  const tiersRaw = asRecord(record["tiers"]);

  if (enabled === null || maxPerRun === null || maxPerRun <= 0 || !Number.isInteger(maxPerRun)) {
    return null;
  }

  if (tiersRaw === null) return null;

  const tiers: Record<string, boolean> = {};

  for (const [tier, value] of Object.entries(tiersRaw)) {
    const on = readBoolean(value);

    if (on === null) return null;

    tiers[tier] = on;
  }

  return { enabled, maxPerRun, tiers };
}

/**
 * Decode one queued note.
 *
 * `lastOutcome` is optional on the engine's note (it is absent until a run
 * answers the note), so an absent or null member is `null` here; a present but
 * non-string member is malformed.
 *
 * @param raw one note as the route forwards it
 * @returns the page's view, or `null` when the answer is not one
 */
export function dreamNoteViewOf(raw: unknown): DreamNoteView | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const id = readString(record["id"]);
  const text = readString(record["text"]);
  const author = readString(record["author"]);
  const createdAt = readNumber(record["createdAt"]);
  const outcomeRaw = record["lastOutcome"];
  const lastOutcome =
    outcomeRaw === undefined || outcomeRaw === null ? null : readString(outcomeRaw);

  if (
    id === null ||
    id === "" ||
    text === null ||
    author === null ||
    author === "" ||
    createdAt === null ||
    (outcomeRaw !== undefined && outcomeRaw !== null && lastOutcome === null)
  ) {
    return null;
  }

  return { id, text, author, createdAt, lastOutcome };
}

/**
 * Decode one queue reading.
 *
 * The queue is a list, so an empty array is a measured "no notes" and the page
 * draws its empty state; anything that is not a list is an unreadable answer.
 *
 * @param raw the route's forwarded note list
 * @returns the views, or `null` when any entry is not a note
 */
export function dreamNotesViewOf(raw: unknown): readonly DreamNoteView[] | null {
  if (!Array.isArray(raw)) return null;

  const notes: DreamNoteView[] = [];

  for (const entry of raw) {
    const note = dreamNoteViewOf(entry);

    if (note === null) return null;

    notes.push(note);
  }

  return notes;
}

/**
 * Decode one removal receipt.
 *
 * `deleted: false` is a value, not an error: the queue held no note with that id.
 * The page draws it as "already gone" and re-reads the list before saying
 * anything else, so the boolean crosses untouched.
 *
 * @param raw the route's removal receipt
 * @returns the receipt, or `null` when the answer is not one
 */
export function dreamRemoveReceiptOf(raw: unknown): { readonly deleted: boolean } | null {
  const record = asRecord(raw);

  if (record === null) return null;

  const deleted = readBoolean(record["deleted"]);

  return deleted === null ? null : { deleted };
}

/**
 * The settings view to hand back when a write succeeded but its receipt was not
 * readable.
 *
 * The page discards a write's value on purpose: every save is confirmed by the
 * fresh read that follows, and only that read is drawn. This echo exists solely
 * because the page's outcome union has no receipt-only arm; carrying the request
 * back is not a claim about the resolved state, and the array/tier values are
 * the reader's own input rather than a value read from anywhere.
 *
 * @param patch the write the reader confirmed
 * @returns a view shaped from the request
 */
export function dreamSettingsEchoOfPatch(patch: DreamSettingsPatch): DreamSettingsView {
  return { enabled: patch.enabled, maxPerRun: patch.maxPerRun, tiers: patch.tiers };
}
