import { useId, useRef, useState, type ReactElement, type ReactNode } from "react";

import { useT } from "../../i18n/index.js";
import "./desktop-settings.css";

const GROUPS = [
  { id: "workspace", pages: ["providers", "engine", "agents"] },
  { id: "agent", pages: ["recall", "records"] },
  { id: "conversation", pages: ["execution"] },
] as const;

export type DesktopSettingsRoute = (typeof GROUPS)[number]["pages"][number];

interface Props {
  readonly pages: Readonly<Record<DesktopSettingsRoute, ReactNode>>;
  readonly agent: string | null;
  readonly conversation: string | null;
}

export function DesktopSettings({ pages, agent, conversation }: Props): ReactElement {
  const t = useT();
  const headingId = useId();
  const [route, setRoute] = useState<DesktopSettingsRoute>("providers");
  const scroll = useRef<HTMLDivElement>(null);
  const labels = {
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
  const group = GROUPS.find(({ pages }) => pages.some((page) => page === route))!.id;
  const subject = group === "agent" ? agent : group === "conversation" ? conversation : null;

  return (
    <div className="hz-desktop-settings" data-testid="desktop-settings">
      <nav className="hz-desktop-settings__nav" aria-label={t("page.settings.title")}>
        <strong className="hz-desktop-settings__nav-title">{t("page.settings.title")}</strong>
        {GROUPS.map(({ id, pages: routes }) => (
          <section key={id} aria-label={labels[id]}>
            <h2>{labels[id]}</h2>
            {routes.map((page) => (
              <button
                key={page}
                type="button"
                aria-current={route === page ? "page" : undefined}
                onClick={() => {
                  setRoute(page);
                  scroll.current?.scrollTo?.({ top: 0 });
                }}
              >
                {labels[page]}
              </button>
            ))}
          </section>
        ))}
      </nav>
      <div
        className="hz-desktop-settings__scroll"
        ref={scroll}
        tabIndex={0}
        role="region"
        aria-labelledby={headingId}
      >
        <div className="hz-desktop-settings__content">
          <header>
            <div className="hz-desktop-settings__path">
              {t("page.settings.title")}
              <span aria-hidden="true">/</span>
              {labels[group]}
            </div>
            <h1 id={headingId}>{labels[route]}</h1>
            {subject === null ? null : <p className="hz-desktop-settings__subject">{subject}</p>}
          </header>
          {pages[route] ?? <p>{t("page.settings.desktop.noScope")}</p>}
        </div>
      </div>
    </div>
  );
}
