/**
 * The renderer route over the shell's dream data plane: eight operations, one
 * channel, and the pane claim that decides whose dream they read or touch.
 *
 * Why the route is separate from the data plane
 *   The dream data plane in the shared package owns what a dream request is: the
 *   capability names, the body a write sends, the engine's own refusal sentence
 *   and the shape of a queued note. What it cannot own is the caller. Every pane
 *   of one window arrives over the same `event.sender`, so a request that named
 *   its own agent and conversation could read or edit another agent's dream
 *   queue. This module is the attribution: the claim the pane's own bind issued
 *   is re-resolved through the same ledger and pane registry every other route
 *   uses, and the scope handed to the data plane is built from that verified
 *   claim -- never from the page. No second scope rule exists here; the claim is
 *   the whole fact, exactly as it is for the memory and topic routes beside this
 *   one.
 *
 * Why the answer is re-checked before it is returned
 *   A read or a write can outlive the claim that asked for it: the pane re-binds,
 *   the renderer reloads, or the reader switches agent. The answer still exists,
 *   but it belongs to the pane that asked, not to the one on screen now. The
 *   route re-resolves the claim after the operation settles and answers `stale`
 *   instead of delivering the reading or the receipt, so a late queue cannot be
 *   painted onto another agent and a late settings write is not attributed to a
 *   request this pane never made.
 *
 * What the route classifies
 *   A successful operation is a reading, a queued note or a removal receipt. A
 *   failed one becomes one code: `refused` when the engine declined with its own
 *   sentence, `engine-failed` when it answered with a failure rather than a
 *   value, `invalid-request` for a payload the route rejected before sending,
 *   `unavailable` when the data plane could not answer at all, `timeout` when the
 *   engine did not answer in time, `disconnected` when there was no live link,
 *   `unreadable-answer` when the answer broke its own shape, and
 *   `transport-failed` when the port threw. The engine's own words travel beside
 *   the code as `engineText` and are never parsed for control flow.
 *
 * What a run and a clear answer
 *   A manual run and a whole-queue clear take more than one round trip, and this
 *   route is where the composition's answer is shaped for the page. A started run
 *   answers a receipt carrying the engine's run id and the status and queue reads
 *   that followed it; a follow-up read that produced nothing is reported beside
 *   the receipt, never as a failed run, because the run did start. A declined run
 *   (`started: false`) is a refusal whose `engineText` is the engine's own
 *   sentence. A clear answers its count only after the queue read back empty; a
 *   refused clear or one whose confirming read failed is a refusal, so the page
 *   keeps showing the queue the engine reports rather than one it assumed.
 *
 * Why the capability name is not in this file
 *   A capability-shaped literal in a shell module is the wiring smell the
 *   capability gate rejects. This route therefore takes an action port instead of
 *   a command client: the wiring composes the shared capability names and the
 *   body spellings, and passes the eight functions here. That keeps this file
 *   testable without Electron, the client data plane or the command layer.
 */

import { DREAM_PAGE_FAILURE_KINDS } from "../../shared/channels/dream.js";
import type {
  DreamPageFailureKind,
  DreamRunClaim,
  DreamRunClearReply,
  DreamRunFailureCode,
  DreamRunFailureReply,
  DreamRunOperation,
  DreamRunPayload,
  DreamRunReadBackFailure,
  DreamRunRemoveNoteReply,
  DreamRunReply,
  DreamRunSettingsPatch,
  DreamRunStartedReply,
} from "../../shared/channels/dream.js";

/**
 * The one channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shared
 * channel catalogue declares the same name and the shell's preload allowlist must
 * carry it. The channel test asserts the two literals are equal, because a second
 * spelling in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
export const DREAM_IPC_CHANNEL = "bridge:control.dream.run" as const;

/** The eight operations this route answers, in the page's vocabulary. */
export const DREAM_IPC_OPERATIONS = [
  "readStatus",
  "readSettings",
  "writeSettings",
  "readNotes",
  "addNote",
  "removeNote",
  "runNow",
  "clearNotes",
] as const;

/** Longest agent id, conversation id, claim token or note id this route accepts. */
const MAX_ID_CHARS = 512;

/**
 * Longest note text this route forwards.
 *
 * The data plane owns the real rule (1-2000 characters after trimming) and is
 * what turns a violation into the readable refusal. The bound here only stops a
 * payload that could not be a note from travelling at all.
 */
const MAX_TEXT_CHARS = 8192;

/** The three knobs a settings write may name. */
const SETTINGS_PATCH_KEYS: ReadonlySet<string> = new Set(["enabled", "maxPerRun", "tiers"]);

/** Longest tier name a settings write may carry. */
const MAX_TIER_NAME_CHARS = 64;

/* ------------------------------------------------------------------------- */
/* The verified pane                                                         */
/* ------------------------------------------------------------------------- */

/**
 * The pair a claim verified to.
 *
 * This is what the route hands the data plane. It is never read from the page:
 * the request carries only the claim, and the pair comes from re-resolving it.
 */
export interface DreamActionScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/* ------------------------------------------------------------------------- */
/* The action this route drives                                              */
/* ------------------------------------------------------------------------- */

/** One failure the data plane settled to. */
export interface DreamActionFailure {
  /** The data plane's code; the route maps it to its own vocabulary. */
  readonly code: string;
  /** English ASCII sentence for a log or a surface; never translated. */
  readonly message: string;
  /** The engine's own sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/** What one action call settled to: the value, or a classified failure. */
export type DreamActionOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: DreamActionFailure };

/**
 * The eight action functions this route drives, composed by the wiring.
 *
 * The scope is the verified pair; the page never supplies it. Each function
 * answers a value or a classified failure and never rejects.
 */
export interface DreamActionPorts {
  readonly readStatus: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
  readonly readSettings: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
  readonly writeSettings: (
    scope: DreamActionScope,
    patch: DreamRunSettingsPatch,
  ) => Promise<DreamActionOutcome>;
  readonly readNotes: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
  readonly addNote: (
    scope: DreamActionScope,
    text: string,
    queuedNotes: number | null,
  ) => Promise<DreamActionOutcome>;
  readonly removeNote: (scope: DreamActionScope, noteId: string) => Promise<DreamActionOutcome>;
  /**
   * Start one manual run, optionally bounded to `budgetTokens`.
   *
   * `null` asks for the engine's own budget. The value is the started receipt and
   * its follow-up readings; a declined launch is a `refused` failure, because a
   * successful reply that launched nothing must never be drawn as a started run.
   */
  readonly runNow: (
    scope: DreamActionScope,
    budgetTokens: number | null,
  ) => Promise<DreamActionOutcome>;
  /**
   * Empty the whole note queue in one operation.
   *
   * The value is `{ cleared }` and the port has already read the queue back
   * empty; a refused clear or one whose confirming read failed is a failure, so
   * the page keeps the queue the engine reports.
   */
  readonly clearNotes: (scope: DreamActionScope) => Promise<DreamActionOutcome>;
}

/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** The claim a pane presents: the token and the pair it was issued for. */
export type DreamClaim = DreamRunClaim;

/** One decoded request, in the page's own vocabulary. */
export type DreamIpcRequest = DreamRunPayload;

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** The failure codes the shared channel declares, re-exported for the route's tests. */
export type DreamIpcFailureCode = DreamRunFailureCode;

/** One answer: a reading, a removal receipt, or a classified refusal. */
export type DreamIpcReply = DreamRunReply;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface DreamIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender identity and document generation, read from the sender itself. */
export interface DreamSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this route needs. */
export interface DreamClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** What the route needs from the process that owns it. */
export interface DreamIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: DreamIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: DreamClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: DreamSenderLedger;
  /** The dream action, composed by the wiring over the capability names. */
  readonly dream: DreamActionPorts;
  /** Diagnostic sink; never receives note text, a patch or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id here would change what the caller
 * asked for, and only the data plane may decide what a blank value means.
 *
 * @param value the value to read @param max the inclusive length ceiling
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * @param value any value @returns `true` for one of the route's eight operations
 */
function isOperation(value: unknown): value is DreamRunOperation {
  return typeof value === "string" && (DREAM_IPC_OPERATIONS as readonly string[]).includes(value);
}

/**
 * Read the claim a request presents.
 *
 * All three members are required: a token without its pair is not a claim, and
 * the pair is what the resolved binding is compared against.
 *
 * @param value the request's `claim` field
 * @returns the claim, or `null`
 */
function readClaim(value: unknown): DreamClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/**
 * Read one tier switch map.
 *
 * An empty map is a legitimate value (a page that draws no tier switch yet), so
 * only a non-record, a blank or over-long tier name, or a non-boolean switch is
 * refused.
 *
 * @param value the patch's `tiers` field
 * @returns the switches, or `null`
 */
function readTiers(value: unknown): Readonly<Record<string, boolean>> | null {
  if (!isRecord(value)) return null;

  const tiers: Record<string, boolean> = {};

  for (const [name, switchValue] of Object.entries(value)) {
    if (name === "" || name.length > MAX_TIER_NAME_CHARS) return null;
    if (typeof switchValue !== "boolean") return null;

    tiers[name] = switchValue;
  }

  return tiers;
}

/**
 * Read the settings write the page states.
 *
 * The three knobs are required and no other member is accepted: the page draws
 * these three, and a payload that named an engine knob the page does not control
 * would let a page write a value it never showed. The bounds here are shape
 * bounds; the data plane applies the engine's own limits and answers the
 * readable refusal.
 *
 * @param value the request's `patch` field
 * @returns the patch, or `null`
 */
function readPatch(value: unknown): DreamRunSettingsPatch | null {
  if (!isRecord(value)) return null;

  const keys = Object.keys(value);

  if (keys.length !== SETTINGS_PATCH_KEYS.size) return null;

  for (const key of keys) {
    if (!SETTINGS_PATCH_KEYS.has(key)) return null;
  }

  const enabled = value["enabled"];
  const maxPerRun = value["maxPerRun"];
  const tiers = readTiers(value["tiers"]);

  if (typeof enabled !== "boolean") return null;
  if (typeof maxPerRun !== "number" || !Number.isInteger(maxPerRun) || maxPerRun <= 0) return null;
  if (tiers === null) return null;

  return { enabled, maxPerRun, tiers };
}

/**
 * Decode one renderer payload into a dream request.
 *
 * Pure and total: any object, including a malformed one, is either a request or
 * `null`. Unknown members are ignored rather than refused -- a page may grow a
 * field before this route knows it -- but a known member of the wrong type is a
 * caller bug and refuses the whole request. Nothing about scope is read here:
 * the claim carries identity and the binding supplies the pair.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readDreamIpcRequest(raw: unknown): DreamIpcRequest | null {
  if (!isRecord(raw)) return null;

  const operation = raw["operation"];

  if (!isOperation(operation)) return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  switch (operation) {
    case "readStatus":
    case "readSettings":
    case "readNotes":
    case "clearNotes":
      return { operation, claim };
    case "writeSettings": {
      const patch = readPatch(raw["patch"]);

      return patch === null ? null : { operation, patch, claim };
    }
    case "addNote": {
      const text = raw["text"];
      const queuedNotes = raw["queuedNotes"];

      if (typeof text !== "string" || text.length > MAX_TEXT_CHARS) return null;

      if (
        queuedNotes !== undefined &&
        (typeof queuedNotes !== "number" || !Number.isInteger(queuedNotes) || queuedNotes < 0)
      ) {
        return null;
      }

      return { operation, text, ...(queuedNotes === undefined ? {} : { queuedNotes }), claim };
    }
    case "runNow": {
      const budgetTokens = raw["budgetTokens"];

      // A budget is `null` or a whole number above zero; the shared validator
      // applies the client ceiling and the sentence, so this only refuses a value
      // that could not be a budget at all before anything is claimed or sent.
      if (budgetTokens === null) return { operation, budgetTokens: null, claim };
      if (typeof budgetTokens !== "number" || !Number.isInteger(budgetTokens) || budgetTokens <= 0)
        return null;

      return { operation, budgetTokens, claim };
    }
    default: {
      const noteId = textOf(raw["noteId"], MAX_ID_CHARS);

      return noteId === null ? null : { operation, noteId, claim };
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** What one presented claim verified to. */
type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: DreamActionScope }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * Re-resolve one presented claim.
 *
 * The sender is read from the event, never from the payload: a renderer that
 * could name its own sender key could present another window's claims. A claim
 * that does not resolve is `not-claimed` (the pane must bind again); one that
 * resolves to another pair is `mismatch` (the reader may have switched panes). A
 * registry or ledger that throws is a refusal here.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender, as delivered
 * @param claim the claim the page presented
 * @returns what the claim verified to
 */
function verifyClaim(deps: DreamIpcDeps, sender: unknown, claim: DreamClaim): ClaimVerdict {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return { kind: "not-claimed" };

    const binding = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    if (binding === null) return { kind: "not-claimed" };

    if (binding.agentId !== claim.agentId || binding.conversationId !== claim.conversationId) {
      return { kind: "mismatch" };
    }

    return {
      kind: "verified",
      binding: { agentId: binding.agentId, conversationId: binding.conversationId },
    };
  } catch {
    return { kind: "not-claimed" };
  }
}

/**
 * Whether the claim that asked for an answer has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without the route
 * tracking either fact itself.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to before the send
 * @returns `true` when the answer must not be delivered to the current pane
 */
function claimMoved(
  deps: DreamIpcDeps,
  sender: unknown,
  claim: DreamClaim,
  binding: DreamActionScope,
): boolean {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return true;

    const current = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    return (
      current === null ||
      current.agentId !== binding.agentId ||
      current.conversationId !== binding.conversationId
    );
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------------- */
/* The answer                                                                */
/* ------------------------------------------------------------------------- */

/** One refusal with an English detail and the engine's words when it wrote any. */
function refusal(
  code: DreamRunFailureCode,
  detail: string,
  engineText: string | null = null,
): DreamRunFailureReply {
  return { ok: false, code, detail, engineText };
}

/**
 * Map one data-plane failure to this route's code.
 *
 * The data plane reports the command layer's own codes beside its own; a
 * timeout, a closed link and a refusal each keep a distinct branch so a surface
 * can act on the difference. An unclassified code is `unavailable`, never a
 * success: the route has no reading and must not imply one.
 *
 * @param failure the data plane's failure
 * @returns the refusal
 */
function mapFailure(failure: DreamActionFailure): DreamRunFailureReply {
  switch (failure.code) {
    case "invalid-input":
    case "invalid-request":
      return refusal("invalid-request", failure.message);
    case "queue-full":
    case "refused":
    case "REJECTED":
      return refusal("refused", failure.message, failure.engineText);
    case "engine-failed":
    case "command-failed":
      return refusal("engine-failed", failure.message, failure.engineText);
    case "unreadable-answer":
    case "malformed-reply":
    case "MALFORMED_RESPONSE":
      return refusal("unreadable-answer", failure.message, failure.engineText);
    case "timeout":
    case "TIMEOUT":
      return refusal("timeout", failure.message);
    case "disconnected":
    case "NOT_CONNECTED":
    case "SEND_FAILED":
    case "COMMAND_CHANNEL_UNAVAILABLE":
    case "AUTH_FAILED":
      return refusal("disconnected", failure.message);
    case "unavailable":
      return refusal("unavailable", failure.message);
    default:
      // A code this route does not classify is still a failure the surface must
      // not read as an empty queue or an empty settings snapshot.
      return refusal("unavailable", failure.message, failure.engineText);
  }
}

/**
 * Read one reading out of a successful outcome.
 *
 * The reading is forwarded untouched: its fields belong to the data plane, and
 * the page layer decodes the ones it draws. Only an absent value is refused, so
 * a missing reading cannot be drawn as "nothing is running".
 *
 * @param operation the operation that was asked
 * @param value the data plane's value
 * @returns the reply, or the refusal
 */
function readingReply<
  Operation extends "readStatus" | "readSettings" | "readNotes" | "writeSettings" | "addNote",
>(
  operation: Operation,
  value: unknown,
):
  | { readonly ok: true; readonly operation: Operation; readonly reading: unknown }
  | DreamRunFailureReply {
  if (value === undefined || value === null) {
    return refusal("unreadable-answer", "the dream answer carried no reading");
  }

  return { ok: true, operation, reading: value };
}

/**
 * Read one removal receipt out of a successful outcome.
 *
 * `deleted: false` is a value, not an error: the queue held no note with that id.
 *
 * @param value the data plane's value
 * @returns the receipt reply, or the refusal
 */
function removalReply(value: unknown): DreamRunRemoveNoteReply | DreamRunFailureReply {
  if (!isRecord(value)) {
    return refusal("unreadable-answer", "the dream answer carried no removal receipt");
  }

  const deleted = value["deleted"];

  if (typeof deleted !== "boolean") {
    return refusal("unreadable-answer", "the dream answer carried no removal receipt");
  }

  return { ok: true, operation: "removeNote", receipt: { deleted } };
}

/** The refusal when a started run's answer is not a receipt. */
const RUN_RECEIPT_TEXT = "the dream answer carried no run receipt";

/** The refusal when a clear's answer is not a receipt. */
const CLEAR_RECEIPT_TEXT = "the dream answer carried no clear receipt";

/** @param value any value @returns whether it is one of the page's failure classes */
function isPageFailureKind(value: unknown): value is DreamPageFailureKind {
  return (
    typeof value === "string" && (DREAM_PAGE_FAILURE_KINDS as readonly string[]).includes(value)
  );
}

/**
 * Read one follow-up read's failure out of a started run's receipt.
 *
 * @param value the receipt's member
 * @returns the failure, or `null` when it is not one
 */
function readBackFailureOf(value: unknown): DreamRunReadBackFailure | null {
  if (!isRecord(value)) return null;

  const kind = value["kind"];
  const message = value["message"];
  const engineText = value["engineText"];

  if (!isPageFailureKind(kind)) return null;
  if (typeof message !== "string" || message === "") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { kind, message, engineText: engineText === null ? null : engineText };
}

/**
 * Read one started run's receipt out of a successful outcome.
 *
 * The `started: true` arm is the only one this decoder accepts: a declined run is
 * answered as a refusal by the composition, and a success that claimed to have
 * started nothing would be the one answer this path exists to prevent.
 *
 * @param value the data plane's value
 * @returns the receipt reply, or the refusal
 */
function runReply(value: unknown): DreamRunStartedReply | DreamRunFailureReply {
  if (!isRecord(value) || value["started"] !== true) {
    return refusal("unreadable-answer", RUN_RECEIPT_TEXT);
  }

  const runId = value["runId"];

  if (runId !== null && typeof runId !== "string") {
    return refusal("unreadable-answer", RUN_RECEIPT_TEXT);
  }

  const status = value["status"];

  if (status !== null && !isRecord(status)) {
    return refusal("unreadable-answer", RUN_RECEIPT_TEXT);
  }

  const notes = value["notes"];

  if (notes !== null && !Array.isArray(notes)) {
    return refusal("unreadable-answer", RUN_RECEIPT_TEXT);
  }

  const rawFailures = value["readBackFailures"];

  if (!Array.isArray(rawFailures)) {
    return refusal("unreadable-answer", RUN_RECEIPT_TEXT);
  }

  const readBackFailures: DreamRunReadBackFailure[] = [];

  for (const entry of rawFailures) {
    const failure = readBackFailureOf(entry);

    if (failure === null) return refusal("unreadable-answer", RUN_RECEIPT_TEXT);

    readBackFailures.push(failure);
  }

  return {
    ok: true,
    operation: "runNow",
    receipt: { started: true, runId, status, notes, readBackFailures },
  };
}

/**
 * Read one whole-queue clear's receipt out of a successful outcome.
 *
 * The count is a receipt of the atomic rewrite, and `0` is a successful "already
 * empty": the composition answered it only after reading the queue back empty.
 *
 * @param value the data plane's value
 * @returns the receipt reply, or the refusal
 */
function clearReply(value: unknown): DreamRunClearReply | DreamRunFailureReply {
  if (!isRecord(value)) {
    return refusal("unreadable-answer", CLEAR_RECEIPT_TEXT);
  }

  const cleared = value["cleared"];

  if (typeof cleared !== "number" || !Number.isInteger(cleared) || cleared < 0) {
    return refusal("unreadable-answer", CLEAR_RECEIPT_TEXT);
  }

  return { ok: true, operation: "clearNotes", receipt: { cleared } };
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/** The refusal when the payload is not a dream request with a claim. */
const BAD_REQUEST_TEXT = "the request is not a dream operation with a readable claim";

/** The refusal for a sender or claim this process does not know. */
const NOT_CLAIMED_TEXT = "the dream request presents no current pane claim";

/** The refusal for a claim that resolves to another pair. */
const CLAIM_MISMATCH_TEXT = "the claim does not name the agent and conversation it was issued for";

/** The refusal for an answer that outlived its claim. */
const STALE_TEXT = "the pane changed while the dream request was out";

/** The refusal when the action threw instead of answering. */
const ACTION_FAILED_TEXT = "the dream action failed before it could answer";

/** The route's handler, as a plain function over the injected ports. */
export type DreamRoute = (event: unknown, raw?: unknown) => Promise<DreamIpcReply>;

/**
 * Run one operation once and answer with its reading, receipt or refusal.
 *
 * One attempt, no retry: a silent retry on a read is a second round trip the page
 * did not ask for, and a retried append is a second note. A throwing port is a
 * classified failure, never an exception escaping the IPC handler.
 *
 * @param deps the host ports
 * @param request the decoded page request
 * @param scope the pair the claim verified to
 * @returns the reply before the late-answer re-check
 */
async function runOperation(
  deps: DreamIpcDeps,
  request: DreamIpcRequest,
  scope: DreamActionScope,
): Promise<DreamIpcReply> {
  const port = deps.dream;

  try {
    switch (request.operation) {
      case "readStatus": {
        const outcome = await port.readStatus(scope);

        return outcome.ok ? readingReply("readStatus", outcome.value) : mapFailure(outcome.failure);
      }
      case "readSettings": {
        const outcome = await port.readSettings(scope);

        return outcome.ok
          ? readingReply("readSettings", outcome.value)
          : mapFailure(outcome.failure);
      }
      case "readNotes": {
        const outcome = await port.readNotes(scope);

        return outcome.ok ? readingReply("readNotes", outcome.value) : mapFailure(outcome.failure);
      }
      case "writeSettings": {
        const outcome = await port.writeSettings(scope, request.patch);

        return outcome.ok
          ? readingReply("writeSettings", outcome.value)
          : mapFailure(outcome.failure);
      }
      case "addNote": {
        const outcome = await port.addNote(scope, request.text, request.queuedNotes ?? null);

        return outcome.ok ? readingReply("addNote", outcome.value) : mapFailure(outcome.failure);
      }
      case "runNow": {
        const outcome = await port.runNow(scope, request.budgetTokens);

        return outcome.ok ? runReply(outcome.value) : mapFailure(outcome.failure);
      }
      case "clearNotes": {
        const outcome = await port.clearNotes(scope);

        return outcome.ok ? clearReply(outcome.value) : mapFailure(outcome.failure);
      }
      default: {
        const outcome = await port.removeNote(scope, request.noteId);

        return outcome.ok ? removalReply(outcome.value) : mapFailure(outcome.failure);
      }
    }
  } catch {
    return refusal("transport-failed", ACTION_FAILED_TEXT);
  }
}

/**
 * Build the route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports
 * @returns the handler the channel answers with
 */
export function createDreamRoute(deps: DreamIpcDeps): DreamRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readDreamIpcRequest(raw);

    if (request === null) {
      log("dream.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("dream.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("dream.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    const reply = await runOperation(deps, request, verdict.binding);

    // The answer belongs to the pane that asked. If that pane moved while the
    // operation was out, the reading is dropped rather than handed to the pane
    // now on screen; the surface is told to ask again.
    if (claimMoved(deps, sender, request.claim, verdict.binding)) {
      log("dream.stale", { operation: request.operation });

      return refusal("stale", STALE_TEXT);
    }

    return reply;
  };
}

/**
 * Register the channel and return the unregister.
 *
 * @param deps the `ipcMain` pair and the route's own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerDreamIpc(deps: DreamIpcDeps): () => void {
  const route = createDreamRoute(deps);

  deps.ipc.handle(DREAM_IPC_CHANNEL, (event, raw) => route(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(DREAM_IPC_CHANNEL);
  };
}
