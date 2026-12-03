/**
 * The grouped settings layout: a group navigation column and one route's body.
 *
 * ## Why the layout owns the scroll and the body does not
 *
 * A settings page is a reading of one subject at a time, not a long list of every
 * section a build happens to deliver. The layout therefore draws a navigation
 * column and exactly one route's content, and it owns the single scroll region
 * that content scrolls in. The delivered bodies switch off their own scrollers
 * inside this layout (see `styles.ts`), so a long provider form cannot trap the
 * routes below a second scrollbar.
 *
 * ## Why an absent route is not drawn
 *
 * A host that cannot reach a capability omits the route by omitting its key from
 * `pages`, rather than passing a disabled placeholder. That is the product's
 * rule: an entry point that would do nothing does not appear. A key present with
 * a `null` value is a different statement -- the route exists but has nothing to
 * show yet -- and the layout draws the page's sentence for that state.
 *
 * ## Why the narrow arrangement is a container query
 *
 * A settings page is drawn in a dock panel, a workbench tab and an editor panel,
 * so the window width says nothing about the space this layout has. The page
 * wraps the layout in a container element and the stylesheet switches the
 * two-column arrangement to a top strip below a width the navigation column
 * cannot stay usable at. In that arrangement the navigation is a wrapping row
 * with no scroller of its own, so the content remains the only scroll region.
 *
 * ## Why the subject line is per group, not per route
 *
 * The agent and the conversation name what the routes under them are about; the
 * workspace routes are about the engine and its stored configuration and have no
 * subject. Showing an agent name above the provider list would suggest the list
 * belongs to that agent, which it does not.
 */

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";

/** The routes one settings page can show, in navigation order. */
const GROUPS = [
  { id: "workspace", pages: ["providers", "engine", "agents"] },
  { id: "agent", pages: ["recall", "records"] },
  { id: "conversation", pages: ["execution"] },
] as const;

/** One route the layout can draw. */
export type SettingsLayoutRoute = (typeof GROUPS)[number]["pages"][number];

/** The routes offered to this layout; an omitted key is a route the host lacks. */
export type SettingsLayoutPages = Readonly<Partial<Record<SettingsLayoutRoute, ReactNode | null>>>;

/** Props of {@link SettingsLayout}. */
export interface SettingsLayoutProps {
  /** The content of each route this host offers. */
  readonly pages: SettingsLayoutPages;
  /** The bound agent's label, or `null` when no pair is bound. */
  readonly agent: string | null;
  /** The bound conversation's label, or `null` when no pair is bound. */
  readonly conversation: string | null;
}

/** The first route this layout offers, in navigation order. */
function firstOfferedRoute(pages: SettingsLayoutPages): SettingsLayoutRoute | null {
  for (const group of GROUPS) {
    for (const page of group.pages) {
      if (pages[page] !== undefined) return page;
    }
  }

  return null;
}

/**
 * Render the grouped settings layout.
 *
 * @param props the offered routes and the labels of the bound pair
 * @returns the navigation column and the selected route
 */
export function SettingsLayout({
  pages,
  agent,
  conversation,
}: SettingsLayoutProps): ReactElement | null {
  const t = useT();
  const headingId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const first = firstOfferedRoute(pages);
  const [route, setRoute] = useState<SettingsLayoutRoute>(first ?? "providers");
  // A capability the host withdrew while this page was open leaves the selected
  // route pointing at a key that is no longer offered. Deriving the drawn route
  // from what is offered keeps the page showing something without an effect that
  // would render an empty selection first.
  const active = pages[route] === undefined ? first : route;

  useEffect(() => {
    if (active === null || active === route) return;

    setRoute(active);
  }, [active, route]);

  if (active === null) return null;

  const labels: Record<SettingsLayoutRoute | (typeof GROUPS)[number]["id"], string> = {
    workspace: t("page.settings.desktop.workspace"),
    agent: t("page.settings.desktop.agent"),
    conversation: t("page.settings.desktop.conversation"),
    providers: t("page.settings.desktop.providers"),
    engine: t("page.settings.desktop.engine"),
    agents: t("page.settings.desktop.agents"),
    recall: t("page.settings.desktop.recall"),
    records: t("page.settings.desktop.records"),
    execution: t("page.settings.desktop.execution"),
  };
  const group = GROUPS.find(({ pages: routes }) => routes.some((page) => page === active))!.id;
  const subject = group === "agent" ? agent : group === "conversation" ? conversation : null;

  return (
    <div className="hz-settings-layout" data-testid="settings-page">
      <nav className="hz-settings-layout__nav" aria-label={t("page.settings.title")}>
        <strong className="hz-settings-layout__nav-title">{t("page.settings.title")}</strong>
        {GROUPS.map(({ id, pages: routes }) => {
          const offered = routes.filter((page) => pages[page] !== undefined);

          if (offered.length === 0) return null;

          return (
            <section key={id} aria-label={labels[id]}>
              <h2>{labels[id]}</h2>
              {offered.map((page) => (
                <button
                  key={page}
                  type="button"
                  aria-current={active === page ? "page" : undefined}
                  onClick={() => {
                    setRoute(page);
                    scroll.current?.scrollTo?.({ top: 0 });
                  }}
                >
                  {labels[page]}
                </button>
              ))}
            </section>
          );
        })}
      </nav>
      <div
        className="hz-settings-layout__scroll"
        ref={scroll}
        tabIndex={0}
        role="region"
        aria-labelledby={headingId}
        data-testid="settings-scroll"
      >
        <div className="hz-settings-layout__content">
          <header>
            <div className="hz-settings-layout__path">
              {t("page.settings.title")}
              <span aria-hidden="true">/</span>
              {labels[group]}
            </div>
            <h1 id={headingId}>{labels[active]}</h1>
            {subject === null ? null : <p className="hz-settings-layout__subject">{subject}</p>}
          </header>
          <div data-testid={`settings-route-${active}`}>
            {pages[active] ?? (
              <p className="hz-settings-layout__empty">{t("page.settings.desktop.noScope")}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
