/**
 * The passive-recall settings actions: the lexical half of `/recall`.
 *
 * ## Why this module exists beside `recall-settings.ts`
 *
 * The engine has two recall features with two independent settings sources, and
 * conflating them is what made the GUI's `/recall` words act on the wrong one:
 *
 * - **This module — passive recall.** Ten scalar knobs (`enabled`, the wall-clock
 *   budget, the dedup window, the limits, the excerpt sizes, the score floor,
 *   the diversity and display modes). It is what `settings.getRecallSettings` /
 *   `settings.setRecallSettings` read and write, and it is what a real turn
 *   consults.
 * - **`recall-settings.ts` — the vector index.** The embedding switch, model,
 *   space, build and cancel, behind `embedding_*`. Its switch is a different
 *   fact from `enabled` here.
 *
 * `weight` and `depth`, which the terminal's `/recall config` prints beside the
 * eight scalar keys, belong to the vector index: they are read from its status
 * snapshot and written by its connect patch. They are deliberately absent from
 * this module's patch and snapshot, so a caller cannot write one through the
 * lexical verb and believe it took effect.
 *
 * ## The rules this module keeps
 *
 * - **A write is proved by a read, never by its receipt.** `write` sends the
 *   patch and then reads the settings back; the value it hands out is that
 *   readback. A readback that fails reports the effect as unknown rather than
 *   echoing the request.
 * - **A malformed answer is a failure, not defaults.** Every scalar is required
 *   on the wire; a successful reply with a missing or unreadable field is
 *   `malformed-reply`, so a page never shows values the engine did not state.
 * - **A refusal is classified.** The engine's "no runtime port for this scope"
 *   token is `runtime-unavailable`, an explicit `success: false` is `refused`,
 *   and the host's own timeout or closed channel passes through as
 *   `command-failed`.
 * - **`now` is a dry run and says so.** The answer carries the passages a real
 *   turn would inject and the verdict; nothing here may call it an injection.
 *
 * No wire id, frame type or event name appears below: each action names a
 * capability, and the send path resolves the wire.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import type { EngineClientErrorCode } from "./errors.js";
import { asRecord, readCount, readRatio, readText } from "./recall-evidence.js";
import {
  RECALL_NO_RUNTIME_PORT,
  type RecallCommandPort,
  type RecallScope,
  type RecallSettingsFailure,
  type RecallSettingsFailureReason,
  type RecallSettingsResult,
} from "./recall-settings.js";

/* Vocabulary ---------------------------------------------------------------- */

/** The diversity modes the engine accepts for the eight scalar knobs. */
export const PASSIVE_RECALL_DIVERSITIES = ["none", "file", "split"] as const;
export type PassiveRecallDiversity = (typeof PASSIVE_RECALL_DIVERSITIES)[number];

/** The transcript display tiers the engine accepts. */
export const PASSIVE_RECALL_DISPLAYS = ["silent", "summary", "full"] as const;
export type PassiveRecallDisplay = (typeof PASSIVE_RECALL_DISPLAYS)[number];

/**
 * The nine writable scalar fields, in the engine's wire order.
 *
 * `enabled` is the passive switch only — never the vector index's switch, which
 * `recall-settings.ts` owns. The list is exported so a settings form, a command
 * parser and a test can all compare against one declaration instead of three.
 */
export const PASSIVE_RECALL_FIELDS = [
  "enabled",
  "timeoutMs",
  "dedupTurns",
  "limit",
  "excerptCharacters",
  "totalCharacters",
  "minScoreRatio",
  "diversity",
  "excerptLines",
  "display",
] as const;

/** One writable scalar field. */
export type PassiveRecallField = (typeof PASSIVE_RECALL_FIELDS)[number];

/** Every passive-recall scalar, resolved by the engine. */
export interface PassiveRecallSnapshot {
  /** Passive recall's own switch; `false` means "never search". */
  readonly enabled: boolean;
  /** Wall-clock budget per turn in ms; `0` means no budget. */
  readonly timeoutMs: number;
  /** User turns a recalled passage stays suppressed for; `0` means no window. */
  readonly dedupTurns: number;
  /** Passages injected per turn, across both corpora. */
  readonly limit: number;
  /** Characters kept per passage before truncation. */
  readonly excerptCharacters: number;
  /** Hard ceiling on the injected excerpt text. */
  readonly totalCharacters: number;
  /** Relative score floor as a share of the best surviving score, `[0, 1]`. */
  readonly minScoreRatio: number;
  /** How the slots are shared out. */
  readonly diversity: PassiveRecallDiversity;
  /** Memory context: lines on each side of the hit line. */
  readonly excerptLines: number;
  /** How much of an injected block the transcript shows. */
  readonly display: PassiveRecallDisplay;
}

/**
 * The writable subset: every scalar optional, so an older client keeps working
 * when the engine's family grows. A field that is present is written; an absent
 * one is left untouched. The engine validates the whole patch before writing any
 * of it, so a partly invalid patch changes nothing.
 */
export type PassiveRecallPatch = Partial<PassiveRecallSnapshot>;

/** What one dry-run search would inject, as the engine reported it. */
export interface PassiveRecallPassage {
  /** Which corpus the passage came from. */
  readonly source: "transcript" | "memory";
  /** The one-line origin label the engine already formatted. */
  readonly header: string;
  /** The passage text, truncated to the configured per-entry budget. */
  readonly text: string;
}

/**
 * The search's verdict.
 *
 * A dry run never reports `suppressed`: suppression writes the dedup window, and
 * a dry run does not touch it. `injected` therefore means "these entries would
 * be injected by a real turn", not "entries were injected".
 */
export type PassiveRecallVerdict =
  "injected" | "no-match" | "suppressed" | "unavailable" | "failed";

/** One dry-run result: what a real turn would inject, plus the engine's verdict. */
export interface PassiveRecallNowReading {
  /** The engine's verdict; always present on a successful reply. */
  readonly status: PassiveRecallVerdict;
  /** Empty is a real answer (`no-match`, `failed`); never omitted. */
  readonly passages: readonly PassiveRecallPassage[];
  /** The budget cut the search short; `passages` is what was found by then. */
  readonly timedOut: boolean;
  /** Why the search produced what it did, when the engine said so. */
  readonly reason: string | null;
}

/** The answer to a write: the request beside the readback that proves it. */
export interface PassiveRecallWriteReading {
  /** What the caller asked for; not a statement about the stored settings. */
  readonly requested: PassiveRecallPatch;
  /** The settings read after the write; the only proof the values moved. */
  readonly snapshot: PassiveRecallSnapshot;
}

/* Failures ------------------------------------------------------------------ */

/** One failed passive-recall operation, in the settings actions' vocabulary. */
export type PassiveRecallFailure = RecallSettingsFailure;

/** Every action answers with this union; none of them rejects. */
export type PassiveRecallResult<T> = RecallSettingsResult<T>;

/** A refusal this module constructs. */
function failure(
  reason: RecallSettingsFailureReason,
  message: string,
  clientCode: EngineClientErrorCode | null = null,
  engineText: string | null = null,
): RecallSettingsFailure {
  return { reason, clientCode, message, engineText };
}

/** The engine answered in a shape this build cannot read. */
function malformedReply(part: string): PassiveRecallResult<never> {
  return {
    ok: false,
    error: failure(
      "malformed-reply",
      `the engine's recall settings answer has no readable ${part}`,
    ),
  };
}

/** The engine answered `success: false`. */
function refused(engineText: string | null, what: string): PassiveRecallResult<never> {
  return {
    ok: false,
    error: failure(
      "refused",
      engineText ?? `the engine refused the ${what} request without a reason`,
      null,
      engineText,
    ),
  };
}

/** An answer refused before it was sent. */
function invalid(message: string): PassiveRecallResult<never> {
  return { ok: false, error: failure("invalid-input", message) };
}

/* Caller values ------------------------------------------------------------- */

/** A bounded identifier, or `null`. */
function boundedId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > 256) return null;
  return /[\u0000-\u001f\u007f]/.test(trimmed) ? null : trimmed;
}

/** The runtime scope to send, or the failure to answer with. */
function bindScope(
  port: RecallCommandPort,
  scope: RecallScope,
):
  | { readonly ok: true; readonly runtime: { agent_id: string; conversation_id: string } }
  | { readonly ok: false; readonly error: RecallSettingsFailure } {
  const agentId = boundedId(scope.agentId);
  if (agentId === null) {
    return { ok: false, error: failure("invalid-input", "a scope agent id is required") };
  }
  const conversationId = boundedId(scope.conversationId);
  if (conversationId === null) {
    return { ok: false, error: failure("invalid-input", "a scope conversation id is required") };
  }
  if (agentId !== port.agentId) {
    return {
      ok: false,
      error: failure(
        "scope-mismatch",
        "the scope names a different agent than the channel this action is bound to",
      ),
    };
  }
  return { ok: true, runtime: { agent_id: agentId, conversation_id: conversationId } };
}

/* The command path ---------------------------------------------------------- */

/** One send outcome, before it is turned into an action's answer. */
type SendOutcome =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly error: RecallSettingsFailure };

/** The runtime scope a bound command carries. */
type BoundRuntime = { readonly agent_id: string; readonly conversation_id: string };

/** Send one request and classify its failure. Never rejects. */
async function send(
  port: RecallCommandPort,
  capability: Parameters<RecallCommandPort["send"]>[0]["capability"],
  body: unknown,
  runtime: BoundRuntime,
): Promise<SendOutcome> {
  let result;
  try {
    result = await port.send({ capability, body, runtime });
  } catch {
    return {
      ok: false,
      error: failure("command-failed", "the command port threw instead of answering"),
    };
  }

  if (result.ok) return { ok: true, data: result.data };

  const { detail, code, engineText } = result.error;

  // The engine's "this listener has no runtime port for the scope" token is a
  // runtime fact, not a refusal: a read must not be shown as an empty settings
  // record, and a write was not performed.
  if (code === "REJECTED" && detail.endsWith(RECALL_NO_RUNTIME_PORT)) {
    return {
      ok: false,
      error: failure(
        "runtime-unavailable",
        "the listener has no runtime port for this scope, so the recall settings were not read",
        code,
        engineText ?? null,
      ),
    };
  }

  // A rejection carries the engine's own sentence after the request id. It is
  // the words a reader needs ("invalid_recall_settings_patch: limit"), so it is
  // lifted out rather than left inside the command layer's envelope.
  const refusedText =
    code === "REJECTED"
      ? (/^the engine refused request [^:\s]+: (.*)$/s.exec(detail)?.[1] ?? null)
      : null;

  return {
    ok: false,
    error:
      refusedText === null
        ? failure("command-failed", detail, code, engineText ?? null)
        : failure("refused", refusedText, code, engineText ?? refusedText),
  };
}

/* Decoding ------------------------------------------------------------------ */

/** A required boolean, or `undefined` when absent or unreadable. */
function readBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** A declared enum member, or `undefined`. */
function readEnum<T extends string>(value: unknown, allowed: readonly T[]): T | undefined {
  return typeof value === "string" && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : undefined;
}

/**
 * Read one scalar snapshot, requiring every field.
 *
 * @param value the `settings` member of a reply, or a whole reply body
 * @returns the snapshot, or the name of the first field that could not be read
 */
export function decodePassiveRecallSnapshot(
  value: unknown,
):
  | { readonly ok: true; readonly value: PassiveRecallSnapshot }
  | { readonly ok: false; readonly field: string } {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: "settings object" };

  const enabled = readBoolean(record["enabled"]);
  if (enabled === undefined) return { ok: false, field: "enabled" };

  const counts: Partial<Record<PassiveRecallField, number>> = {};
  for (const field of [
    "timeoutMs",
    "dedupTurns",
    "limit",
    "excerptCharacters",
    "totalCharacters",
    "excerptLines",
  ] as const) {
    const count = readCount(record[field]);
    if (count === null) return { ok: false, field };
    counts[field] = count;
  }

  const minScoreRatio = readRatio(record["minScoreRatio"]);
  if (minScoreRatio === null) return { ok: false, field: "minScoreRatio" };

  const diversity = readEnum(record["diversity"], PASSIVE_RECALL_DIVERSITIES);
  if (diversity === undefined) return { ok: false, field: "diversity" };

  const display = readEnum(record["display"], PASSIVE_RECALL_DISPLAYS);
  if (display === undefined) return { ok: false, field: "display" };

  return {
    ok: true,
    value: {
      enabled,
      timeoutMs: counts.timeoutMs ?? 0,
      dedupTurns: counts.dedupTurns ?? 0,
      limit: counts.limit ?? 0,
      excerptCharacters: counts.excerptCharacters ?? 0,
      totalCharacters: counts.totalCharacters ?? 0,
      minScoreRatio,
      diversity,
      excerptLines: counts.excerptLines ?? 0,
      display,
    },
  };
}

/**
 * What the caller already knows about the reply's verdict.
 *
 * The transport settles the verdict before a decoder runs: a frame the engine
 * marks unsuccessful becomes a classified failure, and the payload forwarded for
 * an answer no longer carries the member it was read from. `true` is a caller
 * saying "this body is the payload of an answer"; `undefined` is a caller that
 * holds the whole body and expects this function to read the member itself.
 *
 * `false` is not a shape the actions below produce - they return before reaching
 * a decoder - and is treated as the contradiction it would be.
 */
type Verdict = boolean | undefined;

/**
 * The verdict one reply declares, or the reason it cannot be read.
 *
 * @param record the reply body
 * @param answered what the caller already settled, when it settled it
 * @returns `true` for an answer, or the failure to report
 */
function verdictOf(
  record: Record<string, unknown>,
  answered: Verdict,
  refusedWhat: string,
): { readonly ok: true } | { readonly ok: false; readonly refusal: PassiveRecallResult<never> } {
  const declared = record["success"];

  // A refusal is a refusal whoever reported it, and the engine's own sentence is
  // the one to keep. Reading a `false` as data would turn a declined read into a
  // record of settings the engine never resolved.
  if (declared === false) {
    return { ok: false, refusal: refused(readText(record["error"]) ?? null, refusedWhat) };
  }

  if (declared !== undefined && typeof declared !== "boolean") {
    return { ok: false, refusal: malformedReply("success flag") };
  }

  // Two sources for one fact: the caller's outcome and the member the body still
  // carries when the caller holds a whole frame. Believing one while the other
  // says the opposite would be picking a verdict, not reading one.
  if (answered === false) {
    return {
      ok: false,
      refusal: refused(readText(record["error"]) ?? null, refusedWhat),
    };
  }

  if (answered === true) {
    // The caller already settled it; an absent member is the ordinary shape of
    // the payload the transport forwards, not a missing fact.
    return { ok: true };
  }

  if (declared !== true) return { ok: false, refusal: malformedReply("success flag") };

  return { ok: true };
}

/** The snapshot a `recall_settings_*` reply carries, or the failure to answer with. */
function snapshotOf(
  data: unknown,
  refusedWhat: string,
  answered?: Verdict,
): PassiveRecallResult<PassiveRecallSnapshot> {
  const record = asRecord(data);
  if (record === null) return malformedReply("payload");

  const verdict = verdictOf(record, answered, refusedWhat);
  if (!verdict.ok) return verdict.refusal;

  const decoded = decodePassiveRecallSnapshot(record["settings"]);
  return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.field);
}

/**
 * Read one dry-run answer, requiring every passage field.
 *
 * The verdict is the caller's to report where it has one: the transport settled
 * it before forwarding the payload, so a body without `success` is the ordinary
 * shape of a real answer. A caller that hands over a whole frame - a test, a
 * synthetic port - states the verdict itself, or leaves it to the member.
 *
 * An empty `passages` list is a real answer, so it is not a decode failure; a
 * passage whose text or header is unreadable is, because a page would otherwise
 * draw a blank line as if the engine had matched nothing there.
 *
 * @param value the reply body, or the payload of an answer
 * @param answered the verdict the caller already settled, when it has one
 * @returns the reading, or the field that could not be read
 */
export function decodePassiveRecallNow(
  value: unknown,
  answered?: boolean,
):
  | { readonly ok: true; readonly value: PassiveRecallNowReading }
  | { readonly ok: false; readonly field: string } {
  const record = asRecord(value);
  if (record === null) return { ok: false, field: "payload" };

  const declared = record["success"];
  // A declared refusal is a refusal whoever reports it: the caller's "an answer
  // arrived" cannot turn the engine's own `false` into a reading.
  if (declared === false) return { ok: false, field: "success:false" };
  if (declared !== undefined && typeof declared !== "boolean") {
    return { ok: false, field: "success flag" };
  }
  if (answered === false) return { ok: false, field: "success:false" };
  if (answered === undefined && declared !== true) return { ok: false, field: "success flag" };

  const status = readEnum(record["status"], [
    "injected",
    "no-match",
    "suppressed",
    "unavailable",
    "failed",
  ] as const);
  if (status === undefined) return { ok: false, field: "status" };

  const timedOut = readBoolean(record["timedOut"]);
  if (timedOut === undefined) return { ok: false, field: "timedOut" };

  const rows = record["passages"];
  if (!Array.isArray(rows)) return { ok: false, field: "passages" };

  const reason = record["reason"] === undefined ? null : readText(record["reason"]);
  if (record["reason"] !== undefined && reason === null) return { ok: false, field: "reason" };

  const passages: PassiveRecallPassage[] = [];
  for (const row of rows) {
    const entry = asRecord(row);
    if (entry === null) return { ok: false, field: "passage" };
    const source = readEnum(entry["source"], ["transcript", "memory"] as const);
    if (source === undefined) return { ok: false, field: "passage source" };
    const header = readText(entry["header"]);
    if (header === null) return { ok: false, field: "passage header" };
    const text = readText(entry["text"]);
    if (text === null) return { ok: false, field: "passage text" };
    passages.push({ source, header, text });
  }

  return { ok: true, value: { status, passages, timedOut, reason } };
}

/* Patch and query validation ------------------------------------------------ */

/** Read one patch field, or the failure naming the field. */
function readPatchField(
  field: PassiveRecallField,
  value: unknown,
):
  | { readonly ok: true; readonly value: boolean | number | string }
  | { readonly ok: false; readonly error: RecallSettingsFailure } {
  if (field === "enabled") {
    const enabled = readBoolean(value);
    return enabled === undefined
      ? { ok: false, error: failure("invalid-input", "`enabled` must be a boolean") }
      : { ok: true, value: enabled };
  }

  if (field === "diversity") {
    const diversity = readEnum(value, PASSIVE_RECALL_DIVERSITIES);
    return diversity === undefined
      ? {
          ok: false,
          error: failure(
            "invalid-input",
            `\`diversity\` must be one of: ${PASSIVE_RECALL_DIVERSITIES.join(", ")}`,
          ),
        }
      : { ok: true, value: diversity };
  }

  if (field === "display") {
    const display = readEnum(value, PASSIVE_RECALL_DISPLAYS);
    return display === undefined
      ? {
          ok: false,
          error: failure(
            "invalid-input",
            `\`display\` must be one of: ${PASSIVE_RECALL_DISPLAYS.join(", ")}`,
          ),
        }
      : { ok: true, value: display };
  }

  if (field === "minScoreRatio") {
    const ratio = readRatio(value);
    return ratio === null
      ? {
          ok: false,
          error: failure("invalid-input", "`minScoreRatio` must be a number from 0 to 1"),
        }
      : { ok: true, value: ratio };
  }

  const count = readCount(value);
  return count === null
    ? { ok: false, error: failure("invalid-input", `\`${field}\` must be a non-negative integer`) }
    : { ok: true, value: count };
}

/**
 * Validate a caller's patch before it is sent.
 *
 * An unknown field is refused rather than dropped: a caller that typed
 * `recallWeight` must learn that the engine's lexical verb does not own that
 * knob, not have the request silently succeed while writing nothing. An empty
 * patch is refused too — it would write nothing and read back, which a reader
 * would reasonably read as "the values I asked for were stored".
 */
export function readPassiveRecallPatch(
  patch: unknown,
):
  | { readonly ok: true; readonly value: PassiveRecallPatch }
  | { readonly ok: false; readonly error: RecallSettingsFailure } {
  const record = asRecord(patch);
  if (record === null) {
    return {
      ok: false,
      error: failure("invalid-input", "a recall settings patch must be an object"),
    };
  }

  const fields = Object.keys(record);
  if (fields.length === 0) {
    return {
      ok: false,
      error: failure("invalid-input", "a recall settings patch must name at least one field"),
    };
  }

  const value: Record<string, boolean | number | string> = {};
  for (const field of PASSIVE_RECALL_FIELDS) {
    if (!(field in record)) continue;
    const read = readPatchField(field, record[field]);
    if (!read.ok) return read;
    value[field] = read.value;
  }

  const unknown = fields.filter(
    (field) => !(PASSIVE_RECALL_FIELDS as readonly string[]).includes(field),
  );
  if (unknown.length > 0) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        `the passive recall settings do not include: ${unknown.join(", ")}; weight and depth belong to the vector index`,
      ),
    };
  }

  return { ok: true, value: value as PassiveRecallPatch };
}

/** Longest query this action forwards; longer text is refused, never truncated. */
export const PASSIVE_RECALL_QUERY_MAX_LENGTH = 4000;

/**
 * Validate the dry-run query before it is sent.
 *
 * A blank query is refused because the engine requires a non-empty one: sending
 * it would cost a round trip to learn what the caller could have been told.
 */
export function readPassiveRecallQuery(
  query: unknown,
):
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly error: RecallSettingsFailure } {
  if (typeof query !== "string") {
    return { ok: false, error: failure("invalid-input", "the recall query must be text") };
  }
  const trimmed = query.trim();
  if (trimmed === "") {
    return { ok: false, error: failure("invalid-input", "the recall query must not be blank") };
  }
  if (trimmed.length > PASSIVE_RECALL_QUERY_MAX_LENGTH) {
    return {
      ok: false,
      error: failure(
        "invalid-input",
        `the recall query must be at most ${PASSIVE_RECALL_QUERY_MAX_LENGTH} characters`,
      ),
    };
  }
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
    return {
      ok: false,
      error: failure("invalid-input", "the recall query must not contain control characters"),
    };
  }
  return { ok: true, value: trimmed };
}

/* Actions ------------------------------------------------------------------- */

/** The actions a `/recall` surface injects. Every method resolves. */
export interface PassiveRecallActions {
  /** Read the settings the turn path uses. Never rejects. */
  readonly read: (scope: RecallScope) => Promise<PassiveRecallResult<PassiveRecallSnapshot>>;
  /** Write one patch, then read the settings back. Never rejects. */
  readonly write: (
    scope: RecallScope,
    patch: PassiveRecallPatch,
  ) => Promise<PassiveRecallResult<PassiveRecallWriteReading>>;
  /** Run the engine's dry-run search for one query. Never rejects. */
  readonly now: (
    scope: RecallScope,
    query: string,
  ) => Promise<PassiveRecallResult<PassiveRecallNowReading>>;
}

/**
 * Build the passive-recall actions over one scoped channel.
 *
 * The returned object keeps no state: the port is the only thing it captures, so
 * no snapshot is cached and no request is retried.
 *
 * @param port the engine client surface (or a shell adapter) for one agent
 * @returns the three actions covering the lexical read, the lexical write and
 *   the dry-run search
 */
export function createPassiveRecall(port: RecallCommandPort): PassiveRecallActions {
  async function readWith(scope: RecallScope, runtime: BoundRuntime) {
    const outcome = await send(
      port,
      "settings.getRecallSettings",
      {} satisfies CapabilityInput<"settings.getRecallSettings">,
      runtime,
    );
    if (!outcome.ok) return { ok: false, error: outcome.error } as const;
    // `outcome.ok` is the verdict the transport settled; the forwarded payload
    // carries no `success` member for this decoder to read a second time.
    return snapshotOf(outcome.data, "read", true);
  }

  return {
    async read(scope) {
      const bound = bindScope(port, scope);
      if (!bound.ok) return { ok: false, error: bound.error };
      return readWith(scope, bound.runtime);
    },

    async write(scope, patch) {
      const typed = readPassiveRecallPatch(patch);
      if (!typed.ok) return { ok: false, error: typed.error };

      const bound = bindScope(port, scope);
      if (!bound.ok) return { ok: false, error: bound.error };

      const outcome = await send(
        port,
        "settings.setRecallSettings",
        { patch: typed.value } satisfies CapabilityInput<"settings.setRecallSettings">,
        bound.runtime,
      );
      if (!outcome.ok) return { ok: false, error: outcome.error };

      // The write's own answer is a receipt: nothing stored, or a malformed
      // answer, proves nothing either way. Neither is worth a readback, and
      // neither may be reported as an applied change. `outcome.ok` is the verdict,
      // so the receipt is read from the payload the transport forwarded.
      const receipt = snapshotOf(outcome.data, "write", true);
      if (!receipt.ok) return receipt;

      // The engine's own reply carries a readback, but it is the answer to the
      // write and a caller must not treat a receipt as proof. Read again, and if
      // that fails say the effect is unknown rather than echoing the request.
      const reread = await readWith(scope, bound.runtime);
      if (!reread.ok) {
        return {
          ok: false,
          error: failure(
            "command-failed",
            `the engine accepted the write but the settings could not be read back: ${reread.error.message}`,
            reread.error.clientCode,
            reread.error.engineText,
          ),
        };
      }

      return { ok: true, value: { requested: typed.value, snapshot: reread.value } };
    },

    async now(scope, query) {
      const typed = readPassiveRecallQuery(query);
      if (!typed.ok) return { ok: false, error: typed.error };

      const bound = bindScope(port, scope);
      if (!bound.ok) return { ok: false, error: bound.error };

      const outcome = await send(
        port,
        "settings.recallNow",
        { query: typed.value } satisfies CapabilityInput<"settings.recallNow">,
        bound.runtime,
      );
      if (!outcome.ok) return { ok: false, error: outcome.error };

      const record = asRecord(outcome.data);
      if (record === null) return malformedReply("payload");

      // The dry-run answer reaches this action only as a forwarded payload, so
      // the verdict is the one the transport settled. An explicit `false` on the
      // body is still the engine refusing, and its sentence is the one to keep.
      if (record["success"] === false) {
        return refused(readText(record["error"]) ?? null, "dry-run search");
      }

      const decoded = decodePassiveRecallNow(outcome.data, true);
      return decoded.ok ? { ok: true, value: decoded.value } : malformedReply(decoded.field);
    },
  };
}
