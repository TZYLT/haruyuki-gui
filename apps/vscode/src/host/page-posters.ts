/**
 * Reaching every open page's document, by page.
 *
 * Why this is its own module
 *   The assembly used to hold one status poster and one preference poster, which
 *   was correct while the host could show a single page. Now it can show
 *   several, and the difference is not a detail of the assembly: it is a small
 *   collection with its own lifetime rules (install on open, drop on close, tell
 *   all of them), and it grew the assembly past the size this repository allows
 *   a file to reach.
 *
 * Why a `Map` and not a set
 *   Disposal has to drop exactly the poster its own page installed. A rebuild
 *   disposes the previous link *after* the new one exists, so an unconditional
 *   clear would wipe the document that just replaced it -- the assembly has
 *   carried that comment for a while, and it is still the rule here.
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
 * The posters of one kind of message.
 *
 * @typeParam M the message shape this family carries
 */
export interface PagePosters<M> {
  /** Install the poster for one page, replacing whatever that page had. */
  set(pageId: PageId, post: Poster<M>): void;
  /** Drop one page's poster, but only when it is still the one given. */
  drop(pageId: PageId, post: Poster<M>): void;
  /** Tell every open page, in the order they were opened. */
  post(message: M): void;
  /** Drop every poster, for a teardown. */
  clear(): void;
  /** How many pages would hear a message; for a diagnostic and for a test. */
  size(): number;
}

/**
 * Build one family of posters.
 *
 * @returns the family, empty until a page opens
 */
export function createPagePosters<M>(): PagePosters<M> {
  const byPage = new Map<PageId, Poster<M>>();

  return {
    set(pageId, post) {
      byPage.set(pageId, post);
    },
    drop(pageId, post) {
      // Identity, not merely the key: a page that closed after its replacement
      // was installed must not take the replacement down with it.
      if (byPage.get(pageId) === post) byPage.delete(pageId);
    },
    post(message) {
      // Snapshot before calling: a poster that throws would otherwise stop the
      // remaining pages from hearing a message they are owed. Each call is
      // isolated for the same reason.
      for (const post of [...byPage.values()]) {
        try {
          post(message);
        } catch {
          // A document that cannot receive is a closed document, and the frame
          // that arrives for it is already lost. The next page must still hear.
        }
      }
    },
    clear() {
      byPage.clear();
    },
    size() {
      return byPage.size;
    },
  };
}
