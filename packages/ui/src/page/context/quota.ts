/**
 * The quota section's reading, its four honest states, and the rules that decide
 * what may be drawn.
 *
 * ## What this section may show, and when
 *
 * The ChatGPT plan usage read answers a snapshot of one account's subscription:
 * named usage windows, the credits beside them, and a spend limit when the
 * service could read one. This module owns the part that is a judgement rather
 * than a drawing:
 *
 * - **a figure is shown only from a reliable window.** A window is reliable when
 *   it has a name, a used percentage and a reset instant; a window missing any of
 *   the three is still drawn, but its missing member is *named* instead of being
 *   replaced by a number. That is the same rule the context section applies to an
 *   unknown ceiling - the absolute figures it does have stay visible, and the one
 *   it does not have is stated as absent;
 * - **no windows means nothing is metered**, and the section says so rather than
 *   drawing an empty bar or a zero;
 * - **an account that is not connected, or a target that cannot serve the read,
 *   draws no figure at all.** Those are answers from the engine about the
 *   request, not measurements of an account, and a number beside them would read
 *   as a measurement;
 * - **a transport failure is not one of those answers.** It carries a sentence
 *   about the pipeline, and the section draws it as an error without claiming
 *   anything about the account.
 *
 * ## Why the shapes are taken from the protocol rather than restated
 *
 * The window, credit and spend-limit shapes are the capability row's own, read
 * through `CapabilityOutput`, so a member the protocol renames fails to compile
 * here instead of drifting into a second vocabulary. The reading around them is
 * this page's own because it is what the section actually draws: the snapshot's
 * `fetchedAt` and its pre-rendered summary are deliberately absent, since the
 * page draws neither and a host should not have to carry them across a process
 * boundary.
 *
 * ## Why reset instants are epoch seconds
 *
 * The service layer normalizes every reset field to seconds since the epoch
 * before it answers, so a figure is converted once, here, and no surface re-guesses
 * the unit. A value this module cannot convert is reported as an unknown reset
 * rather than as a date in 1970.
 */

import type { CapabilityOutput } from "@haruyuki/protocol";

/** One window payload, taken from the contract row. */
type WindowPayload = NonNullable<
  NonNullable<CapabilityOutput<"usage.chatgpt">["usage"]>["primary"]
>;

/** One credit payload, taken from the contract row. */
type CreditsPayload = NonNullable<
  NonNullable<NonNullable<CapabilityOutput<"usage.chatgpt">["usage"]>["credits"]>
>;

/** One spend-limit payload, taken from the contract row. */
type IndividualLimitPayload = NonNullable<
  NonNullable<NonNullable<CapabilityOutput<"usage.chatgpt">["usage"]>["individualLimit"]>
>;

/** One usage window: its name, its used share, its length and its reset. */
export type QuotaWindow = Readonly<WindowPayload>;

/** The credit balance: every member optional, exactly as the contract states it. */
export type QuotaCredits = Readonly<CreditsPayload>;

/** One spend limit. */
export type QuotaIndividualLimit = Readonly<IndividualLimitPayload>;

/**
 * One plan-usage reading, as the page draws it.
 *
 * Every window member keeps the payload's own `null`: a withheld percentage and a
 * reported zero are different facts, and this shape carries the difference.
 */
export interface QuotaReading {
  /** The connected provider alias the snapshot belongs to. */
  readonly providerName: string;
  /** The plan the account is on, or `null` when none was reported. */
  readonly planType: string | null;
  /** Whether the account reported reaching its limit, or `null` when silent. */
  readonly limitReached: boolean | null;
  /** The rate limit that was reached, or `null` when none was reported. */
  readonly rateLimitReachedType: string | null;
  /** The account's main window, or `null` when it reported none. */
  readonly primary: QuotaWindow | null;
  /** The account's second window, or `null` when it reported none. */
  readonly secondary: QuotaWindow | null;
  /** Any further windows the account reported, in the engine's order. */
  readonly additional: readonly QuotaWindow[];
  /** The credit balance, or `null` when none was reported. */
  readonly credits: QuotaCredits | null;
  /** The spend limit, or `null` when none was reported. */
  readonly individualLimit: QuotaIndividualLimit | null;
}

/** Why the engine could not answer with a snapshot. */
export const QUOTA_UNAVAILABLE_REASONS = [
  "not-connected",
  "unsupported-target",
  "refused",
] as const;

/** One reason the quota read produced no snapshot. */
export type QuotaUnavailableReason = (typeof QUOTA_UNAVAILABLE_REASONS)[number];

/**
 * The quota section's state.
 *
 * `hidden` is the first arm and the default a host should choose when it has no
 * route to the read: the entry is then not drawn at all, which is the required
 * treatment instead of a disabled control or a "coming soon" line.
 *
 * `unavailable` is an answer about the read - no account, a target that cannot
 * serve it, a refusal - while `error` is a failure about the pipeline. Neither
 * draws a number: a surface that could not read this must not look like an
 * account using nothing.
 */
export type ContextQuotaState =
  | { readonly status: "hidden" }
  | { readonly status: "loading" }
  | {
      readonly status: "unavailable";
      readonly reason: QuotaUnavailableReason;
      /** The engine's own sentence, when it wrote one. */
      readonly detail: string;
    }
  | { readonly status: "error"; readonly detail: string }
  | { readonly status: "ready"; readonly reading: QuotaReading };

/** The state a host without the read supplies; also what an absent injection means. */
export const CONTEXT_QUOTA_HIDDEN: ContextQuotaState = Object.freeze({ status: "hidden" });

/* ------------------------------------------------------------------------- */
/* Narrowing a boundary payload                                              */
/* ------------------------------------------------------------------------- */

/** A plain record, or `null`. */
function recordOf(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** A non-empty string of at most `max` characters, or `null`. */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/** A reported non-negative number, or `null`. */
function amountOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

/** One window member that may be absent: readable absence, or unreadable. */
type OptionalAmount = { readonly ok: true; readonly value: number | null } | { readonly ok: false };

/** Read one nullable numeric window member (see the core module's rule). */
function optionalAmountOf(value: unknown): OptionalAmount {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  const amount = amountOf(value);

  return amount === null ? { ok: false } : { ok: true, value: amount };
}

/** One nullable boolean member: readable absence, or unreadable. */
type OptionalFlag = { readonly ok: true; readonly value: boolean | null } | { readonly ok: false };

/** Read one nullable boolean member. */
function optionalFlagOf(value: unknown): OptionalFlag {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  return typeof value === "boolean" ? { ok: true, value } : { ok: false };
}

/**
 * One window off the boundary.
 *
 * The name is required and the figures keep the absences the payload allows, so a
 * window is never renamed and a withheld percentage never becomes zero.
 *
 * @param value the untrusted member
 * @returns the window, or `null` when it is not one this build can draw
 */
function readWindow(value: unknown): QuotaWindow | null {
  const window = recordOf(value);

  if (window === null) {
    return null;
  }

  const label = textOf(window["label"], 128);
  const usedPercent = optionalAmountOf(window["usedPercent"]);
  const windowDurationMins = optionalAmountOf(window["windowDurationMins"]);
  const resetsAt = optionalAmountOf(window["resetsAt"]);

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

/** A window the payload may omit: absent, readable, or unreadable. */
type NullableWindowRead =
  | { readonly ok: true; readonly value: QuotaWindow | null }
  | {
      readonly ok: false;
    };

/** Read one window member that may be `null`. */
function nullableWindowOf(value: unknown): NullableWindowRead {
  if (value === null || value === undefined) {
    return { ok: true, value: null };
  }

  const window = readWindow(value);

  return window === null ? { ok: false } : { ok: true, value: window };
}

/**
 * The credit balance off the boundary.
 *
 * Only readable members are kept, and an object with none of them is no balance
 * at all - a filled-in `0` would be a claim the engine never made.
 *
 * @param value the untrusted member
 * @returns the balance, or `null` when there is nothing to draw
 */
function readCredits(value: unknown): QuotaCredits | null {
  const credits = recordOf(value);

  if (credits === null) {
    return null;
  }

  const balance = textOf(credits["balance"], 256);
  const availableCount = amountOf(credits["availableCount"]);
  const hasCredits = optionalFlagOf(credits["hasCredits"]);
  const unlimited = optionalFlagOf(credits["unlimited"]);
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
 * One spend limit off the boundary.
 *
 * All four members are required: a limit with no ceiling would let the section
 * print "spent" against nothing.
 *
 * @param value the untrusted member
 * @returns the limit, or `null` when it is absent or unreadable
 */
function readIndividualLimit(value: unknown): QuotaIndividualLimit | null {
  const limit = recordOf(value);

  if (limit === null) {
    return null;
  }

  const ceiling = textOf(limit["limit"], 128);
  const used = textOf(limit["used"], 128);
  const remainingPercent = amountOf(limit["remainingPercent"]);
  const resetsAt = amountOf(limit["resetsAt"]);

  if (ceiling === null || used === null || remainingPercent === null || resetsAt === null) {
    return null;
  }

  return { limit: ceiling, used, remainingPercent, resetsAt };
}

/**
 * One reading off the boundary.
 *
 * @param value the untrusted reading
 * @returns the reading, or `null` when it is not one this build can draw
 */
function readReading(value: unknown): QuotaReading | null {
  const reading = recordOf(value);

  if (reading === null) {
    return null;
  }

  const providerName = textOf(reading["providerName"], 256);

  if (providerName === null) {
    return null;
  }

  const limitReached = optionalFlagOf(reading["limitReached"]);
  const primary = nullableWindowOf(reading["primary"]);
  const secondary = nullableWindowOf(reading["secondary"]);

  if (!limitReached.ok || !primary.ok || !secondary.ok) {
    return null;
  }

  const rawAdditional = reading["additional"];

  if (!Array.isArray(rawAdditional)) {
    return null;
  }

  const additional: QuotaWindow[] = [];

  for (const raw of rawAdditional) {
    const window = readWindow(raw);

    if (window === null) {
      return null;
    }

    additional.push(window);
  }

  const planType = reading["planType"];
  const rateLimitReachedType = reading["rateLimitReachedType"];

  return {
    providerName,
    planType: planType === null || planType === undefined ? null : textOf(planType, 128),
    limitReached: limitReached.value,
    rateLimitReachedType:
      rateLimitReachedType === null || rateLimitReachedType === undefined
        ? null
        : textOf(rateLimitReachedType, 128),
    primary: primary.value,
    secondary: secondary.value,
    additional,
    credits: readCredits(reading["credits"]),
    individualLimit: readIndividualLimit(reading["individualLimit"]),
  };
}

/**
 * Narrow one quota state as it crossed a process boundary.
 *
 * The desktop's bridge and the editor panel hand this state over as JSON, so it
 * arrives untrusted even though this module produced it. A payload this build
 * cannot read is `null` and the caller hides the section: an invented reading
 * would be worse than a missing one, and an invented absence would hide a
 * reading the host actually has.
 *
 * @param value the untrusted state
 * @returns the state, or `null` when it is not one this build can read
 */
export function readQuotaState(value: unknown): ContextQuotaState | null {
  const state = recordOf(value);

  if (state === null) {
    return null;
  }

  switch (state["status"]) {
    case "hidden":
      return CONTEXT_QUOTA_HIDDEN;
    case "loading":
      return { status: "loading" };
    case "unavailable": {
      const reason = state["reason"];
      const detail = state["detail"];

      if (typeof reason !== "string" || typeof detail !== "string") return null;
      if (!(QUOTA_UNAVAILABLE_REASONS as readonly string[]).includes(reason)) return null;

      return { status: "unavailable", reason: reason as QuotaUnavailableReason, detail };
    }
    case "error": {
      const detail = state["detail"];

      return typeof detail === "string" ? { status: "error", detail } : null;
    }
    case "ready": {
      const reading = readReading(state["reading"]);

      return reading === null ? null : { status: "ready", reading };
    }
    default:
      return null;
  }
}

/* ------------------------------------------------------------------------- */
/* The rules that decide what may be drawn                                   */
/* ------------------------------------------------------------------------- */

/**
 * Every window the reading reported, in the order it is drawn.
 *
 * The two named positions first, then the additional ones, preserving the
 * engine's order between them. Empty means the account reported no window at all,
 * which is the "nothing is metered" case rather than an empty picture.
 *
 * @param reading the ready reading
 * @returns the windows to draw
 */
export function quotaWindowsOf(reading: QuotaReading): readonly QuotaWindow[] {
  return [
    ...(reading.primary === null ? [] : [reading.primary]),
    ...(reading.secondary === null ? [] : [reading.secondary]),
    ...reading.additional,
  ];
}

/**
 * Whether one window carries the three members a figure can be drawn from: a
 * name, a used percentage and a reset instant.
 *
 * A window missing one of them is still drawn - the section prints what it has
 * and names the rest - but it is not what makes the section's numbers reliable.
 *
 * @param window the window to inspect
 * @returns whether the window is measured
 */
export function windowIsMeasured(window: QuotaWindow): boolean {
  return window.label.trim() !== "" && window.usedPercent !== null && window.resetsAt !== null;
}

/**
 * The windows that carry all three members.
 *
 * The section uses this to tell "the account reported figures" from "the account
 * reported windows whose figures are incomplete": in the second case it still
 * draws what arrived, and says that no window came with a complete figure, rather
 * than letting a reader take a partial line for a measured one.
 *
 * @param reading the ready reading
 * @returns the measured windows, in drawing order
 */
export function measuredWindowsOf(reading: QuotaReading): readonly QuotaWindow[] {
  return quotaWindowsOf(reading).filter(windowIsMeasured);
}

/** The unit one window length is expressed in. */
export type QuotaDurationUnit = "minutes" | "hours" | "days";

/** One window length, as a count and a unit the copy decides the words for. */
export interface QuotaDuration {
  readonly unit: QuotaDurationUnit;
  readonly count: number;
}

/**
 * One window length in the unit that fits it.
 *
 * Whole days first, then whole hours, then minutes: a five-hour and a weekly
 * window are the two an account reports, and "300 min" beside "7 d" would make a
 * reader do the arithmetic the engine already did. A length that is not a
 * positive measure is `null` - an absent window length, not a zero-length one.
 *
 * @param windowDurationMins the window length as the engine reported it
 * @returns the length, or `null` when there is none to print
 */
export function durationOf(windowDurationMins: number | null): QuotaDuration | null {
  if (
    windowDurationMins === null ||
    !Number.isFinite(windowDurationMins) ||
    windowDurationMins <= 0
  ) {
    return null;
  }

  if (windowDurationMins % 1440 === 0) {
    return { unit: "days", count: windowDurationMins / 1440 };
  }

  if (windowDurationMins % 60 === 0) {
    return { unit: "hours", count: windowDurationMins / 60 };
  }

  return { unit: "minutes", count: Math.round(windowDurationMins) };
}

/**
 * The instant a reset figure names.
 *
 * The service normalizes every reset field to seconds since the epoch, so the
 * conversion happens once, here. A value that is not a non-negative finite number
 * is an unknown reset rather than a date in 1970.
 *
 * @param resetsAtSeconds the reset instant in epoch seconds, or `null`
 * @returns the instant, or `null` when the figure is absent or unusable
 */
export function resetInstantOf(resetsAtSeconds: number | null): Date | null {
  if (resetsAtSeconds === null || !Number.isFinite(resetsAtSeconds) || resetsAtSeconds < 0) {
    return null;
  }

  return new Date(resetsAtSeconds * 1000);
}

/**
 * The section's state for one failed read.
 *
 * The two codes the service layer answers about the read itself become the
 * section's own unavailable reasons, because they are statements about the
 * account and the target. Every other code is a failure this page cannot
 * classify, so it is an error with the engine's sentence - except the client's
 * own transport codes, which are deliberately *not* mapped onto "not connected":
 * a broken socket says nothing about whether a ChatGPT account exists, and a page
 * that conflated them would tell the reader to connect an account they already
 * have.
 *
 * @param failure the failed read's code and sentence
 * @returns the state to draw
 */
export function quotaStateOfFailure(failure: {
  readonly code: string;
  readonly message: string;
}): ContextQuotaState {
  switch (failure.code) {
    case "not-connected":
    case "unsupported-target":
      return { status: "unavailable", reason: failure.code, detail: failure.message };
    case "refused":
    case "rate-limited":
    case "invalid-request":
      return { status: "unavailable", reason: "refused", detail: failure.message };
    default:
      return { status: "error", detail: failure.message };
  }
}
