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
 *
 * ## Why a route can be landed on
 *
 * A shell can open the page at one of its routes -- a configuration command that
 * already has a native settings home does -- by handing the layout a location
 * request. The layout applies one request as one event: it selects the route,
 * scrolls the page's single region to the top and puts the route heading in front
 * of the reader, so the entry reaches the section instead of only opening the
 * tab. A request that arrives while the page is off screen is not applied,
 * because moving a reader's focus into a hidden tab would put it somewhere they
 * cannot see; it is applied when the page is shown. The same request drawn again
 * is the same event and moves nobody, which is what lets a re-render, a tab
 * switch or a second render of the same params set be harmless. A manual route
 * choice then stays put until a different request arrives, and a request that
 * names no route -- "show me the settings page" -- counts as different: it
 * forgets the previous landing, so the next entry for that route moves the
 * reader again.
 *
 * A request for a route this host does not offer is recorded as satisfied and
 * changes nothing: an entry point that would do nothing is not an entry point,
 * and the reader is left on the route the page already draws.
 */

import { useEffect, useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import { focusSettingsField, type SettingsFieldAnchorName } from "./settings-field-anchor.js";

/** The routes one settings page can show, in navigation order. */
const GROUPS = [
  { id: "workspace", pages: ["providers", "engine", "agents", "display", "experiments", "hooks"] },
  {
    id: "agent",
    pages: ["recall", "embedding", "records", "secrets", "mcpServers", "compaction"],
  },
  { id: "conversation", pages: ["execution"] },
] as const;

/** One route the layout can draw. */
export type SettingsLayoutRoute = (typeof GROUPS)[number]["pages"][number];

/** The routes offered to this layout; an omitted key is a route the host lacks. */
export type SettingsLayoutPages = Readonly<Partial<Record<SettingsLayoutRoute, ReactNode | null>>>;

/**
 * One route a location request can name.
 *
 * The ids are the layout's own route ids and nothing else: the page can only
 * land where it draws something, and a name outside this set would be a request
 * it silently ignores. A shell's entry mapping is therefore checked by the
 * compiler, and a value that arrives from a persisted document is checked by
 * {@link isSettingsSectionId} before it is acted on.
 */
export type SettingsSectionId = SettingsLayoutRoute;

/** Every route id, in navigation order, derived from the groups so it cannot drift. */
export const SETTINGS_SECTION_IDS: readonly SettingsSectionId[] = GROUPS.flatMap(
  (group) => group.pages,
);

/**
 * Whether a value names a route this layout can draw.
 *
 * Needed because a page's params are persisted layout data: a document written
 * by an older or newer build may carry a name this build no longer draws, and
 * the page has to render anyway rather than throw.
 *
 * @param value the value to check
 * @returns whether it is one of {@link SETTINGS_SECTION_IDS}
 */
export function isSettingsSectionId(value: unknown): value is SettingsSectionId {
  return typeof value === "string" && (SETTINGS_SECTION_IDS as readonly string[]).includes(value);
}

/**
 * One request to open the page at a route.
 *
 * The identity of the request travels with it because the route alone cannot
 * answer "was this handed to me once or twice": the same route arrives after a
 * re-render, a tab switch and a second entry, and only the entry may move the
 * reader. `request` is the shell's token for that entry; it must differ for two
 * entries and stay the same while one entry is drawn again.
 */
export type SettingsLocation = {
  /** The route to select and put in front of the reader. */
  readonly section: SettingsSectionId;
  readonly field?: SettingsFieldAnchorName;
  /** The shell's token for the entry that asked; see the module note. */
  readonly request: string;
};

/**
 * One frame request, as the layout reads it.
 *
 * The identity travels beside the destination because a destination alone cannot
 * answer "was this drawn once or handed to me twice": the same route arrives
 * after a re-render, a tab switch and a second entry. `request` names the params
 * value the frame is currently holding, so a render of the same value is the same
 * event, and a plain "show me the page" request between two identical entries is
 * a different event that forgets the earlier landing.
 */
export type SettingsLanding = {
  /** The identity of the params value this render belongs to. */
  readonly request: string;
  /** The route the request names, or `null` for a request that names none. */
  readonly location: SettingsLocation | null;
};

/** Props of {@link SettingsLayout}. */
export interface SettingsLayoutProps {
  /** The content of each route this host offers. */
  readonly pages: SettingsLayoutPages;
  /** The bound agent's label, or `null` when no pair is bound. */
  readonly agent: string | null;
  /** The bound conversation's label, or `null` when no pair is bound. */
  readonly conversation: string | null;
  /**
   * The frame's current request, or `null`/absent when there is no frame.
   *
   * Read as one event per {@link SettingsLanding.request}, never as a mode: the
   * reader may navigate on their own after the landing, and the layout does not
   * pull them back.
   */
  readonly landing?: SettingsLanding | null;
  /**
   * Whether the layout is on screen.
   *
   * A landing moves focus, and focus in a hidden tab is focus the reader cannot
   * see. While this is false the request is remembered but not applied; showing
   * the layout applies the request that is still outstanding.
   */
  readonly visible?: boolean;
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
  landing = null,
  visible = true,
}: SettingsLayoutProps): ReactElement | null {
  const t = useT();
  const headingId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const first = firstOfferedRoute(pages);
  const [route, setRoute] = useState<SettingsLayoutRoute>(first ?? "providers");
  // A capability the host withdrew while this page was open leaves the selected
  // route pointing at a key that is no longer offered. Deriving the drawn route
  // from what is offered keeps the page showing something without an effect that
  // would render an empty selection first.
  const active = pages[route] === undefined ? first : route;
  // The identity of the request that already moved the reader. `null` means no
  // request has been applied yet. The guard is what makes a request an event
  // rather than a mode: a second render of the same request -- a tab shown
  // again, a params object rebuilt by the host -- must not take the reader's
  // place a second time.
  const landed = useRef<string | null>(null);

  useEffect(() => {
    if (active === null || active === route) return;

    setRoute(active);
  }, [active, route]);

  // No dependency list on purpose: whether a render carries a new request is
  // what the guard below answers, and `pages` is a fresh record on every render.
  // The effect also watches `active` so the focus runs on the render after the
  // route changed, when the requested route's heading exists.
  useEffect(() => {
    // No frame, no request: a page drawn on its own has nothing to answer.
    if (landing === null) return;

    // The same request drawn again was already honoured; moving the reader twice
    // for one request is the defect this guard exists to prevent. This runs
    // before the visibility check so hiding and showing a tab is not a request.
    if (landed.current === landing.request) return;

    const location = landing.location;

    // A different request that names no route -- "show me the settings page" --
    // is an entry the layout does not land on, and it forgets the earlier
    // landing: asking for that route again afterwards is a new event. The same
    // is true while the page is off screen; the request is remembered by not
    // being recorded and applied by the render that shows the layout.
    if (location === null || !visible) {
      landed.current = null;

      return;
    }

    if (pages[location.section] === undefined) {
      // A route this host does not offer cannot be landed on. It is recorded as
      // answered rather than retried, so a page whose routes load later does not
      // suddenly move the reader.
      landed.current = landing.request;

      return;
    }

    if (active !== location.section) {
      // Select first and let the next render put the heading in place; the
      // effect runs again then and takes the focus.
      setRoute(location.section);

      return;
    }

    const target = heading.current;

    if (target === null) return;

    landed.current = landing.request;
    if (
      location.field !== undefined &&
      scroll.current !== null &&
      focusSettingsField(location.field, scroll.current)
    )
      return;
    scroll.current?.scrollTo?.({ top: 0 });
    target.scrollIntoView?.({ block: "start" });
    // A script target, not a tab stop: the route heading takes focus once so
    // the reader's next Tab walks the route they asked for, and Tab order is
    // unchanged everywhere else.
    target.focus();
  });

  const field = landing?.location?.field;
  const fieldRequest = landing?.request;
  const fieldRoute = landing?.location?.section;
  useEffect(() => {
    const root = scroll.current;
    if (
      !visible ||
      field === undefined ||
      fieldRoute !== active ||
      fieldRequest === undefined ||
      root === null
    )
      return;
    if (root.ownerDocument.activeElement !== heading.current) return;
    if (focusSettingsField(field, root)) return;

    // The requested row may mount after the section reads from the engine.
    const observer = new MutationObserver(() => {
      if (root.ownerDocument.activeElement !== heading.current || focusSettingsField(field, root)) {
        observer.disconnect();
      }
    });
    observer.observe(root, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [active, field, fieldRequest, fieldRoute, visible]);

  if (active === null) return null;

  const labels: Record<SettingsLayoutRoute | (typeof GROUPS)[number]["id"], string> = {
    workspace: t("page.settings.desktop.workspace"),
    agent: t("page.settings.desktop.agent"),
    conversation: t("page.settings.desktop.conversation"),
    providers: t("page.settings.desktop.providers"),
    engine: t("page.settings.desktop.engine"),
    agents: t("page.settings.desktop.agents"),
    display: t("page.settings.desktop.display"),
    recall: t("page.settings.desktop.recall"),
    embedding: t("page.embedding.title"),
    records: t("page.settings.desktop.records"),
    execution: t("page.settings.desktop.execution"),
    secrets: t("page.secrets.title"),
    mcpServers: t("page.settings.mcp.title"),
    compaction: t("page.settings.compaction.title"),
    experiments: t("page.experiments.title"),
    hooks: t("page.settings.hooks.title"),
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
            {/* The route title is the landing target: focusable from script so a
                location request can put the reader here, skipped by Tab so the
                route adds no stop with no action behind it. */}
            <h1 id={headingId} ref={heading} tabIndex={-1}>
              {labels[active]}
            </h1>
            {subject === null ? null : <p className="hz-settings-layout__subject">{subject}</p>}
          </header>
          <div
            key={active}
            className="hz-settings-layout__route"
            data-testid={`settings-route-${active}`}
          >
            {pages[active] ?? (
              <p className="hz-settings-layout__empty">{t("page.settings.desktop.noScope")}</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
