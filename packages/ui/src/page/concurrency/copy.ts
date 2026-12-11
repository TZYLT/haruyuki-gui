/**
 * The sentences the concurrent-work page draws, their English defaults, and the
 * translator that resolves them.
 *
 * Every key this page draws is a catalogue message, and the module ships one
 * English default per key so a host whose locale has not copied a sentence yet
 * still draws words instead of a hole. A host that owns the catalogue resolves
 * these keys to its own locale; a host that has not wired the catalogue gets the
 * defaults, which is the same arrangement the topic and dream pages use.
 *
 * The defaults are templates with `{name}` placeholders so a sentence can carry
 * a count or an excerpt and a translation can reorder it. Substitution is
 * literal: a value is inserted verbatim, and a placeholder with no supplied
 * value stays visible instead of quietly emptying the sentence.
 *
 * Every key stays inside the catalogue's grammar -- a `page.` prefix and at most
 * three lowerCamelCase segments -- which is why the four run states are
 * `page.concurrency.subagents.pending` rather than carrying a separate `status`
 * segment: that spelling would have five segments and no catalogue could hold it.
 */

/** The English defaults, one per key this page draws. Frozen so no caller edits them. */
export const CONCURRENCY_COPY_DEFAULTS = Object.freeze({
  "page.concurrency.queue.heading": "Queued turns",
  "page.concurrency.queue.show": "Show the queue ({count})",
  "page.concurrency.queue.hide": "Hide the queue",
  "page.concurrency.queue.loading": "Reading the queue…",
  "page.concurrency.queue.emptyTitle": "No turns are waiting",
  "page.concurrency.queue.emptyBody": "A turn sent while another one runs waits here.",
  "page.concurrency.queue.errorTitle": "The queue could not be read",
  "page.concurrency.queue.paused": "Paused by an interrupt",
  "page.concurrency.queue.remove": "Remove",
  "page.concurrency.queue.removing": "Removing…",
  "page.concurrency.queue.removeName": "Remove the queued turn: {excerpt}",
  "page.concurrency.queue.removedDequeued": "The engine dequeued that turn.",
  "page.concurrency.queue.removedCancelled": "The engine cancelled that turn.",
  "page.concurrency.queue.removedPlain": "That turn left the queue.",
  "page.concurrency.queue.alreadyGone": "That turn was no longer queued; the queue was read again.",
  "page.concurrency.queue.removeFailed": "That turn could not be removed.",
  "page.concurrency.queue.noRemovableId":
    "The engine named no removable id for this turn, so it cannot be removed here.",
  "page.concurrency.queue.unavailable": "This host cannot remove queued turns.",

  "page.concurrency.subagents.heading": "Subagent runs",
  "page.concurrency.subagents.loading": "Reading the subagent runs…",
  "page.concurrency.subagents.emptyTitle": "No subagent runs",
  "page.concurrency.subagents.emptyBody":
    "A delegated task appears here while it works and after it ends.",
  "page.concurrency.subagents.errorTitle": "The subagent runs could not be read",
  // The four states a run can be in. The catalogue grammar has room for two to
  // four segments after the namespace, so the `status` segment the older
  // spelling carried is gone: `page.concurrency.subagents.pending` is the key.
  "page.concurrency.subagents.pending": "Pending",
  "page.concurrency.subagents.running": "Running",
  "page.concurrency.subagents.completed": "Completed",
  "page.concurrency.subagents.error": "Failed",
  "page.concurrency.subagents.tokens": "{count} tokens",
  "page.concurrency.subagents.tokensUnknown": "tokens not reported",
  "page.concurrency.subagents.duration": "{seconds} s",
  "page.concurrency.subagents.durationUnknown": "duration not reported",
  "page.concurrency.subagents.nested": "Nested run",
  "page.concurrency.subagents.readTranscript": "Read transcript",
  "page.concurrency.subagents.readTranscriptName": "Read the transcript of {label}",
  "page.concurrency.subagents.transcriptUnavailable": "This host cannot read subagent transcripts.",
  "page.concurrency.subagents.readFailed": "The transcript could not be read.",
} as const satisfies Record<string, string>);

/** One copy key this page draws. */
export type ConcurrencyCopyKey = keyof typeof CONCURRENCY_COPY_DEFAULTS;

/** The named values a template may carry. */
export type ConcurrencyCopyValues = Readonly<Record<string, string | number>>;

/** A translator for this page's keys; a host resolves them to its own locale. */
export type ConcurrencyTranslator = (
  key: ConcurrencyCopyKey,
  values?: ConcurrencyCopyValues,
) => string;

/** Every key, in declaration order; useful to a host that audits the catalogue. */
export const CONCURRENCY_COPY_KEYS: readonly ConcurrencyCopyKey[] = Object.freeze(
  Object.keys(CONCURRENCY_COPY_DEFAULTS) as ConcurrencyCopyKey[],
);

/** A `{name}` placeholder. Only the placeholder itself is replaced. */
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;

/**
 * Substitute named values into one template.
 *
 * @param template the sentence with `{name}` placeholders
 * @param values the named values; omitted means no substitution
 * @returns the sentence with the supplied values inserted
 */
export function fillConcurrencyTemplate(template: string, values?: ConcurrencyCopyValues): string {
  if (values === undefined) {
    return template;
  }

  return template.replace(PLACEHOLDER, (placeholder: string, name: string) => {
    const value = values[name];

    return value === undefined ? placeholder : String(value);
  });
}

/** The translator that answers from {@link CONCURRENCY_COPY_DEFAULTS}. */
export const DEFAULT_CONCURRENCY_TRANSLATOR: ConcurrencyTranslator = (key, values) =>
  fillConcurrencyTemplate(CONCURRENCY_COPY_DEFAULTS[key], values);

/**
 * Build a translator that prefers a caller's strings over the defaults.
 *
 * @param overrides the copy package's resolved strings, when it has them
 * @returns a translator that resolves every key this page draws
 */
export function concurrencyTranslator(
  overrides?: Partial<Record<ConcurrencyCopyKey, string>>,
): ConcurrencyTranslator {
  if (overrides === undefined) {
    return DEFAULT_CONCURRENCY_TRANSLATOR;
  }

  const resolved: Record<ConcurrencyCopyKey, string> = { ...CONCURRENCY_COPY_DEFAULTS };

  for (const key of CONCURRENCY_COPY_KEYS) {
    const value = overrides[key];

    if (value !== undefined) {
      resolved[key] = value;
    }
  }

  return (key, values) => fillConcurrencyTemplate(resolved[key], values);
}
