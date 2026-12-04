/**
 * Reading the three compaction replies into the shared model.
 *
 * What arrives here
 *   A command reply: on success the decoded answer, on refusal the command
 *   layer's classification plus the engine's sentence. The reading is done once,
 *   here, so both shells show the same picker and the same receipt and neither
 *   re-derives a row or a failure.
 *
 * Why an empty row table is reported as "nothing to compact"
 *   The engine answers a prepare on a conversation with no messages with a
 *   success and zero rows. Success is the transport's verdict, not a preview: a
 *   picker with no row has nothing to offer, and the commit that follows is a
 *   no-op. The same outcome also arrives as a refusal whose sentence begins
 *   "Nothing to trim:", so both spellings become one kind and a surface shows
 *   one state instead of recognising two.
 *
 *   The two spellings differ in one fact this module must not drop. A successful
 *   prepare with zero rows still carries a `prepare_id`, so the engine holds a
 *   pending preview for it; the refusal spelling names no handle at all. The
 *   zero-row answer therefore reports the handle it received on the failure's
 *   `pendingPrepareId`, and the caller releases it with a cancel. Dropping it
 *   would leave the handle pending until it expires, and every `/compact` in
 *   that window would be answered as busy for a run that is not running.
 *
 * Why the engine's sentence is recovered from the refusal detail
 *   The engine client classifies a refused answer as a refusal and, in this
 *   build, folds the engine's sentence into the human `detail` behind its own
 *   fixed prefix instead of copying it to `engineText`. The reader prefers
 *   `engineText` when it is present and otherwise removes exactly that prefix,
 *   keeping the remainder byte-for-byte. Recovering the sentence is what lets a
 *   surface quote the engine verbatim; the prefix removed is this repository's
 *   prose, never the engine's.
 *
 * Why classification is anchored prefixes, not substring search
 *   A compaction answer has no machine error code: the engine's sentence is the
 *   only discriminator it sends. The patterns below are anchored to the
 *   sentence's start (or its fixed grammar) and were taken from the engine's own
 *   output. A substring match would classify an unrelated sentence that merely
 *   mentions a block index, so none is used. This is a deliberate, narrow
 *   exception to the rule that engine text is not branched on, and it exists
 *   because the required distinctions have no other carrier on the wire. Two of
 *   the sentences the classifier recognises are not faults - "Nothing to trim:"
 *   and "Cancelled:" - which is why they get their own kinds rather than being
 *   painted as unknown by default.
 *
 * Why an unreadable answer is a failure and not a throw
 *   A caller renders a state from a value; a reject would have to be caught at
 *   every call site and the classifications would then be re-invented there.
 *   A shape this module cannot read becomes `unknown`, with no invented facts.
 */

import type { CommandReply } from "../command/types.js";

import type {
  CompactionBlockView,
  CompactionFailure,
  CompactionFailureKind,
  CompactionPhase,
  CompactionPreviewView,
  CompactionReceiptView,
} from "./types.js";

/** The prefix this repository writes before the engine's sentence in `detail`. */
const REFUSAL_PREFIX = /^the engine refused request [^:]+: /;

/** The engine's leading token for a handle that is no longer pending. */
const PREPARE_EXPIRED = "prepare_expired:";

/** The engine's leading token for a run whose backend cannot compact. */
const NOT_SUPPORTED = "not_supported:";

/** The local backend's refusal when its compaction hook is not implemented. */
const BACKEND_WITHOUT_COMPACTION = "Compaction is not supported by this backend yet";

/** The engine's sentence when one conversation already has a run in flight. */
const BUSY = "A compaction is already running for this conversation.";

/** The engine's two sentences for a conversation with nothing worth folding. */
const NOTHING_TO_TRIM = "Nothing to trim:";

/** The engine's sentence when a run stopped and left the context unchanged. */
const CANCELLED = "Cancelled:";

/** The engine's fixed grammar for a commit that named a missing row. */
const OUT_OF_RANGE = /^block_index \d+ is out of range: /;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a finite number */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Whether a value is a whole number at or above one the field's domain allows.
 *
 * The counted fields in a preview row are counts and a 1-based row number, so a
 * fraction is not a value this side can render or send back: `index: 1.5` would
 * sort between two rows and `message_count: 0.5` would say half a message
 * exists. Rejecting it here is what keeps every number downstream a number the
 * engine could actually have meant.
 *
 * @param value any value
 * @param minimum the lowest value the field's domain allows
 * @returns whether it is an integer at or above `minimum`
 */
function isWholeNumberAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum;
}

/**
 * One nullable text field, distinguishing "stated empty" from "not there".
 *
 * @param value any value
 * @returns the string, `null` when absent, `undefined` when it is not text
 */
function textOrNull(value: unknown): string | null | undefined {
  if (value === null || value === undefined) return null;

  return typeof value === "string" ? value : undefined;
}

/**
 * One nullable creator field.
 *
 * @param value any value
 * @returns the creator, `null` when absent, `undefined` when unrecognised
 */
function creatorOrNull(value: unknown): CompactionBlockView["createdBy"] | undefined {
  if (value === null || value === undefined) return null;

  return value === "agent" || value === "user" || value === "summarizer" ? value : undefined;
}

/**
 * One row of the preview table.
 *
 * `index` is the row's own 1-based number and `message_count`/`tokens` are
 * counts, so each is required to be a whole number in its domain rather than
 * merely finite: a fraction or a zero row number is not a row any surface could
 * draw or send back.
 *
 * @param value any value
 * @returns the row, or `undefined` when a field it needs is unreadable
 */
function readBlock(value: unknown): CompactionBlockView | undefined {
  if (!isRecord(value)) return undefined;

  const index = value["index"];
  const messageCount = value["message_count"];
  const tokens = value["tokens"];
  const startsAt = value["starts_at"];
  const boundary = value["boundary_message_id"];
  const title = textOrNull(value["title"]);
  const createdBy = creatorOrNull(value["created_by"]);

  if (!isWholeNumberAtLeast(index, 1)) return undefined;
  if (!isWholeNumberAtLeast(messageCount, 0)) return undefined;
  if (!isWholeNumberAtLeast(tokens, 0)) return undefined;
  if (typeof startsAt !== "string") return undefined;
  if (title === undefined || createdBy === undefined) return undefined;

  return {
    index,
    ...(typeof boundary === "string" && boundary.trim() !== ""
      ? { boundaryMessageId: boundary }
      : {}),
    title,
    createdBy,
    messageCount,
    tokens,
    startsAt,
    sparse: messageCount <= 1,
  };
}

/**
 * The whole preview table.
 *
 * A table whose rows repeat a number is not a table this side can send an index
 * back for: a commit names a row by `index`, so two rows carrying the same one
 * make the request ambiguous, and a picker that keys its rows by `index` would
 * draw one row where the engine counted two. Rejecting the whole reply turns an
 * ambiguous answer into `unknown` rather than a preview whose pick cannot be
 * expressed.
 *
 * @param value any value
 * @returns the rows, or `undefined` when any row is unreadable or numbered twice
 */
function readBlocks(value: unknown): CompactionBlockView[] | undefined {
  if (!Array.isArray(value)) return undefined;

  const blocks: CompactionBlockView[] = [];
  const seen = new Set<number>();

  for (const raw of value) {
    const block = readBlock(raw);
    if (block === undefined) return undefined;
    if (seen.has(block.index)) return undefined;

    seen.add(block.index);
    blocks.push(block);
  }

  return blocks;
}

/**
 * Whether the engine reported a degraded summary, and which kind.
 *
 * The kind is more specific than the flag, so a recognised kind wins even if
 * the flag is stale; a flag without a recognised kind still warns.
 *
 * @param report the answer's preview block
 * @returns the degraded state
 */
function readDegraded(report: Record<string, unknown>): CompactionPreviewView["degraded"] {
  const kind = report["degraded_kind"];

  if (kind === "refusal" || kind === "format") return kind;

  return report["degraded"] === true ? "unknown" : null;
}

/**
 * The engine's default pick, when the preview can actually show it.
 *
 * @param value the answer's `suggestion_index`
 * @param blocks the preview table
 * @returns the index, or `null` when no row carries it
 */
function readSuggestion(value: unknown, blocks: readonly CompactionBlockView[]): number | null {
  if (!isFiniteNumber(value)) return null;

  return blocks.some((block) => block.index === value) ? value : null;
}

/**
 * The preview a successful prepare carries.
 *
 * @param data the decoded answer
 * @returns the view, or `undefined` when a fact it cannot invent is missing
 */
function readPreview(data: unknown): CompactionPreviewView | undefined {
  if (!isRecord(data)) return undefined;

  const prepareId = data["prepare_id"];
  if (typeof prepareId !== "string" || prepareId.length === 0) return undefined;

  const report = data["topic_report"];
  if (!isRecord(report)) return undefined;

  const blocks = readBlocks(report["blocks"]);
  if (blocks === undefined) return undefined;

  const model = report["model"];
  const overview = report["overview"];
  if (typeof model !== "string" || typeof overview !== "string") return undefined;

  return {
    prepareId,
    model,
    overview,
    blocks,
    suggestionIndex: readSuggestion(report["suggestion_index"], blocks),
    degraded: readDegraded(report),
  };
}

/**
 * One nullable string list from a receipt.
 *
 * `null` covers both "the answer did not carry a list" and "the list was not a
 * list of strings": in both cases this side does not know what was folded, and
 * saying it knows nothing is truer than reporting a list it could not read.
 *
 * @param value any value
 * @returns the list, or `null`
 */
function readStringList(value: unknown): readonly string[] | null {
  if (value === null || value === undefined) return null;
  if (!Array.isArray(value)) return null;

  const list: string[] = [];

  for (const item of value) {
    if (typeof item !== "string") return null;
    list.push(item);
  }

  return list;
}

/**
 * One nullable count from a receipt.
 *
 * A stated zero stays zero; only an absent or unreadable value becomes `null`.
 *
 * @param value any value
 * @returns the number, or `null` when it was not stated as a finite number
 */
function readCount(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

/**
 * The title of the row this commit asked for.
 *
 * @param report the answer's preview block
 * @param index the row the request named, or `null` when it named none
 * @returns the row's title when the table still has that row, else `null`
 */
function readRequestedTitle(report: Record<string, unknown>, index: number | null): string | null {
  if (index === null) return null;

  const blocks = report["blocks"];
  if (!Array.isArray(blocks)) return null;

  for (const raw of blocks) {
    const block = readBlock(raw);

    if (block !== undefined && block.index === index) return block.title;
  }

  return null;
}

/**
 * The receipt a successful commit carries.
 *
 * @param data the decoded answer
 * @param requestedBlockIndex the row the commit named, or `null` for the rate
 * @returns the view, or `undefined` when even "did anything happen" is unreadable
 */
function readReceipt(
  data: unknown,
  requestedBlockIndex: number | null,
): CompactionReceiptView | undefined {
  if (!isRecord(data)) return undefined;

  const report = data["topic_report"];
  if (!isRecord(report)) return undefined;

  const applied = report["applied"];
  if (!isRecord(applied)) return undefined;

  const executed = applied["executed"];
  if (typeof executed !== "boolean") return undefined;

  return {
    executed,
    foldedTopics: readStringList(applied["folded_topics"]),
    messagesBefore: readCount(applied["messages_before"]),
    messagesAfter: readCount(applied["messages_after"]),
    requestedTitle: readRequestedTitle(report, requestedBlockIndex),
  };
}

/**
 * The engine's sentence inside one refusal.
 *
 * @param reply the refusal
 * @returns the sentence, or `null` when the refusal carried none
 */
function engineTextOf(reply: Extract<CommandReply, { ok: false }>): string | null {
  if (typeof reply.engineText === "string") return reply.engineText;

  const detail = reply.detail;
  if (typeof detail !== "string") return null;

  const match = REFUSAL_PREFIX.exec(detail);

  return match === null ? null : detail.slice(match[0].length);
}

/**
 * Classify one engine sentence.
 *
 * @param engineText the engine's sentence, or `null` when it said nothing
 * @returns the failure kind
 */
function classify(engineText: string | null): CompactionFailureKind {
  if (engineText === null) return "unknown";
  if (engineText.startsWith(NOTHING_TO_TRIM)) return "nothing-to-compact";
  if (engineText.startsWith(CANCELLED)) return "cancelled";
  if (engineText.startsWith(PREPARE_EXPIRED)) return "prepare-expired";
  if (OUT_OF_RANGE.test(engineText)) return "block-index-out-of-range";
  if (engineText.startsWith(NOT_SUPPORTED)) return "backend-unsupported";
  if (engineText === BACKEND_WITHOUT_COMPACTION) return "backend-unsupported";
  if (engineText.startsWith(BUSY)) return "busy";

  return "unknown";
}

/**
 * Fold a refused reply into a failure.
 *
 * @param reply the refusal
 * @returns the failure, with the engine's sentence kept verbatim
 */
function failureOf(reply: Extract<CommandReply, { ok: false }>): CompactionFailure {
  const engineText = engineTextOf(reply);

  return { kind: classify(engineText), commandCode: reply.code, engineText };
}

/**
 * An outcome this side judged, with no command code and no engine sentence.
 *
 * @param kind the outcome kind
 * @param pendingPrepareId the handle this outcome leaves pending, when a prepare
 *   produced one it will not use; omitted when nothing is pending
 * @returns the failure-shaped value the failed arm carries
 */
function localFailure(kind: CompactionFailureKind, pendingPrepareId?: string): CompactionFailure {
  const failure: CompactionFailure = { kind, commandCode: null, engineText: null };

  // Left absent rather than set to `undefined`: the field means "a handle the
  // engine still holds", and a present-but-empty one would read as a fact.
  return pendingPrepareId === undefined ? failure : { ...failure, pendingPrepareId };
}

/**
 * Wrap one failure as the failed phase.
 *
 * @param failure the failure
 * @returns the phase
 */
function failed(failure: CompactionFailure): CompactionPhase {
  return { kind: "failed", failure };
}

/**
 * Read a prepare answer.
 *
 * @param reply the command reply
 * @returns the preview, or the failure that explains why there is none
 */
export function parseCompactionPrepareReply(reply: CommandReply): CompactionPhase {
  if (!reply.ok) return failed(failureOf(reply));
  if (reply.completion !== "answered") return failed(localFailure("unknown"));

  const preview = readPreview(reply.data);
  if (preview === undefined) return failed(localFailure("unknown"));

  if (preview.blocks.length === 0) {
    // The reply named a handle, and the engine holds it pending until it expires
    // or is released. This is still `nothing-to-compact` -- the panel draws one
    // outcome, not an empty picker -- but the failure carries the handle so the
    // caller can cancel it. A handle dropped here is a preview nobody can reach
    // and a `/compact` answered as busy for a run that is not running.
    return failed(localFailure("nothing-to-compact", preview.prepareId));
  }

  return { kind: "preview", preview };
}

/**
 * Read a commit answer.
 *
 * @param reply the command reply
 * @param requestedBlockIndex the row the commit named, or `null` for the rate
 * @returns the receipt, or the failure that explains why there is none
 */
export function parseCompactionCommitReply(
  reply: CommandReply,
  requestedBlockIndex: number | null,
): CompactionPhase {
  if (!reply.ok) return failed(failureOf(reply));
  if (reply.completion !== "answered") return failed(localFailure("unknown"));

  const receipt = readReceipt(reply.data, requestedBlockIndex);
  if (receipt === undefined) return failed(localFailure("unknown"));

  return { kind: "receipt", receipt };
}

/**
 * Read a cancel answer.
 *
 * A cancellation that found nothing pending is reported by the engine as a
 * failed call and reaches the `prepare-expired` branch above. The protocol also
 * allows the same fact as a successful answer with `cancelled: false`; that
 * shape is read the same way rather than as an unknown failure.
 *
 * @param reply the command reply
 * @returns the idle phase, or the failure that explains why nothing was dropped
 */
export function parseCompactionCancelReply(reply: CommandReply): CompactionPhase {
  if (!reply.ok) return failed(failureOf(reply));
  if (reply.completion !== "answered") return failed(localFailure("unknown"));

  const data = reply.data;
  if (!isRecord(data)) return failed(localFailure("unknown"));

  const cancelled = data["cancelled"];
  if (cancelled === true) return { kind: "idle" };
  if (cancelled === false) return failed(localFailure("prepare-expired"));

  return failed(localFailure("unknown"));
}
