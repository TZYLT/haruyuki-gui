/**
 * The tab header.
 *
 * A custom header rather than dockview's default because pinned tabs have no
 * close affordance and the badge is driven by the external badge store. The tab
 * subscribes to one id, so a streaming page does not re-render its neighbours.
 *
 * The badge is one indicator because the page publishes one number; the tab does
 * not decide which concern wins.
 */

import { useSyncExternalStore, type KeyboardEvent, type ReactElement } from "react";
import type { IDockviewPanelHeaderProps } from "dockview-react";

import { useT } from "../i18n/index.js";

import { badgeText } from "./badge.js";
import { useFrameHost } from "./host-context.js";
import { pageIdOfPanel, type PagePanelParams } from "./instance.js";

/** Render one tab: icon, title, badge, optional close. */
export function PageTab(props: IDockviewPanelHeaderProps<PagePanelParams>): ReactElement {
  const host = useFrameHost();
  const t = useT();
  const tabId = props.api.id;
  const pageId = pageIdOfPanel(props);
  const definition = host.registry.get(pageId);
  const count = useSyncExternalStore(
    (listener) => host.badges.subscribe(tabId, listener),
    () => host.badges.get(tabId),
  );
  // No clear-on-activation here: the host cannot know what the one number means,
  // so the page decides when its own count is stale and publishes null.
  const text = badgeText(count);
  // One generic label: the host only knows "this many things want attention",
  // and the page has already folded its own concerns into that number.
  const badgeLabel = count === null ? null : t("page.frame.badge.count", { count: String(count) });
  const pinned = definition?.pinned === true;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const panels = props.api.group?.panels ?? [];
    const index = panels.findIndex((panel) => panel.id === tabId);

    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      if (panels.length < 2) return;

      event.preventDefault();
      event.stopPropagation();
      const step = event.key === "ArrowRight" ? 1 : -1;
      panels[(index + step + panels.length) % panels.length]?.api.setActive();
      return;
    }

    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      props.api.setActive();
      return;
    }

    if (event.key === "Delete" && !pinned) {
      event.preventDefault();
      event.stopPropagation();

      if (definition === undefined) host.hideTab(tabId);
      else props.api.close();
    }
  };

  return (
    <div
      className="hz-tab"
      data-active={props.api.isActive ? "true" : "false"}
      role="tab"
      tabIndex={0}
      aria-selected={props.api.isActive}
      onKeyDown={onKeyDown}
    >
      {definition !== undefined && <span className="hz-tab__icon" aria-hidden="true" />}
      <span className="hz-tab__title">{props.api.title ?? pageId}</span>
      {text !== null && badgeLabel !== null && (
        <span className="hz-tab__badge" aria-label={badgeLabel}>
          {text}
        </span>
      )}
      {!pinned && (
        <button
          type="button"
          className="hz-tab__close"
          aria-label={t("page.frame.tab.close")}
          onClick={(event) => {
            event.stopPropagation();
            // A page this build does not know is hidden rather than dropped:
            // the document keeps the tab so a later build can show it.
            if (definition === undefined) host.hideTab(tabId);
            else props.api.close();
          }}
        >
          ×
        </button>
      )}
    </div>
  );
}
