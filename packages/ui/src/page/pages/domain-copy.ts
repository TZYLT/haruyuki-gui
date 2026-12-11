/**
 * Translators that resolve a page's own copy keys through the shared catalogue.
 *
 * ## Why a mapping exists at all
 *
 * The search, schedule and memory bodies already key their sentences with
 * catalogue keys, so a host hands them `useT()` unchanged. The topic and dream
 * bodies were written before their catalogue entries landed: their copy packages
 * key sentences the page's own way (`status.heading`, or the page's full
 * `page.topic.modeLabel`), and a host that passed `useT()` directly would be
 * type-incorrect. This module is the one place that turns those two tables into
 * catalogue lookups, so neither page body has to know the catalogue exists.
 *
 * ## Why the mapping is a complete record
 *
 * `satisfies Record<DreamCopyKey, MessageKey>` is checked in both directions: a
 * dream sentence the catalogue does not carry is a compile error, and a catalogue
 * key the page never draws is an excess property. That is what makes "the page's
 * wording" and "the shared catalogue" one statement rather than two that happen
 * to agree today.
 *
 * ## The one documented exception
 *
 * The topic page's five agent-wide degradation sentences are
 * `page.topic.all.reason.*`, which exceed the catalogue's four-segment key
 * grammar. The catalogue part says so in its own header; those five resolve from
 * the page's English table, and every other topic sentence comes from the
 * catalogue. `TOPIC_CATALOGUE_EXCEPTIONS` names them, so the fallback is one
 * visible list rather than a lookup that silently misses.
 *
 * A sentence added to the page's table ahead of its catalogue entry resolves the
 * same way: the page ships an English default for every key it draws, and a
 * catalogue that has not grown yet must not blank out a working page.
 */

import { useCallback } from "react";

import { CATALOGUES, useT, type MessageKey } from "../../i18n/index.js";
import { dreamTranslator, type DreamCopyKey, type DreamTranslate } from "../dream/index.js";
import {
  DEFAULT_TOPIC_TRANSLATOR,
  type TopicCopyKey,
  type TopicTranslator,
} from "../topic/index.js";

/**
 * The dream page's own keys, addressed in the shared catalogue.
 *
 * Every entry is the page's key with the catalogue's `page.dream.` prefix, which
 * is the mapping the catalogue part describes. The run-opening sentences are
 * excluded from the record below and listed in
 * {@link DREAM_CATALOGUE_PENDING}: the page ships them before their catalogue
 * entries land, and they resolve from the module's own English table until the
 * catalogue grows.
 */
const DREAM_MESSAGE_KEYS = {
  title: "page.dream.title",
  unknown: "page.dream.unknown",
  retry: "page.dream.retry",
  "status.heading": "page.dream.status.heading",
  "status.enabled": "page.dream.status.enabled",
  "status.on": "page.dream.status.on",
  "status.off": "page.dream.status.off",
  "status.running": "page.dream.status.running",
  "status.runningSince": "page.dream.status.runningSince",
  "status.runningUsage": "page.dream.status.runningUsage",
  "status.runningTier": "page.dream.status.runningTier",
  "status.notRunning": "page.dream.status.notRunning",
  "status.lastRun": "page.dream.status.lastRun",
  "status.lastRunEntry": "page.dream.status.lastRunEntry",
  "status.noLastRun": "page.dream.status.noLastRun",
  "status.nextEligible": "page.dream.status.nextEligible",
  "status.nextEligibleAt": "page.dream.status.nextEligibleAt",
  "status.noNextEligible": "page.dream.status.noNextEligible",
  "status.refresh": "page.dream.status.refresh",
  "settings.heading": "page.dream.settings.heading",
  "settings.enabled": "page.dream.settings.enabled",
  "settings.budget": "page.dream.settings.budget",
  "settings.budgetHint": "page.dream.settings.budgetHint",
  "settings.tiers": "page.dream.settings.tiers",
  "settings.save": "page.dream.settings.save",
  "settings.saving": "page.dream.settings.saving",
  "settings.saved": "page.dream.settings.saved",
  "settings.unconfirmed": "page.dream.settings.unconfirmed",
  "settings.saveFailed": "page.dream.settings.saveFailed",
  "settings.unavailable": "page.dream.settings.unavailable",
  "notes.heading": "page.dream.notes.heading",
  "notes.label": "page.dream.notes.label",
  "notes.hint": "page.dream.notes.hint",
  "notes.placeholder": "page.dream.notes.placeholder",
  "notes.add": "page.dream.notes.add",
  "notes.adding": "page.dream.notes.adding",
  "notes.remove": "page.dream.notes.remove",
  "notes.removing": "page.dream.notes.removing",
  "notes.counter": "page.dream.notes.counter",
  "notes.refresh": "page.dream.notes.refresh",
  "notes.emptyTitle": "page.dream.notes.emptyTitle",
  "notes.emptyBody": "page.dream.notes.emptyBody",
  "notes.added": "page.dream.notes.added",
  "notes.alreadyGone": "page.dream.notes.alreadyGone",
  "notes.clear": "page.dream.notes.clear",
  "notes.clearing": "page.dream.notes.clearing",
  "notes.cleared": "page.dream.notes.cleared",
  "notes.clearFailed": "page.dream.notes.clearFailed",
  "notes.addFailed": "page.dream.notes.addFailed",
  "notes.removeFailed": "page.dream.notes.removeFailed",
  "notes.unavailable": "page.dream.notes.unavailable",
  "run.heading": "page.dream.run.heading",
  "run.budget": "page.dream.run.budget",
  "run.budgetHint": "page.dream.run.budgetHint",
  "run.start": "page.dream.run.start",
  "run.running": "page.dream.run.running",
  "run.inProgress": "page.dream.run.inProgress",
  "run.started": "page.dream.run.started",
  "run.startedUnread": "page.dream.run.startedUnread",
  "run.runId": "page.dream.run.runId",
  "run.refused": "page.dream.run.refused",
  "run.failed": "page.dream.run.failed",
  "run.outcomeNote": "page.dream.run.outcomeNote",
  "run.unavailable": "page.dream.run.unavailable",
  "validation.budget": "page.dream.validation.budget",
  "validation.budgetTooLarge": "page.dream.validation.budgetTooLarge",
  "validation.noteEmpty": "page.dream.validation.noteEmpty",
  "validation.noteTooLong": "page.dream.validation.noteTooLong",
  "validation.queueFull": "page.dream.validation.queueFull",
  "failure.refused": "page.dream.failure.refused",
  "failure.transport": "page.dream.failure.transport",
  "failure.permission": "page.dream.failure.permission",
  "failure.engine": "page.dream.failure.engine",
  "failure.invalid": "page.dream.failure.invalid",
  "failure.malformed": "page.dream.failure.malformed",
} as const satisfies Record<Exclude<DreamCopyKey, DreamCataloguePendingKey>, MessageKey>;

/**
 * The dream sentences that are ahead of their catalogue entries.
 *
 * They are drawn from the page's English defaults until the catalogue carries
 * them, which is the same documented fallback the topic page's five exception
 * keys take.
 */
type DreamCataloguePendingKey =
  | "status.openRun"
  | "status.opening"
  | "status.openedRun"
  | "status.openMissing"
  | "status.openFailed";

/** The default translator for the pending sentences. */
const DEFAULT_DREAM_TRANSLATOR = dreamTranslator();

/** The pending keys, as a set, so the guard is one lookup. */
const DREAM_CATALOGUE_PENDING: ReadonlySet<DreamCopyKey> = new Set<DreamCopyKey>([
  "status.openRun",
  "status.opening",
  "status.openedRun",
  "status.openMissing",
  "status.openFailed",
]);

/**
 * Whether a dream sentence is one of the pending catalogue entries.
 *
 * @param key the page's copy key
 * @returns whether it resolves from the page's default table
 */
function isDreamCataloguePending(key: DreamCopyKey): key is DreamCataloguePendingKey {
  return DREAM_CATALOGUE_PENDING.has(key);
}

/** The five topic keys the catalogue's key grammar cannot address. */
const TOPIC_CATALOGUE_EXCEPTIONS: ReadonlySet<TopicCopyKey> = new Set<TopicCopyKey>([
  "page.topic.all.reason.noAgentWideWire",
  "page.topic.all.reason.perConversationReads",
  "page.topic.all.reason.defaultConversationNotListed",
  "page.topic.all.reason.visibilityDecidedByHost",
  "page.topic.all.reason.enumerationTruncated",
]);

/**
 * Build the dream page's translator from the active catalogue.
 *
 * @returns a translator that resolves every dream sentence in the host locale
 */
export function useDreamTranslator(): DreamTranslate {
  const t = useT();

  return useCallback<DreamTranslate>(
    (key, values) => {
      // A sentence declared ahead of the catalogue resolves from the page's own
      // English table; a catalogue that has not grown yet must not blank out a
      // working page.
      if (isDreamCataloguePending(key)) {
        return DEFAULT_DREAM_TRANSLATOR(key, values);
      }

      const messageKey = DREAM_MESSAGE_KEYS[key];

      return values === undefined ? t(messageKey) : t(messageKey, values);
    },
    [t],
  );
}

/**
 * Whether the shared catalogue declares one key.
 *
 * Read from the catalogue the translator falls back to, which is the one every
 * locale resolves through, so a key present here is formattable in each locale.
 *
 * @param key the page's copy key
 * @returns whether the catalogue owns the sentence
 */
function catalogueHas(key: string): boolean {
  const english = CATALOGUES.en as Readonly<Record<string, string | undefined>>;

  return english[key] !== undefined;
}

/**
 * Build the topic page's translator from the active catalogue.
 *
 * The five degradation sentences fall back to the page's English table, because
 * their keys are outside the catalogue's grammar. Every other key is a catalogue
 * lookup, so the page's chrome follows the host locale like the rest of the
 * frame.
 *
 * @returns a translator that resolves the topic page's sentences
 */
export function useTopicTranslator(): TopicTranslator {
  const t = useT();

  return useCallback<TopicTranslator>(
    (key, values) => {
      if (TOPIC_CATALOGUE_EXCEPTIONS.has(key)) {
        return DEFAULT_TOPIC_TRANSLATOR(key, values);
      }

      // A sentence this page declares ahead of the catalogue resolves from the
      // module's own English table. A page that shipped its defaults and then
      // crashed because the shared catalogue has not grown yet would make adding
      // one sentence a breaking change for every shell.
      if (!catalogueHas(key)) {
        return DEFAULT_TOPIC_TRANSLATOR(key, values);
      }

      // Every key reaching this branch is a catalogue key; the set above is the
      // only subset that is not, and it returned already.
      const messageKey = key as MessageKey;

      return values === undefined ? t(messageKey) : t(messageKey, values);
    },
    [t],
  );
}
