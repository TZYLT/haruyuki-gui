// @vitest-environment jsdom
/**
 * The page host seam.
 *
 * Three behaviours belong to this file rather than to the dock: an unregistered
 * page hides instead of closing (the document has to keep it), a page that
 * throws is retried by remounting it with the same props, and the page's four
 * host verbs are wired to the frame's stores rather than to the dock's state.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, type ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IDockviewPanelProps } from "dockview-react";

import { LocaleProvider } from "../i18n/index.js";
import type { PageProps, PageRegistry } from "../page/index.js";

import { createBadgeStore } from "./badge.js";
import { FrameHostProvider, type FrameHost } from "./host-context.js";
import type { PagePanelParams } from "./instance.js";
import { PageHost } from "./PageHost.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPlacement } from "./types.js";

/** @param registry the pages to serve @returns a host whose verbs are spies */
function hostOf(registry: PageRegistry<DockPlacement>): FrameHost {
  return {
    registry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

/** @param pageId the panel's page @param id the tab id @returns fake panel props */
function panelProps(
  pageId: string,
  id: string,
): { props: IDockviewPanelProps<PagePanelParams>; close: ReturnType<typeof vi.fn> } {
  const close = vi.fn();

  return {
    close,
    props: {
      api: {
        id,
        isVisible: true,
        isActive: true,
        setTitle: vi.fn(),
        close,
        setActive: vi.fn(),
      },
      params: { pageId },
    } as unknown as IDockviewPanelProps<PagePanelParams>,
  };
}

/** @param ui the host tree @param host the frame host to provide */
function mount(ui: ReactElement, host: FrameHost): void {
  render(
    <LocaleProvider locale="en">
      <FrameHostProvider value={host}>{ui}</FrameHostProvider>
    </LocaleProvider>,
  );
}

/** @param component the page to register @returns a registry that places it */
function registryWith(component: PageDefinitionComponent): PageRegistry<DockPlacement> {
  const registry = createDockPageRegistry({
    placements: new Map([["demo", { zone: "main", minWidth: 480 }]]),
  });

  registry.register({
    id: "demo",
    titleKey: "page.frame.picker.main",
    icon: "warning",
    component,
  });

  return registry;
}

/** The component shape a definition accepts, named so the fixture stays readable. */
type PageDefinitionComponent = (props: PageProps) => ReactElement;

describe("PageHost", () => {
  let consoleError: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    // React reports a caught render error to the window as a recoverable one;
    // swallowing it keeps the test run clean without hiding the catch itself.
    vi.spyOn(window, "reportError").mockImplementation(() => undefined);
  });

  afterEach(() => {
    consoleError.mockRestore();
    vi.restoreAllMocks();
  });

  it("hides an unknown page instead of closing it", () => {
    const registry = createDockPageRegistry();
    const host = hostOf(registry);
    const { props, close } = panelProps("mystery", "mystery-1");

    mount(<PageHost {...props} />, host);

    screen.getByRole("button", { name: "Close (hide only)" }).click();

    expect(host.hideTab).toHaveBeenCalledWith("mystery-1");
    expect(close).not.toHaveBeenCalled();
  });

  it("retries a crashed page by remounting it with the same props", async () => {
    const seen: PageProps[] = [];
    let broken = true;

    const Boom = (props: PageProps): ReactElement => {
      seen.push(props);

      if (broken) throw new Error("boom");

      return <p data-testid="recovered">recovered</p>;
    };

    const host = hostOf(registryWith(Boom));
    const { props } = panelProps("demo", "demo-1");

    mount(<PageHost {...props} />, host);
    expect(screen.getByRole("alert").textContent).toContain("This page stopped working");

    broken = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(screen.getByTestId("recovered")).toBeTruthy());

    const last = seen.at(-1);

    expect(last?.instanceId).toBe("demo-1");
    expect(last?.params).toEqual(seen[0]?.params);
  });

  it("routes a page's badge to the tab's store", async () => {
    const Report = (props: PageProps): ReactElement => {
      const { setBadge } = props;

      useEffect(() => {
        setBadge(7);
      }, [setBadge]);

      return <p>reporting</p>;
    };

    const host = hostOf(registryWith(Report));
    const { props } = panelProps("demo", "demo-1");

    mount(<PageHost {...props} />, host);

    await waitFor(() => expect(host.badges.get("demo-1")).toBe(7));
  });

  it("asks the frame to open another page without naming a placement", async () => {
    const Open = (props: PageProps): ReactElement => (
      <button type="button" onClick={() => props.openPage("conversation", { topic: "a" })}>
        Open conversation
      </button>
    );

    const host = hostOf(registryWith(Open));
    const { props } = panelProps("demo", "demo-1");

    mount(<PageHost {...props} />, host);
    fireEvent.click(screen.getByRole("button", { name: "Open conversation" }));

    expect(host.openPage).toHaveBeenCalledWith("conversation", { topic: "a" });
  });
});
