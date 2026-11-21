/**
 * The shell a page is drawn inside.
 *
 * The surface owns exactly four slots, in a fixed order: title, toolbar, body,
 * footer. The shape is closed on purpose -- a page that needs a fifth region is
 * describing a different container, and one that could add a slot would let each
 * page re-invent the header and footer the surface exists to unify.
 *
 * The title row is optional because a host whose tab already names the page (a
 * dock tab, an editor tab) would otherwise show the same title twice. It is
 * omitted when the prop is absent rather than hidden with CSS, so an unnamed
 * page has no empty heading in the accessibility tree.
 *
 * The module knows nothing about a dock, a webview or a host: it renders a flex
 * column and chooses one of two scroll policies. That is what lets the same page
 * body run in both shells.
 *
 * No `tabIndex` is placed on the surface. It is a container, not an interactive
 * control; adding one would insert a tab stop with no action behind it and would
 * change the order in which the toolbar's own controls are reached.
 */

import type { ReactElement, ReactNode } from "react";

import { ensureSurfaceStyles } from "./surface-styles.js";

/** Props of {@link PageSurface}. */
export type PageSurfaceProps = {
  /** In-page title row. A host whose tab already shows the title passes nothing. */
  title?: string;
  /** A row under the title, always visible. */
  toolbar?: ReactNode;
  /** Pinned to the bottom: an input area, an approval strip, a compaction panel. */
  footer?: ReactNode;
  /**
   * Which layer owns the scroll.
   *
   * `surface` scrolls the body and leaves the toolbar and footer in place.
   * `page` gives the body a bounded height without making it scrollable, so the
   * page can anchor its own bottom row and scroll its own content.
   */
  scroll: "surface" | "page";
  /** The page body. */
  children: ReactNode;
};

/**
 * Render the page shell.
 *
 * @param props surface props
 * @returns the surface element
 */
export function PageSurface({
  title,
  toolbar,
  footer,
  scroll,
  children,
}: PageSurfaceProps): ReactElement {
  ensureSurfaceStyles();

  // The scroll class is a markup-level marker, not only a style hook: a test and
  // a host both need to tell the two policies apart without reading computed
  // styles, and the page mode must not carry it.
  const bodyClasses =
    scroll === "surface" ? "hz-surface__body hz-surface__body--scroll" : "hz-surface__body";

  return (
    // The mode is also a data attribute so the stylesheet has room to grow a
    // policy-specific rule without changing the class contract above.
    <div className="hz-surface" data-scroll={scroll}>
      {title === undefined ? null : <h1 className="hz-surface__title">{title}</h1>}
      {toolbar === undefined ? null : <div className="hz-surface__toolbar">{toolbar}</div>}
      <div className={bodyClasses}>{children}</div>
      {/* The footer is a normal flow item after the body, not an absolutely
          positioned strip: a position-only footer is painted over the body and
          read out of order by a screen reader. */}
      {footer === undefined ? null : <footer className="hz-surface__footer">{footer}</footer>}
    </div>
  );
}
