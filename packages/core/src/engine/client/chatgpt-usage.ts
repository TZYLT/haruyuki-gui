/**
 * The ChatGPT plan usage read: the subscription windows and the credits beside
 * them.
 *
 * ## What the receipt carries, and what it does not
 *
 * `usage.chatgpt` answers with one snapshot of a connected ChatGPT account:
 * the provider it belongs to, the plan it is on, the usage windows with their
 * percentages and reset instants, the credit balance, and the spend limit when
 * the engine could read one. It is not the token ledger `usage.aggregate`
 * answers: there are no counters here, and a caller must not add the two
 * readings together.
 *
 * ## `null` is a fact, and `0` is a measurement
 *
 * Every window member is nullable on the wire, because the rate-limit endpoint
 * does not always report the whole window. A `usedPercent` of `null` means the
 * account reported no percentage - a plan that is not metered, or a window whose
 * figure the endpoint withheld - while `0` means "reported, and nothing is
 * used". This module keeps the two apart: `null` stays `null` through the
 * decoder, `0` stays `0`, and nothing is filled in. The same rule holds for the
 * reset instant: a window without one is still a window, and the caller is told
 * the reset is unknown rather than shown an invented time.
 *
 * A window with no readable label is refused rather than renamed: the engine
 * names every window it sends (its own normalization falls back to the window
 * position), so an unnamed window is a reply shape this build does not know, and
 * a guessed label would put a name on a figure the engine never named.
 *
 * ## The two targets, and why the caller must state one
 *
 * The read asks one provider store - the local one, or the cloud API - and the
 * two answer different accounts. The request therefore names the target and this
 * module refuses one that does not, instead of defaulting to the local store the
 * engine would: a caller that forgot the target would silently read another
 * account than the one it meant, and the wrong figure looks exactly like a right
 * one. The provider alias is optional and bounded; the forced refresh is optional
 * and strictly boolean.
 *
 * ## Refusals are classified, and how far that reaches
 *
 * The service layer refuses with a code of its own: `not_connected` when no
 * ChatGPT account is connected for the target, `unsupported_target` when the
 * target cannot report usage at all, plus the transport and authorization codes.
 * {@link chatGPTUsageFailureOf} maps that payload onto the closed code set below,
 * keeping the engine's own sentence, so a caller branches on
 * `not-connected` / `unsupported-target` instead of matching prose.
 *
 * One limit is part of the contract this layer sits on rather than of this
 * module: a `success: false` reply reaches a transport caller as a client
 * `REJECTED` error, because the client's code set is closed. The frame reader
 * still keeps the reason, so the engine's own code travels beside it on
 * `EngineClientError.engineCode` and the transport path classifies it with the
 * same table as the payload path. A refusal whose code this build does not know
 * is answered with the client's code exactly as before - an engine addition must
 * not turn into a claim here. The payload mapping is still the path for a caller
 * that holds the reply frame itself (a host, or a response port that forwards
 * it), and it is the only path that can read `retryAfterMs`, because the frozen
 * reader keeps the engine's sentence and code but not the whole payload.
 *
 * ## Bounded by construction
 *
 * Every request carries the capability family's ceiling from the timeout table
 * instead of inheriting the channel's default, every string is length-bounded
 * before it is forwarded or displayed, and nothing is cached: two reads are two
 * questions, and a later read cannot be answered by an earlier one.
 *
 * No wire id appears below. The module names the capability and the send path
 * resolves the frame.
 */

import type { CapabilityInput, CapabilityName, CapabilityOutput } from "@haruyuki/protocol";

import type { EngineClientError, EngineClientErrorCode } from "./errors.js";
import { defaultTimeoutMs } from "./timeouts.js";
import type { CommandRequest, CommandResult } from "./types.js";

/* ------------------------------------------------------------------------- */
/* Capabilities and bounds                                                   */
/* ------------------------------------------------------------------------- */

/** The one capability this module reads. */
const CHATGPT_USAGE = "usage.chatgpt" satisfies CapabilityName;

/** The provider stores the read accepts, in the wire's own spelling. */
export const CHATGPT_USAGE_TARGETS = ["local", "api"] as const;

/** One provider store. */
export type ChatGPTUsageTarget = (typeof CHATGPT_USAGE_TARGETS)[number];

/**
 * Longest provider alias this module forwards.
 *
 * The alias is opaque here; the bound exists so a truncated or hostile value
 * cannot ride along on a request, not because the engine publishes a length.
 */
export const CHATGPT_USAGE_MAX_PROVIDER_CHARS = 128;

/** Longest provider name a snapshot may report. */
const CHATGPT_USAGE_MAX_NAME_CHARS = 256;

/** Longest timestamp a snapshot may report. */
const CHATGPT_USAGE_MAX_INSTANT_CHARS = 64;

/** Longest summary a snapshot may report. */
const CHATGPT_USAGE_MAX_SUMMARY_CHARS = 4096;

/** Longest plan or rate-limit label a snapshot may report. */
const CHATGPT_USAGE_MAX_LABEL_CHARS = 128;

/* ------------------------------------------------------------------------- */
/* What the caller reads                                                     */
/* ------------------------------------------------------------------------- */

/** The reply row this module decodes, taken from the contract rather than restated. */
type ChatGPTUsageReply = CapabilityOutput<"usage.chatgpt">;

/** The snapshot the reply may carry. */
type SnapshotPayload = NonNullable<ChatGPTUsageReply["usage"]>;

/**
 * One usage window, as the contract states it.
 *
 * Taken from the contract's row so a member the protocol changes cannot drift
 * from the reading: the label, the used share, the window length and the reset
 * instant are the payload's own fields. Each of the last three is nullable, and
 * a `null` here is the engine's report that it has no figure - never a zero this
 * build supplied.
 */
export type ChatGPTUsageWindowReading = Readonly<NonNullable<SnapshotPayload["primary"]>>;

/** The credit balance, as the contract states it; every member is optional. */
export type ChatGPTUsageCreditsReading = Readonly<NonNullable<SnapshotPayload["credits"]>>;

/** One spend limit, as the contract states it. */
export type ChatGPTUsageIndividualLimitReading = Readonly<
  NonNullable<SnapshotPayload["individualLimit"]>
>;

/**
 * One decoded plan-usage snapshot.
 *
 * `summary` is the engine's own one-line rendering of the same snapshot, kept
 * for a surface that wants the engine's words; it is `null` when the reply
 * carried none, because a missing sentence is not a failed reading. Every other
 * member is the payload's, with the absences the payload itself allows.
 */
export interface ChatGPTUsageReading {
  /** The provider store that answered, echoed from the reply. */
  readonly target: ChatGPTUsageTarget;
  /** The connected provider alias the snapshot belongs to. */
  readonly providerName: string;
  /** The instant the snapshot was taken, as the engine wrote it. */
  readonly fetchedAt: string;
  /** The engine's one-line rendering, or `null` when it sent none. */
  readonly summary: string | null;
  /** The plan the account is on, or `null` when the engine reported none. */
  readonly planType: string | null;
  /** Whether the account reported reaching its limit, or `null` when silent. */
  readonly limitReached: boolean | null;
  /** The rate limit that was reached, or `null` when none was reported. */
  readonly rateLimitReachedType: string | null;
  /** The account's main window, or `null` when it reported none. */
  readonly primary: ChatGPTUsageWindowReading | null;
  /** The account's second window, or `null` when it reported none. */
  readonly secondary: ChatGPTUsageWindowReading | null;
  /** Any further windows the account reported, in the engine's order. */
  readonly additional: readonly ChatGPTUsageWindowReading[];
  /** The credit balance, or `null` when the account reported none. */
  readonly credits: ChatGPTUsageCreditsReading | null;
  /** The spend limit, or `null` when the account reported none. */
  readonly individualLimit: ChatGPTUsageIndividualLimitReading | null;
}

/* ------------------------------------------------------------------------- */
/* Results                                                                   */
/* ------------------------------------------------------------------------- */

/**
 * This module's own refusal codes plus the engine client's codes unchanged.
 *
 * `not-connected` and `unsupported-target` are the two answers the service layer
 * makes about the read itself; `rate-limited` is the one whose answer says when
 * to ask again; `refused` is every other engine refusal, whose sentence is the
 * most useful thing to show. A transport failure keeps the client's own code,
 * because that is already the most precise thing a caller can branch on.
 */
const CHATGPT_USAGE_FAILURE_CODES = [
  /** The request named no usable target, or a value that cannot be forwarded. */
  "invalid-request",
  /** The reply arrived but this build could not read it. */
  "unreadable-answer",
  /** No ChatGPT account is connected for the target the request named. */
  "not-connected",
  /** The target cannot report ChatGPT usage at all. */
  "unsupported-target",
  /** The engine rate-limited the read; `retryAfterMs` says how long it asked for. */
  "rate-limited",
  /** The engine refused the read for another reason, in its own words. */
  "refused",
] as const;

/** One classification a caller can branch on. */
export type ChatGPTUsageFailureCode =
  (typeof CHATGPT_USAGE_FAILURE_CODES)[number] | EngineClientErrorCode;

/**
 * One failed read.
 *
 * `code` is the only branch key. `message` is a sentence for a reader: the
 * engine's own when it wrote one - already redacted by the channel, which is
 * where tokens are scrubbed - and this module's account otherwise.
 * `retryAfterMs` is present only when the engine asked for a wait.
 */
export interface ChatGPTUsageFailure {
  readonly code: ChatGPTUsageFailureCode;
  readonly message: string;
  readonly retryAfterMs?: number;
}

/** Every read answers with this union; a failure is never a throw. */
export type ChatGPTUsageSettled =
  | { readonly ok: true; readonly value: ChatGPTUsageReading }
  | { readonly ok: false; readonly failure: ChatGPTUsageFailure };

/** Why a reply could not be decoded. */
export type ChatGPTUsageDecodeProblem = "payload" | "refused" | "target" | "usage" | "window";

/** A decode either produced a reading or names the member it could not read. */
export type ChatGPTUsageDecoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly problem: ChatGPTUsageDecodeProblem };

/* ------------------------------------------------------------------------- */
/* Ports and requests                                                        */
/* ------------------------------------------------------------------------- */

/**
 * What this module needs from its owner.
 *
 * Structural on purpose: the frozen `Channel`'s `send` satisfies it, and so does
 * a test double that records what it was asked. The capability is unscoped, so
 * there is no agent to bind at construction time.
 */
export interface ChatGPTUsagePorts {
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
}

/** One read, in product terms rather than wire terms. */
export interface ChatGPTUsageReadRequest {
  /** The provider store to ask. Never assumed. */
  readonly target: ChatGPTUsageTarget;
  /** The connected provider alias, forwarded when given. */
  readonly providerName?: string;
  /** Ask the engine to skip its short-lived cache. */
  readonly forceRefresh?: boolean;
}

/** The one action a quota surface mounts. */
export interface ChatGPTUsageReader {
  /** Read one account's plan usage. Never rejects for a foreseeable refusal. */
  readonly read: (request: ChatGPTUsageReadRequest) => Promise<ChatGPTUsageSettled>;
}

/**
 * The one request this module builds.
 *
 * The body is typed by the capability row, so a field this build does not know
 * cannot be sent, and the budget is the family's own ceiling rather than the
 * channel default.
 *
 * @param body the typed request body
 * @returns the request to send
 */
function usageRequest(body: CapabilityInput<"usage.chatgpt">): CommandRequest {
  return {
    capability: CHATGPT_USAGE,
    body: { ...body },
    timeoutMs: defaultTimeoutMs(CHATGPT_USAGE),
  };
}

/* ------------------------------------------------------------------------- */
/* Reading a reply                                                           */
/* ------------------------------------------------------------------------- */

/**
 * A plain record, or `null`.
 *
 * A reply is untrusted data: an array, a primitive or an object whose members are
 * not there is one unreadable answer, never a crash in the caller.
 *
 * @param value the value to narrow
 * @returns the record, or `null`
 */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A non-empty string of at most `max` characters, or `null`.
 *
 * Whitespace-only values are refused: a label made of spaces is a missing label
 * with a different spelling.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function readText(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * A reported number, or `null`.
 *
 * Finiteness and sign are the whole rule: `0` is a measurement and is kept, while
 * a string, a negative number or `NaN` cannot be shown as one. Nothing is
 * rounded: a share the engine sent with decimals is reported with them.
 *
 * @param value the value to read
 * @returns the number, or `null`
 */
function readAmount(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** One optional numeric window member: reported, absent, or unreadable. */
type OptionalAmountRead =
  { readonly ok: true; readonly value: number | null } | { readonly ok: false };

/**
 * A window member that may legitimately be `null`.
 *
 * `null` and an absent key both mean "the engine reported no figure", which is a
 * fact the caller must see. Any other type is a shape this build does not know,
 * and the caller is told the window could not be read instead of being handed a
 * `null` that claims the engine said nothing.
 *
 * @param value the raw member
 * @returns the figure or absence, or the news that the member is unreadable
 */
function readOptionalAmount(value: unknown): OptionalAmountRead {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  const amount = readAmount(value);

  return amount === null ? { ok: false } : { ok: true, value: amount };
}

/** One optional boolean member: reported, absent, or unreadable. */
type OptionalFlagRead =
  { readonly ok: true; readonly value: boolean | null } | { readonly ok: false };

/**
 * A boolean member that may legitimately be absent.
 *
 * @param value the raw member
 * @returns the flag or absence, or the news that the member is unreadable
 */
function readOptionalFlag(value: unknown): OptionalFlagRead {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  return typeof value === "boolean" ? { ok: true, value } : { ok: false };
}

/**
 * One usage window.
 *
 * The label is required: the page group heading is the window's identity, and a
 * window without one cannot be drawn as anything. The three figures are optional
 * by contract and are kept as they arrived - a `null` is the engine's report that
 * it has no figure.
 *
 * @param value the raw window
 * @returns the reading, or `null` when the window is not one this build can show
 */
function readWindow(value: unknown): ChatGPTUsageWindowReading | null {
  const window = readRecord(value);

  if (window === null) {
    return null;
  }

  const label = readText(window["label"], CHATGPT_USAGE_MAX_LABEL_CHARS);
  const usedPercent = readOptionalAmount(window["usedPercent"]);
  const windowDurationMins = readOptionalAmount(window["windowDurationMins"]);
  const resetsAt = readOptionalAmount(window["resetsAt"]);

  if (label === null || !usedPercent.ok || !windowDurationMins.ok || !resetsAt.ok) {
    return null;
  }

  return {
    label,
    usedPercent: usedPercent.value,
    windowDurationMins: windowDurationMins.value,
    resetsAt: resetsAt.value,
  };
}

/**
 * The credit balance.
 *
 * Every member is optional and nullable, so this reader keeps only the members
 * it could read and answers `null` when it read none of them: a balance object
 * with nothing readable is no balance, and a `0` it would have filled in is a
 * claim the engine never made.
 *
 * @param value the raw `credits` member
 * @returns the reading, or `null` when there is nothing to report
 */
function readCredits(value: unknown): ChatGPTUsageCreditsReading | null {
  const credits = readRecord(value);

  if (credits === null) {
    return null;
  }

  const balance = readText(credits["balance"], CHATGPT_USAGE_MAX_NAME_CHARS);
  const availableCount = readAmount(credits["availableCount"]);
  const hasCredits = readOptionalFlag(credits["hasCredits"]);
  const unlimited = readOptionalFlag(credits["unlimited"]);
  const readableHasCredits = hasCredits.ok ? hasCredits.value : null;
  const readableUnlimited = unlimited.ok ? unlimited.value : null;

  if (
    balance === null &&
    availableCount === null &&
    readableHasCredits === null &&
    readableUnlimited === null
  ) {
    return null;
  }

  return {
    ...(balance === null ? {} : { balance }),
    ...(availableCount === null ? {} : { availableCount }),
    ...(readableHasCredits === null ? {} : { hasCredits: readableHasCredits }),
    ...(readableUnlimited === null ? {} : { unlimited: readableUnlimited }),
  };
}

/**
 * One spend limit.
 *
 * All four members are required, as the contract states them: a partially read
 * limit would let a caller print "used" against no ceiling. A limit this build
 * cannot read is reported as absent, never as a zero balance.
 *
 * @param value the raw `individualLimit` member
 * @returns the reading, or `null` when it is absent or unreadable
 */
function readIndividualLimit(value: unknown): ChatGPTUsageIndividualLimitReading | null {
  const limit = readRecord(value);

  if (limit === null) {
    return null;
  }

  const ceiling = readText(limit["limit"], CHATGPT_USAGE_MAX_LABEL_CHARS);
  const used = readText(limit["used"], CHATGPT_USAGE_MAX_LABEL_CHARS);
  const remainingPercent = readAmount(limit["remainingPercent"]);
  const resetsAt = readAmount(limit["resetsAt"]);

  if (ceiling === null || used === null || remainingPercent === null || resetsAt === null) {
    return null;
  }

  return { limit: ceiling, used, remainingPercent, resetsAt };
}

/**
 * The provider store the reply echoed, or `null` when it named none this build
 * knows.
 *
 * @param value the raw `target` member
 * @returns the target, or `null`
 */
function readTarget(value: unknown): ChatGPTUsageTarget | null {
  return typeof value === "string" && (CHATGPT_USAGE_TARGETS as readonly string[]).includes(value)
    ? (value as ChatGPTUsageTarget)
    : null;
}

/** The reading, or the member that could not be read. */
type ReadingDecoded =
  | { readonly ok: true; readonly value: ChatGPTUsageReading }
  | { readonly ok: false; readonly problem: ChatGPTUsageDecodeProblem };

/**
 * One snapshot, from the record the reply carries it in.
 *
 * @param snapshot the raw `usage` record
 * @param target the target the reply echoed
 * @returns the reading, or the member that could not be read
 */
function readSnapshot(
  snapshot: Record<string, unknown>,
  target: ChatGPTUsageTarget,
): ReadingDecoded {
  const providerName = readText(snapshot["providerName"], CHATGPT_USAGE_MAX_NAME_CHARS);
  const fetchedAt = readText(snapshot["fetchedAt"], CHATGPT_USAGE_MAX_INSTANT_CHARS);

  if (providerName === null || fetchedAt === null) {
    return { ok: false, problem: "usage" };
  }

  const limitReached = readOptionalFlag(snapshot["limitReached"]);

  if (!limitReached.ok) {
    return { ok: false, problem: "usage" };
  }

  const primary = readNullableWindow(snapshot["primary"]);
  const secondary = readNullableWindow(snapshot["secondary"]);

  if (primary === false || secondary === false) {
    return { ok: false, problem: "window" };
  }

  const rawAdditional = snapshot["additional"];

  if (!Array.isArray(rawAdditional)) {
    return { ok: false, problem: "window" };
  }

  const additional: ChatGPTUsageWindowReading[] = [];

  for (const raw of rawAdditional) {
    const window = readWindow(raw);

    if (window === null) {
      return { ok: false, problem: "window" };
    }

    additional.push(window);
  }

  return {
    ok: true,
    value: {
      target,
      providerName,
      fetchedAt,
      summary: readText(snapshot["summary"], CHATGPT_USAGE_MAX_SUMMARY_CHARS),
      planType: readText(snapshot["planType"], CHATGPT_USAGE_MAX_LABEL_CHARS),
      limitReached: limitReached.value,
      rateLimitReachedType: readText(
        snapshot["rateLimitReachedType"],
        CHATGPT_USAGE_MAX_LABEL_CHARS,
      ),
      primary: primary === null ? null : primary,
      secondary: secondary === null ? null : secondary,
      additional,
      credits: readCredits(snapshot["credits"]),
      individualLimit: readIndividualLimit(snapshot["individualLimit"]),
    },
  };
}

/**
 * A window the payload may omit entirely.
 *
 * Three answers, because "the account reported no such window" and "the window
 * it reported cannot be read" are different facts: the first is `null`, the
 * second is `false`.
 *
 * @param value the raw member
 * @returns the window, `null` for an absent one, or `false` when it is unreadable
 */
function readNullableWindow(value: unknown): ChatGPTUsageWindowReading | null | false {
  if (value === null || value === undefined) {
    return null;
  }

  return readWindow(value) ?? false;
}

/**
 * Decode one plan-usage reply.
 *
 * `data` is the payload the channel hands back - the frame minus its envelope
 * fields, so `{ target, usage }`. A caller that passes the whole frame still
 * decodes: the members this module reads are the same either way.
 *
 * The target and the snapshot are required and are checked as a whole. A
 * partially readable answer is refused instead of being trimmed down: a window
 * dropped from the list would read as "this account has one window fewer", which
 * is a claim about the account rather than about this build.
 *
 * A `success: false` payload is not a reading and is reported as `refused`; use
 * {@link chatGPTUsageFailureOf} to classify it.
 *
 * @param data the reply payload as sent
 * @returns the reading, or the member that could not be read
 */
export function decodeChatGPTUsageReply(data: unknown): ChatGPTUsageDecoded<ChatGPTUsageReading> {
  try {
    const reply = readRecord(data);

    if (reply === null) {
      return { ok: false, problem: "payload" };
    }

    if (reply["success"] === false) {
      return { ok: false, problem: "refused" };
    }

    const target = readTarget(reply["target"]);

    if (target === null) {
      return { ok: false, problem: "target" };
    }

    const snapshot = readRecord(reply["usage"]);

    if (snapshot === null) {
      return { ok: false, problem: "usage" };
    }

    return readSnapshot(snapshot, target);
  } catch {
    // A member behind a throwing accessor is unreadable data, not a crash here.
    return { ok: false, problem: "payload" };
  }
}

/* ------------------------------------------------------------------------- */
/* Classifying a refusal                                                     */
/* ------------------------------------------------------------------------- */

/** A sentence for a request this module will not forward. */
const INVALID_REQUEST =
  "The read needs a target of local or api, and the provider alias cannot be empty.";

/** A sentence for a reply this build could not read. */
const UNREADABLE_ANSWER = "The engine's ChatGPT usage reply could not be read.";

/** A sentence for a refusal that carried no usable message. */
const REFUSED_ANSWER = "The engine refused the ChatGPT usage read.";

/** A sentence for a refusal that named no connected account. */
const NOT_CONNECTED_ANSWER = "No ChatGPT account is connected for this read.";

/** A sentence for a refusal that named an unsupported target. */
const UNSUPPORTED_TARGET_ANSWER = "This target cannot report ChatGPT usage.";

/**
 * The classification of one service-level refusal code.
 *
 * @param raw the raw `error.code` member
 * @returns the code to branch on, or `null` when the value is not a known code
 */
function failureCodeOf(raw: unknown): ChatGPTUsageFailureCode | null {
  switch (raw) {
    case "not_connected":
      return "not-connected";
    case "unsupported_target":
      return "unsupported-target";
    case "rate_limited":
      return "rate-limited";
    case "bad_request":
    case "refresh_failed":
    case "unauthorized":
    case "forbidden":
    case "network_error":
    case "bad_response":
      return "refused";
    default:
      return null;
  }
}

/**
 * The engine's own refusal in a payload, or `null` when it agreed.
 *
 * The channel already turns `success: false` into a classified failure, so this
 * matters for a caller that holds the payload itself - a host reading the reply
 * frame, or a port that forwards the answer unclassified. See the module header
 * for why the two paths are stated separately.
 *
 * @param data the reply payload as sent
 * @returns the classified failure, or `null` when the reply is not a refusal
 */
export function chatGPTUsageFailureOf(data: unknown): ChatGPTUsageFailure | null {
  const reply = readRecord(data);

  if (reply === null || reply["success"] !== false) {
    return null;
  }

  const error = readRecord(reply["error"]);
  const code = failureCodeOf(error?.["code"]) ?? "refused";
  const message = readText(error?.["message"], CHATGPT_USAGE_MAX_SUMMARY_CHARS);
  const retryAfterMs = readAmount(error?.["retryAfterMs"]);

  return {
    code,
    message: message ?? fallbackSentence(code),
    ...(code === "rate-limited" && retryAfterMs !== null ? { retryAfterMs } : {}),
  };
}

/**
 * This module's sentence for one refusal code that carried no message.
 *
 * @param code the classified code
 * @returns the sentence to show
 */
function fallbackSentence(code: ChatGPTUsageFailureCode): string {
  switch (code) {
    case "not-connected":
      return NOT_CONNECTED_ANSWER;
    case "unsupported-target":
      return UNSUPPORTED_TARGET_ANSWER;
    case "refused":
    case "invalid-request":
    case "unreadable-answer":
    case "rate-limited":
      return REFUSED_ANSWER;
    default:
      return REFUSED_ANSWER;
  }
}

/* ------------------------------------------------------------------------- */
/* The reader                                                                */
/* ------------------------------------------------------------------------- */

/**
 * One failure, from an engine client error: the engine's own words when it wrote any.
 *
 * The client's code is used when the engine's own code is absent or unknown -
 * that is the old answer for every transport refusal, kept so an engine code this
 * build has never heard of cannot change what a caller branches on. A known code
 * classifies the same way the payload path does, which is what lets a page print
 * "no account connected" for a refusal that arrived as a `REJECTED` result.
 *
 * @param error the client error the channel settled
 * @returns the failure a quota surface draws
 */
function engineFailure(error: EngineClientError): ChatGPTUsageFailure {
  const classified = error.engineCode === undefined ? null : failureCodeOf(error.engineCode);

  return { code: classified ?? error.code, message: error.engineText ?? error.detail };
}

/** The request body, or the news that nothing will be sent. */
type BuiltBody =
  | { readonly ok: true; readonly body: CapabilityInput<"usage.chatgpt"> }
  | {
      readonly ok: false;
    };

/**
 * Read one optional provider alias.
 *
 * @param value the caller's value
 * @returns the alias, `undefined` when it was not given, or `null` when it cannot be forwarded
 */
function readProviderAlias(value: unknown): string | undefined | null {
  if (value === undefined) {
    return undefined;
  }

  return readText(value, CHATGPT_USAGE_MAX_PROVIDER_CHARS);
}

/**
 * Turn one product-level request into the body the capability takes.
 *
 * The optional members are omitted rather than sent empty or false: an absent
 * alias is "the engine's default provider", not a provider named "", and an
 * absent refresh is "use the engine's cache", not a refresh nobody asked for.
 *
 * @param request the caller's request
 * @returns the body, or the reason nothing was sent
 */
function buildBody(request: unknown): BuiltBody {
  const record = readRecord(request);
  const target = record === null ? null : readTarget(record["target"]);

  if (record === null || target === null) {
    return { ok: false };
  }

  const providerName = readProviderAlias(record["providerName"]);

  if (providerName === null) {
    return { ok: false };
  }

  const forceRefresh = readOptionalFlag(record["forceRefresh"]);

  if (!forceRefresh.ok) {
    return { ok: false };
  }

  return {
    ok: true,
    body: {
      target,
      ...(providerName === undefined ? {} : { provider_name: providerName }),
      ...(forceRefresh.value === null ? {} : { force_refresh: forceRefresh.value }),
    },
  };
}

/**
 * Build the one plan-usage read over a host's sender.
 *
 * The reader keeps no state: the port is the only thing it captures, so a second
 * read is a second request and a reply for an earlier one cannot be reused. It
 * also does not widen a read on its own: the target and the alias are the
 * caller's, and this module only forwards them.
 *
 * @param ports the host's sender
 * @returns the one action a quota surface mounts
 */
export function createChatGPTUsageReader(ports: ChatGPTUsagePorts): ChatGPTUsageReader {
  return {
    read: async (request) => {
      const built = buildBody(request);

      if (!built.ok) {
        return { ok: false, failure: { code: "invalid-request", message: INVALID_REQUEST } };
      }

      const answer = await ports.send(usageRequest(built.body));

      if (!answer.ok) {
        return { ok: false, failure: engineFailure(answer.error) };
      }

      const refused = chatGPTUsageFailureOf(answer.data);

      if (refused !== null) {
        return { ok: false, failure: refused };
      }

      const decoded = decodeChatGPTUsageReply(answer.data);

      return decoded.ok
        ? { ok: true, value: decoded.value }
        : { ok: false, failure: { code: "unreadable-answer", message: UNREADABLE_ANSWER } };
    },
  };
}
