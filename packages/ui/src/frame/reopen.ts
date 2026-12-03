/**
 * Opening a page that is already open.
 *
 * `openPage` has two things to do when the dock already holds the instance the
 * request names: bring that tab to the front, and hand it the params of this
 * request. The first alone is what the frame used to do, and it is enough for a
 * click that only wants the page -- but not for a request that names a place
 * inside it. The page reads its params from its host, so a tab that is focused
 * and never handed the new params keeps drawing the view it was opened with: a
 * command that says "show me the usage section" would move the tab and leave the
 * reader at the top of the page.
 *
 * ## What an open request does to the instance's params
 *
 * The params of the request *are* the instance's params, exactly as they would
 * be for a tab opened fresh: the page persists nothing into them afterwards, and
 * an instance that kept a key the new request did not name would answer a later
 * request with the destination of an older one. A request that carries no params
 * at all (`undefined`) is not a params request -- a rail click or a page-picker
 * choice is "show me this page" -- so it focuses the instance and leaves what it
 * already carries alone.
 *
 * A dock panel *merges* the params it is given (`dockview`'s own `update`), so a
 * key the request omits would silently survive. The record handed over therefore
 * spells those keys as `undefined`, which is the dock's documented "remove this
 * key": the merge drops an explicit `undefined`, and a page never sees one.
 *
 * ## What a request never removes
 *
 * A tab's name is display data, not a destination. A request that names no title
 * -- a focus from a surface that only knows the pair, or a page asking the frame
 * for another view of the same conversation -- has not said the conversation is
 * nameless, and removing the title would turn a named tab back into its fallback
 * label the moment anything focused it. The name the tab already carries is
 * therefore kept; a request that names a title of its own still replaces it.
 *
 * ## Why equal params are still delivered
 *
 * Whether a request that repeats the previous params should move the reader is
 * not this module's question: the page is the one that knows what it can show
 * and where the reader was. The module delivers what the request carries and
 * focuses; the page decides, per request identity, whether that is a landing it
 * has already made.
 */

import { pageParamsOf } from "./instance.js";

/** The part of a dock panel that re-opening needs; shaped structurally for tests. */
export type ReopenablePanel = {
  /** The panel's current params, as the dock holds them. */
  readonly params?: unknown;
  readonly api: {
    /** Bring the panel's tab to the front. */
    setActive(): void;
    /**
     * Replace the panel's params, which re-renders the page with them.
     *
     * Optional because this seam is shaped structurally: a host that cannot
     * replace params keeps the focus-only behaviour instead of failing to open
     * the page at all.
     */
    updateParameters?(params: Record<string, unknown>): void;
  };
};

/**
 * The params a re-open request never removes.
 *
 * `title` is the name the tab draws, not a place inside the page. A request that
 * names no title has said nothing about the conversation's name, so the frame
 * keeps the one the tab already shows. Everything else the request omits is a
 * destination the reader has left, and is removed as before.
 */
const CARRIED_PARAMS: readonly string[] = ["title"];

/**
 * The params an open instance should hold after a request.
 *
 * @param panel the instance being re-opened
 * @param pageId the routing key the panel carries alongside the page's own params
 * @param params the params this request carries
 * @returns the record to hand the dock, with removed keys marked `undefined`
 */
function paramsOf(
  panel: ReopenablePanel,
  pageId: string,
  params: Record<string, unknown>,
): Record<string, unknown> {
  const next: Record<string, unknown> = { pageId, ...params };
  const previous = pageParamsOf(panel.params);

  for (const key of Object.keys(previous)) {
    if (CARRIED_PARAMS.includes(key)) continue;
    if (!Object.hasOwn(next, key)) next[key] = undefined;
  }

  return next;
}

/**
 * Focus an open instance, and hand it the params of the request that named it.
 *
 * @param panel the instance the request resolved to
 * @param pageId the page the request named
 * @param params the request's params, or nothing for a request that names no view
 */
export function reopenInstance(
  panel: ReopenablePanel,
  pageId: string,
  params?: Record<string, unknown>,
): void {
  // Before the params, not after: a page that lands somewhere does so while it
  // is on screen, and a tab in a background group only becomes visible when it
  // is activated.
  panel.api.setActive();

  if (params === undefined) return;

  panel.api.updateParameters?.(paramsOf(panel, pageId, params));
}
