// @vitest-environment jsdom
/**
 * The dock registry the desktop frame resolves page ids against.
 *
 * The frame mounts whatever this registry resolves, so the set here is the set a
 * reader can open from the page picker. These cases pin four things a layout
 * document depends on: the pages this build registers are the ones the picker
 * lists, the domain pages arrive with the registry rather than behind a separate
 * list, every registered id is inside the frozen catalogue -- a page the renderer
 * can draw but the main process cannot validate would open once and disappear on
 * the next launch -- and an id this build no longer registers still degrades to
 * the frame's placeholder rather than throwing.
 *
 * The bridge is a fake, and only its boot facts are supplied: registering a page
 * reads no window at all, and this file is about the list rather than about a
 * mount. The last case mounts the page host because the placeholder is the one
 * rendering path the removal has to leave intact.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../boot.js", () => ({
  boot: {
    theme: { mode: "light", contrast: "normal" },
    fontScale: "md",
    locale: "en",
    panel: null,
    crash: null,
    bridge: { appVersion: "0.0.0", bridgeVersion: "1", frameProtocolVersion: 1 },
    identity: null,
  },
  shellBridge: { invoke: () => Promise.resolve(undefined), on: () => () => undefined },
}));

import {
  createBadgeStore,
  en,
  FrameHostProvider,
  LocaleProvider,
  PAGE_IDS,
  PageHost,
  unknownPageDefinitions,
  type FrameHost,
  type PagePanelParams,
} from "@haruyuki/ui";

import { frameRegistry } from "../frame-registry.js";

/** The domain pages this build places, in the order the registry lists them. */
const DOMAIN_IDS = ["search", "schedule", "memory", "topics", "dream"] as const;

/**
 * The dockview panel props `PageHost` reads, as a plain object.
 *
 * Named structurally rather than with dockview's own type: that package is the
 * frame's dependency, not this shell's, and importing it here would make the
 * desktop renderer depend on a library it never renders with.
 */
type PanelProps = Parameters<typeof PageHost>[0];

/** @param pageId the panel's page @param id the tab id @returns fake panel props */
function panelProps(pageId: string, id: string): PanelProps {
  return {
    api: {
      id,
      isVisible: true,
      isActive: true,
      setTitle: vi.fn(),
      close: vi.fn(),
      setActive: vi.fn(),
    },
    params: { pageId } satisfies PagePanelParams,
  } as unknown as PanelProps;
}

/** @returns the frame host the desktop builds, with the real registry behind it */
function hostOf(): FrameHost {
  return {
    registry: frameRegistry,
    badges: createBadgeStore(),
    openPage: vi.fn(() => "opened"),
    closeTab: vi.fn(),
    hideTab: vi.fn(),
  };
}

describe("the desktop frame registry", () => {
  it("registers the pages a reader can open, in reading order", () => {
    expect(frameRegistry.list().map((page) => page.id)).toEqual([
      "nav",
      "conversation",
      "patterns",
      "settings",
      "context",
      ...DOMAIN_IDS,
      // The workspace surfaces registered after the domain pages: the real
      // project tree (which took the removed sample's catalogue id), the file
      // viewer it opens, and the concurrent-work page.
      "tree",
      "viewer",
      "concurrency",
    ]);
  });

  it("keeps every page a saved layout may still name", () => {
    // A page that vanished here would be a saved tab that no longer draws. The
    // list is the reading order of the shell's own pages and the samples it still
    // places.
    for (const id of [
      "nav",
      "conversation",
      "patterns",
      "settings",
      "context",
      "tree",
      "viewer",
      "concurrency",
    ]) {
      expect(frameRegistry.has(id), id).toBe(true);
    }
  });

  it("places the workspace surfaces itself", () => {
    for (const id of ["tree", "viewer", "concurrency"]) {
      const page = frameRegistry.get(id);

      expect(page?.id, id).toBe(id);
      expect(page?.zone, id).toBe("main");
      expect(page?.minWidth, id).toBe(480);
    }

    // The tree and the concurrent-work page describe one window's project and
    // queue, so a second copy would be the same value twice; the viewer reads a
    // path per tab and therefore may open side by side.
    expect(frameRegistry.get("tree")?.allowMultiple).toBe(false);
    expect(frameRegistry.get("concurrency")?.allowMultiple).toBe(false);
    expect(frameRegistry.get("viewer")?.allowMultiple).toBe(true);
  });

  it("resolves every domain page the shared catalogue declares", () => {
    for (const id of DOMAIN_IDS) {
      const page = frameRegistry.get(id);

      expect(page?.id, id).toBe(id);
      // Placed by the desktop host, not by the page: the shared definition names
      // no container, and a page that named one could not run in the other shell.
      expect(page?.zone, id).toBe("main");
      expect(page?.minWidth, id).toBe(480);
      // A single instance while the page reads no params: two tabs could not
      // name two scopes yet.
      expect(page?.allowMultiple, id).toBe(false);
    }
  });

  it("stays inside the frozen page catalogue", () => {
    expect(unknownPageDefinitions(frameRegistry)).toEqual([]);

    for (const id of DOMAIN_IDS) {
      expect(PAGE_IDS, id).toContain(id);
    }
  });

  it("leaves an id no build defines unresolved", () => {
    // Adding pages must not turn the registry into one that answers for any id:
    // a layout tab from a newer build still has to fall into the unknown path.
    expect(frameRegistry.has("newer-page")).toBe(false);
    expect(frameRegistry.get("newer-page")).toBeUndefined();
  });

  it("opens the real project tree for a saved tree tab", () => {
    // The id once named a static sample, so a document written before the real
    // tree existed still names it. Registering the real page in that place is
    // what makes the saved tab draw files instead of the unknown-page
    // placeholder.
    const host = hostOf();

    render(
      <LocaleProvider locale="en">
        <FrameHostProvider value={host}>
          <PageHost {...panelProps("tree", "tree-1")} />
        </FrameHostProvider>
      </LocaleProvider>,
    );

    expect(PAGE_IDS).toContain("tree");
    expect(frameRegistry.get("tree")?.id).toBe("tree");
    const title = en["page.frame.unknown.title"].replace("{id}", "tree");
    expect(screen.queryByText(title)).toBeNull();
  });

  it("draws the placeholder for a page no build defines, and keeps the tab", () => {
    // A layout tab from a newer build still has to fall into the unknown path:
    // the registry must not become one that answers for any id. The placeholder's
    // only action hides the tab instead of closing it, so the layout keeps the tab
    // for a build that can fill it.
    const host = hostOf();

    render(
      <LocaleProvider locale="en">
        <FrameHostProvider value={host}>
          <PageHost {...panelProps("newer-page", "newer-1")} />
        </FrameHostProvider>
      </LocaleProvider>,
    );

    expect(frameRegistry.get("newer-page")).toBeUndefined();

    const title = en["page.frame.unknown.title"].replace("{id}", "newer-page");

    expect(screen.getByText(title)).toBeTruthy();

    screen.getByRole("button", { name: en["page.frame.unknown.hide"] }).click();

    expect(host.hideTab).toHaveBeenCalledWith("newer-1");
    expect(host.closeTab).not.toHaveBeenCalled();
  });
});
