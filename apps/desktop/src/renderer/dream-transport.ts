/**
 * The renderer's calls into the dream route: three reads, one settings write, the
 * two queue mutations, and the two writes that take more than one round trip.
 *
 * Why this is a module rather than a call site
 *   The dream page reads a status, resolved settings and a note queue, and it
 *   writes the settings, the queue, one manual run and one whole-queue clear. All
 *   eight paths are one channel and one payload shape; re-deriving them per page
 *   would make a second spelling of the route's vocabulary, which the preload's
 *   exact-string allowlist would refuse at the worst possible moment. This module
 *   is the single call site.
 *
 * Why the claim is read at call time
 *   A claim is issued by one pane's bind and means nothing for another pane. The
 *   host that owns the pane hands in a provider instead of a value, so a re-bind
 *   between two requests presents the current claim rather than the one that was
 *   live when the transport was built. A provider that answers `null`, or a claim
 *   with no usable token or pair, is the same fact: nothing here can be
 *   attributed, so every verb answers the route's own `not-claimed` code and no
 *   request leaves the window.
 *
 * Why the payload is spelled the way the route decodes it
 *   The route's decoder reads `operation`, `claim`, `patch`, `text`,
 *   `queuedNotes` and `noteId`. The members keep that spelling here because the
 *   decoder is the contract: a payload this module sends is a payload the route
 *   accepts, and a drift fails to compile at the call site.
 *
 * Why every failure is a value
 *   A rejected invoke is a wiring fault (the channel is not allowed, or the
 *   preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 *
 * Why the answer is checked per operation
 *   A reply names the operation it belongs to, and a page that asked for the
 *   queue must not be handed the settings. So the reply's discriminator is
 *   compared with the request, and its reading must be the kind that operation
 *   answers: a note list is a list, the rest are records, and a removal answers
 *   a receipt with a boolean. Anything else is `unreadable-answer` rather than a
 *   coerced value.
 */

import {
  DREAM_RUN_CHANNEL,
  DREAM_RUN_FAILURE_CODES,
  type DreamRunClaim,
  type DreamRunFailureCode,
  type DreamRunOperation,
} from "../shared/channels/dream.js";
import {
  DREAM_PAGE_NO_CLAIM_SENTENCE,
  type DreamPageTransport,
  type DreamTransportFailure,
  type DreamTransportFailureCode,
  type DreamTransportReply,
} from "./dream-page-state.js";

/** The one member of the preload surface this module uses. */
export type DreamInvoke = (channel: string, payload?: unknown) => Promise<unknown>;

/** What the transport needs to reach one pane's dream data. */
export interface DreamTransportOptions {
  /** The preload's invoke; the host passes the bridge function itself. */
  readonly invoke: DreamInvoke;
  /**
   * The claim this pane holds right now, or `null` when none is issued.
   *
   * Read on every call rather than cached: a re-bind moves the claim while the
   * pane stays the same, and a stale token would be refused by the route.
   */
  readonly claimOf: () => DreamRunClaim | null;
  /** Diagnostic sink; codes only, never a note's text or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The sentence for a call that could not reach the channel at all. */
const UNREACHABLE_TEXT = "the dream channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the dream answer could not be read";

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is DreamRunFailureCode {
  return (
    typeof value === "string" && (DREAM_RUN_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/**
 * Build one classified failure with no engine sentence.
 *
 * @param code the route's code @param detail the English sentence to show
 * @returns the failure
 */
function failure(code: DreamTransportFailureCode, detail: string): DreamTransportFailure {
  return { ok: false, code, detail, engineText: null };
}

/**
 * Read one classified refusal out of an answer.
 *
 * The members are read strictly: a code this route does not answer, a non-string
 * detail or an `engineText` that is neither text nor `null` is not a refusal this
 * surface can show, so the caller turns it into `unreadable-answer` instead.
 *
 * @param value the answer's record
 * @returns the failure, or `null` when the shape is not one
 */
function readFailure(value: Record<string, unknown>): DreamTransportFailure | null {
  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/**
 * Read one successful answer as the operation's own reply.
 *
 * A removal, a manual run and a whole-queue clear answer a receipt; the two reads
 * that follow a run and a clear travel inside that receipt, and the container's
 * decoders read them. Everything else answers a reading: a note list is a list,
 * the rest are records.
 *
 * @param value the answer's record
 * @param operation the operation this call asked for
 * @returns the reply, or `null` when the reading is not that operation's
 */
function readSuccess(
  value: Record<string, unknown>,
  operation: DreamRunOperation,
): DreamTransportReply | null {
  if (value["operation"] !== operation) return null;

  if (operation === "removeNote") {
    const receipt = value["receipt"];

    if (!isRecord(receipt) || typeof receipt["deleted"] !== "boolean") return null;

    return { ok: true, reading: { deleted: receipt["deleted"] } };
  }

  if (operation === "runNow" || operation === "clearNotes") {
    const receipt = value["receipt"];

    return isRecord(receipt) ? { ok: true, reading: receipt } : null;
  }

  const reading = value["reading"];

  if (operation === "readNotes") {
    return Array.isArray(reading) ? { ok: true, reading } : null;
  }

  return isRecord(reading) ? { ok: true, reading } : null;
}

/**
 * Read one answer into the reply for the operation that was asked.
 *
 * @param value what `invoke` returned
 * @param operation the operation this call asked for
 * @returns the reply, or `null` when the answer is not that operation's own
 */
function readReply(value: unknown, operation: DreamRunOperation): DreamTransportReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;
  if (!value["ok"]) return readFailure(value);

  return readSuccess(value, operation);
}

/**
 * Whether one provider answer names everything a request needs.
 *
 * A claim with an empty token or an empty id cannot resolve in the main process,
 * so sending it would only produce the route's own `not-claimed` after a round
 * trip. It is answered here instead, with the same code and a true sentence.
 *
 * @param claim the provider's answer, or `null`
 * @returns the claim when it is usable, else `null`
 */
function usableClaim(claim: DreamRunClaim | null): DreamRunClaim | null {
  if (claim === null) return null;

  const usable =
    claim.token.trim() !== "" && claim.agentId.trim() !== "" && claim.conversationId.trim() !== "";

  return usable ? claim : null;
}

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the invoke, the claim provider and an optional diagnostic sink
 * @returns the handle a host keeps for one pane
 */
export function createDreamTransport(options: DreamTransportOptions): DreamPageTransport {
  const log = options.log ?? ((): void => undefined);

  /**
   * Read the pane's claim without letting a broken provider escape as a rejection.
   *
   * @returns the usable claim, or `null`
   */
  function claimOrNull(): DreamRunClaim | null {
    try {
      return usableClaim(options.claimOf());
    } catch {
      return null;
    }
  }

  /**
   * Send one request and classify what came back.
   *
   * One attempt, no retry: a silent retry on an append is a second note, and a
   * retry on a removal is a second receipt the reader never asked for.
   *
   * @param operation the operation the payload asks for
   * @param body the operation's own members, without the claim
   * @param logCode the code to log when the answer is unreadable
   * @returns the reply, never a rejection
   */
  async function send(
    operation: DreamRunOperation,
    body: Record<string, unknown>,
    logCode: string,
  ): Promise<DreamTransportReply> {
    const claim = claimOrNull();

    if (claim === null) {
      log("dream.claim-missing");

      return failure("not-claimed", DREAM_PAGE_NO_CLAIM_SENTENCE);
    }

    let raw: unknown;

    try {
      raw = await options.invoke(DREAM_RUN_CHANNEL, { operation, ...body, claim });
    } catch {
      log("dream.invoke-rejected");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    const reply = readReply(raw, operation);

    if (reply === null) {
      log(logCode);

      return failure("unreadable-answer", UNREADABLE_TEXT);
    }

    return reply;
  }

  return {
    readStatus: () => send("readStatus", {}, "dream.read-status.unreadable-answer"),

    readSettings: () => send("readSettings", {}, "dream.read-settings.unreadable-answer"),

    readNotes: () => send("readNotes", {}, "dream.read-notes.unreadable-answer"),

    writeSettings: (patch) =>
      send("writeSettings", { patch }, "dream.write-settings.unreadable-answer"),

    addNote: (text, queuedNotes) =>
      send(
        "addNote",
        queuedNotes === null ? { text } : { text, queuedNotes },
        "dream.add-note.unreadable-answer",
      ),

    removeNote: (noteId) => send("removeNote", { noteId }, "dream.remove-note.unreadable-answer"),

    runNow: (budgetTokens) => send("runNow", { budgetTokens }, "dream.run-now.unreadable-answer"),

    clearNotes: () => send("clearNotes", {}, "dream.clear-notes.unreadable-answer"),
  };
}
