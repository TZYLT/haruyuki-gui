/**
 * The page tray: the window's leftmost column of page entry points.
 *
 * It is an entry point, not a container. The three entries open pages into the
 * main area; the tray itself holds no cards, cannot be dragged, cannot be
 * reordered and shows no state. Which page is in front is the tab strip's
 * answer, and a second answer here would be a second truth to keep in sync.
 *
 * The entry set is fixed on purpose. It is not "the list of pages": a page whose
 * content is already a rail card has no tray entry, because the rail reaches it,
 * and adding a fourth icon is a product decision rather than an empty slot.
 *
 * Pure rendering: what to do about a page that is already open is the frame's
 * call, so this component only reports the page id it was asked for. That is
 * also why it is testable without a dock -- see the component test.
 */

import type { ReactElement } from "react";

import { useT } from "../i18n/index.js";
import type { MessageKey } from "../i18n/index.js";
import { Icon } from "../icons/index.js";
import type { IconName } from "../icons/index.js";

import "./PageTray.css";

/** What one tray entry shows and which page it opens. */
export interface PageTrayEntry {
  /** The page this entry opens. */
  readonly pageId: string;
  /** The glyph; a page's own tab icon where it declares one. */
  readonly icon: IconName;
  /** Catalogue id of the entry's accessible name. */
  readonly key: MessageKey;
}

/**
 * The fixed entries, in the order the product fixes them.
 *
 * The glyphs are the pages' own: the terminal's definition declares `refresh`,
 * the context page's `info` and settings' `settings`, so a tray entry and the tab
 * it opens show the same shape. The list is written out rather than read from a
 * registry, because the tray is a fixed product order and not a view of whatever
 * a host happened to register.
 */
const TRAY_ENTRIES: readonly PageTrayEntry[] = [
  { pageId: "terminal", icon: "refresh", key: "page.frame.tray.terminal" },
  { pageId: "context", icon: "info", key: "page.frame.tray.context" },
  { pageId: "settings", icon: "settings", key: "page.frame.tray.settings" },
];

/**
 * The strip's own accessible name.
 *
 * An object with a `key` property rather than a bare string because that is the
 * shape the i18n gate resolves a referenced key from, which is what keeps an
 * unused or misspelled id from shipping unnoticed.
 */
const TRAY_LABEL = { key: "page.frame.tray.label" } as const;

/** Props of {@link PageTray}. */
export interface PageTrayProps {
  /**
   * Show the page behind an entry.
   *
   * The tray does not decide what "show" means: an entry for an open page has to
   * focus its tab instead of opening a second copy, and only the frame knows what
   * is open. Which instance counts as the open one -- the most recent one, for a
   * page the dock may hold several copies of -- is the frame's answer too, so the
   * callback below is the whole contract and the tray reads no session state.
   *
   * @param pageId the page the clicked entry names
   */
  onOpen(pageId: string): void;
  /** Optional shell-supplied entry list; defaults to the three fixed base pages. */
  readonly entries?: readonly PageTrayEntry[];
}

/**
 * Render the page tray.
 *
 * @param props tray props
 * @returns the entry strip
 */
export function PageTray({ onOpen, entries = TRAY_ENTRIES }: PageTrayProps): ReactElement {
  const t = useT();

  return (
    <nav className="hz-tray" aria-label={t(TRAY_LABEL.key)}>
      <ul className="hz-tray__list">
        {entries.map((entry) => {
          const label = t(entry.key);

          return (
            <li key={entry.pageId}>
              <button
                type="button"
                className="hz-tray__entry"
                data-page-id={entry.pageId}
                aria-label={label}
                title={label}
                onClick={() => onOpen(entry.pageId)}
              >
                <Icon name={entry.icon} size={16} />
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
