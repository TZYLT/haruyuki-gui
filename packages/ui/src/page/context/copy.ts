/**
 * The copy the two new context sections draw, and the translator a host injects.
 *
 * ## Why the keys live here and the text arrives by injection
 *
 * The shared catalogues under `i18n/locales` are owned by the copy package, and
 * the context page's sections may not edit them. So this module declares the keys
 * it needs, ships an English default for each one, and takes an override map
 * through the page injection. A host that owns the catalogue resolves these keys
 * to its own locale and passes the result in; a test or a shell that has not
 * wired the catalogue yet gets the defaults.
 *
 * The keys follow the catalogue's own grammar - a closed namespace, then two to
 * four lowerCamelCase segments - so they can be copied into the catalogues
 * without renaming. The values are plain strings or `{name}` templates rather
 * than ICU messages, because this module has no formatter of its own: the page's
 * two new sections substitute the named arguments below, and a translation may
 * reorder them.
 *
 * ## Why the existing sections keep their own mechanism
 *
 * The share, parts and usage sections draw through `useT()` and the catalogue,
 * because their keys already ship there. This module is not a second translation
 * mechanism for those sections: it exists for the two sections whose keys the
 * catalogue does not have yet, and a host that adds them later changes where the
 * sentences come from without touching either component.
 *
 * ## Why the sections print no numbers through this module
 *
 * The quota section's figures are formatted by `quota.ts` and drawn by the
 * section; only the words around them are here. That keeps "which numbers may be
 * shown" in one module and "what they are called" in another, so a translation
 * cannot change a figure.
 */

/**
 * The English defaults, one per key the two sections draw.
 *
 * Frozen so a caller cannot edit them for the next page instance. The keys are
 * the identifiers a host's override map uses, so the map and this table cannot
 * disagree about which sentences exist.
 */
export const CONTEXT_COPY_DEFAULTS = Object.freeze({
  /* Plan quota ------------------------------------------------------------- */
  "page.context.quota.heading": "Plan quota",
  "page.context.quota.source": "Source: the ChatGPT plan usage read (usage.chatgpt).",
  "page.context.quota.loading": "Reading the plan usage…",
  "page.context.quota.plan": "Plan",
  "page.context.quota.planUnknown": "Plan not reported",
  "page.context.quota.limitReached": "Limit reached",
  "page.context.quota.rateLimitedBy": "Limited by {type}",
  "page.context.quota.windowUsed": "Used",
  "page.context.quota.windowReset": "Resets",
  "page.context.quota.windowLength": "Window length",
  "page.context.quota.notReported": "Not reported",
  "page.context.quota.percent": "{value}%",
  "page.context.quota.durationMinutes": "{count} min",
  "page.context.quota.durationHours": "{count} h",
  "page.context.quota.durationDays": "{count} d",
  "page.context.quota.incomplete":
    "No window reported a complete figure. The lines below carry what the account did report.",
  "page.context.quota.unbilled":
    "The account reports no metered quota window, so there is no usage figure to measure.",
  "page.context.quota.credits": "Credits",
  "page.context.quota.creditsUnlimited": "Unlimited",
  "page.context.quota.creditsAvailable": "{count} available",
  "page.context.quota.creditsBalance": "Balance {balance}",
  "page.context.quota.creditsNone": "None available",
  "page.context.quota.individualLimit": "Spend limit",
  "page.context.quota.individualLimitValue": "{used} of {limit}",
  "page.context.quota.individualRemainingLabel": "Remaining",
  "page.context.quota.individualRemaining": "{percent}% remaining",
  "page.context.quota.notConnectedTitle": "No ChatGPT account is connected",
  "page.context.quota.notConnectedDescription":
    "Connect a ChatGPT account for this provider store to see how much of its plan is used.",
  "page.context.quota.unsupportedTitle": "This target cannot report plan quota",
  "page.context.quota.unsupportedDescription":
    "The engine answers that the provider store this read names does not serve the plan usage read.",
  "page.context.quota.refusedTitle": "The plan usage read was refused",
  "page.context.quota.errorTitle": "The plan usage could not be read",

  /* Pending context changes ------------------------------------------------ */
  "page.context.pending.heading": "Pending context changes",
  "page.context.pending.loading": "Checking what is waiting to apply…",
  "page.context.pending.waitingTitle": "Changes are waiting to apply",
  "page.context.pending.waitingDescription":
    "The conversation registered changes that its frozen context prefix has not applied yet.",
  "page.context.pending.clearTitle": "Nothing waiting to apply",
  "page.context.pending.clearDescription":
    "The frozen context prefix and the live declarations agree.",
  "page.context.pending.noSnapshotTitle": "No frozen context prefix yet",
  "page.context.pending.noSnapshotDescription":
    "This conversation has not frozen a context prefix, so there is nothing to compare a registered change against.",
  "page.context.pending.toolsHeading": "Tool declarations",
  "page.context.pending.toolsChanged": "The live tool declarations differ from the frozen ones.",
  "page.context.pending.toolsUnchanged": "The tool declarations match the frozen ones.",
  "page.context.pending.toolsAdded": "Added: {names}",
  "page.context.pending.toolsRemoved": "Removed: {names}",
  "page.context.pending.memoryHeading": "Memory",
  "page.context.pending.memoryPending": "A memory change is registered.",
  "page.context.pending.memoryClean": "No memory change is registered.",
  "page.context.pending.memoryUnknown":
    "The memory half could not be read, so the difference is unknown.",
  "page.context.pending.memoryUnattributed":
    "The report does not say whether the waiting change is in the memory half.",
  "page.context.pending.memoryOff":
    "Memory is off for this agent, so it is not part of this report.",
  "page.context.pending.dirty":
    "The memory working tree has uncommitted changes. These are not counted as pending.",
  "page.context.pending.unansweredTitle": "Nobody answered the pending read",
  "page.context.pending.unsupportedTitle": "This backend cannot report pending changes",
  "page.context.pending.refusedTitle": "The engine refused the pending read",
});

/** One key the two sections draw. */
export type ContextCopyKey = keyof typeof CONTEXT_COPY_DEFAULTS;

/** The values a template may be given, by name. */
export type ContextCopyValues = Readonly<Record<string, string | number>>;

/** A translator for this page's own copy, over the injected overrides. */
export type ContextTranslator = (key: ContextCopyKey, values?: ContextCopyValues) => string;

/** A host's replacement sentences, by key. */
export type ContextCopyOverrides = Partial<Record<ContextCopyKey, string>>;

/**
 * Fill one `{name}` template.
 *
 * Substitution is literal and one pass: a value is inserted verbatim, and a
 * placeholder with no supplied value is left visible rather than silently
 * emptied, because a dropped word widens a claim (a missing count would read as
 * "some") while a visible placeholder is reported as a defect.
 *
 * @param template the sentence to fill
 * @param values the named values, when the sentence needs any
 * @returns the finished sentence
 */
export function fillContextTemplate(template: string, values?: ContextCopyValues): string {
  if (values === undefined) return template;

  return template.replace(/\{(\w+)\}/gu, (placeholder, name: string) => {
    const value = values[name];

    return value === undefined ? placeholder : String(value);
  });
}

/**
 * Build the translator one page instance draws with.
 *
 * @param overrides the host's sentences, when it has them
 * @returns a translator that falls back to the English default per key
 */
export function contextTranslator(overrides?: ContextCopyOverrides): ContextTranslator {
  return (key, values) => {
    const template = overrides?.[key] ?? CONTEXT_COPY_DEFAULTS[key];

    return fillContextTemplate(template, values);
  };
}
