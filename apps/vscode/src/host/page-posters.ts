/**
 * Reaching every open panel's document, by page and by instance.
 *
 * Why this is its own module
 *   The assembly used to hold one status poster and one preference poster, which
 *   was correct while the host could show a single page. Now it can show
 *   several, and the difference is not a detail of the assembly: it is a small
 *   collection with its own lifetime rules (install on open, drop on close, tell
 *   all of them), and it grew the assembly past the size this repository allows
 *   a file to reach.
 *
 * Why the key is the page plus its instance
 *   A page id names a page; the instance key names which document of that page.
 *   The host can now show two documents of one page -- two conversations, or two
 *   views of one -- and each has its own `postMessage`. A single slot per page
 *   would let the second document's poster replace the first's, and the first tab
 *   would sit there looking connected while nothing reached it. So the two levels
 *   are the two levels the panel host already keys by, and the slot itself is
 *   {@link instanceSlot}'s answer, shared with the link map so the two
 *   collections cannot disagree about which document is which.
 *
 * Why disposal drops by identity
 *   A rebuild disposes the previous link *after* the new one exists, so an
 *   unconditional clear would wipe the document that just replaced it. The same
 *   rule applies to both poster families.
 *
 * Why the reader is a function rather than a value
 *   A document is a fresh page on every open and every reload, so the whole point
 *   is to be able to re-post what is stored at the moment somebody asks, not what
 *   was stored when this module was built.
 */

import type { PageId } from "@haruyuki/ui";

/** One message a page's document accepts. */
type Poster<M> = (message: M) => void;

/**
 * The slot one instance occupies within its page's map.
 *
 * The same rule the panel host applies to its own map of open panels: `null`
 * means the page exists once, and the empty string is that slot, because a page's
 * own keys are non-empty by construction (the conversation's window key is
 * NUL-prefixed, and an engine id is never empty). Exported so the link map and
 * both poster families are keyed by one answer rather than three copies of the
 * same ternary.
 *
 * @param instanceKey the instance, or `null` for a page that has only one
 * @returns the slot that instance occupies in its page's map
 */
export function instanceSlot(instanceKey: string | null): string {
  return instanceKey ?? "";
}

/**
 * The posters of one kind of message.
 *
 * @typeParam M the message shape this family carries
 */
export interface PagePosters<M> {
  /** Install the poster for one instance of one page, replacing its own. */
  set(pageId: PageId, instanceKey: string | null, post: Poster<M>): void;
  /** Drop one instance's poster, but only when it is still the one given. */
  drop(pageId: PageId, instanceKey: string | null, post: Poster<M>): void;
  /** Tell every open document, in the order they were opened. */
  post(message: M): void;
  /** Drop every poster, for a teardown. */
  clear(): void;
  /** How many documents would hear a message; for a diagnostic and for a test. */
  size(): number;
}

/**
 * Build one family of posters.
 *
 * @returns the family, empty until a page opens
 */
export function createPagePosters<M>(): PagePosters<M> {
  const byPage = new Map<PageId, Map<string, Poster<M>>>();

  return {
    set(pageId, instanceKey, post) {
      const byInstance = byPage.get(pageId) ?? new Map<string, Poster<M>>();

      byInstance.set(instanceSlot(instanceKey), post);
      byPage.set(pageId, byInstance);
    },
    drop(pageId, instanceKey, post) {
      const byInstance = byPage.get(pageId);
      const slot = instanceSlot(instanceKey);

      // Identity, not merely the key: a document that closed after its
      // replacement was installed must not take the replacement down with it.
      if (byInstance?.get(slot) !== post) return;

      byInstance.delete(slot);

      if (byInstance.size === 0) byPage.delete(pageId);
    },
    post(message) {
      // Snapshot before calling: a poster that throws would otherwise stop the
      // remaining documents from hearing a message they are owed. Each call is
      // isolated for the same reason.
      for (const byInstance of [...byPage.values()]) {
        for (const post of [...byInstance.values()]) {
          try {
            post(message);
          } catch {
            // A document that cannot receive is a closed document, and the frame
            // that arrives for it is already lost. The next one must still hear.
          }
        }
      }
    },
    clear() {
      byPage.clear();
    },
    size() {
      let total = 0;

      for (const byInstance of byPage.values()) total += byInstance.size;

      return total;
    },
  };
}
