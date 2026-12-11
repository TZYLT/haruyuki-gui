/**
 * Turning the catalogue's raw sentences into the copy overrides a page module accepts.
 *
 * ## Why this is one function
 *
 * The page modules under `packages/ui` declare their own closed key sets and accept
 * a partial override map so a host can resolve the wording from its locale. Doing
 * that projection inline three times would be three chances for one surface to
 * forget a key and fall back to the module's English defaults -- which is exactly
 * the bug a Chinese window shows.
 *
 * ## Why the raw template, not the formatted sentence
 *
 * A copy key may carry placeholders (`{count}`, `{label}`). The page module owns
 * the values and fills them itself, so what a host must hand over is the template.
 * Asking the translator to format it would either throw on the spot (a placeholder
 * with no value) or bake one call's numbers into every later render.
 *
 * ## Why a key the catalogue has not copied yet is skipped
 *
 * A page module may declare a key before the locale owner has added it. The raw
 * lookup therefore falls back to English and, when even that is absent, leaves the
 * key out, so the page draws its module's own default for that one sentence
 * instead of the whole surface failing.
 */

import { CATALOGUES, type Locale } from "@haruyuki/ui";

/** The catalogue's raw message map for one locale. */
type MessageTable = Readonly<Record<string, string>>;

/**
 * Resolve every key of one surface from the catalogue's raw sentences.
 *
 * @param keys the surface's declared keys, in reading order
 * @param locale the resolved locale
 * @returns the overrides for the keys the catalogue knows
 */
export function catalogueCopyOf<Key extends string>(
  keys: readonly Key[],
  locale: Locale,
): Partial<Record<Key, string>> {
  const table = CATALOGUES[locale] as MessageTable;
  const fallback = CATALOGUES.en as MessageTable;
  const resolved: Partial<Record<Key, string>> = {};

  for (const key of keys) {
    const raw = table[key] ?? fallback[key];

    if (typeof raw === "string") resolved[key] = raw;
  }

  return resolved;
}
