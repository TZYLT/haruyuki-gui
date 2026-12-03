// @vitest-environment jsdom
/**
 * The tray as the frame mounts it.
 *
 * The strip itself is covered by the component test. What is left is the seam,
 * and it has exactly three cases worth separating: a page that is not open, a
 * page that is open, and a page no shell registers yet. The middle one also
 * carries the multi-instance rule -- the terminal may be open several times, so
 * clicking its entry focuses one tab and must not create a fourth.
 *
 * Dockview is mocked, like the frame's own tests: these are assertions about the
 * call the frame makes, not about the grid drawing it. What "opens in the main
 * area" means at this seam is that the frame appends a group to the dock instead
 * of placing the panel into a rail's group, which a rail click would do.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutDoc } from "@haruyuki/protocol";

import { createTranslator, LocaleProvider } from "../i18n/index.js";

import { AppFrame } from "./AppFrame.js";
import { PageTray } from "./PageTray.js";
import { createDockPageRegistry } from "./registry.js";
import type { DockPageDefinition } from "./types.js";
import type { WorkspaceSlots } from "./workspace-slots.js";

/** One fake dock panel, shaped like the part of the panel the frame reads. */
interface FakePanel {
  readonly id: string;
  readonly params: { readonly pageId: string; readonly [key: string]: unknown };
  readonly api: { setActive: () => void; setTitle: (title: string) => void };
}

/** What the mocked dock reports back to the frame. */
const state = vi.hoisted(() => ({
  panels: [] as FakePanel[],
  /** Every `addPanel` call, in order. */
  added: [] as Record<string, unknown>[],
  /** Ids of the panels the frame asked to focus, in order. */
  activated: [] as string[],
  /** The frame's listener for the dock's active-panel change, once registered. */
  activeListener: null as null | ((change: { panel?: FakePanel }) => void),
}));

vi.mock("dockview-react", () => ({
  DockviewReact: (props: Record<string, unknown>) => {
    const started = useRef(false);

    useEffect(() => {
      if (started.current) return;

      started.current = true;
      const onReady = props["onReady"] as (event: unknown) => void;

      onReady({
        api: {
          fromJSON: () => undefined,
          toJSON: () => ({ grid: {}, panels: {} }),
          onDidLayoutChange: () => undefined,
          onDidActivePanelChange: (listener: (change: { panel?: FakePanel }) => void) => {
            state.activeListener = listener;
          },
          get panels() {
            return state.panels;
          },
          get groups() {
            return [];
          },
          get activePanel() {
            return state.panels[0];
          },
          getGroup: () => undefined,
          getPanel: (id: string) => state.panels.find((entry) => entry.id === id),
          addPanel: (options: Record<string, unknown>) => {
            state.added.push(options);
          },
          updateOptions: () => undefined,
        },
      });
    }, [props]);

    return <div data-testid="dock" />;
  },
}));

/** @param id the tab id @param pageId the page the tab shows @returns a fake panel */
function panel(id: string, pageId: string): FakePanel {
  return {
    id,
    params: { pageId },
    api: {
      setActive: () => {
        state.activated.push(id);
      },
      setTitle: () => undefined,
    },
  };
}

/** @param id a page id @returns a main-zone definition the frame can list */
function definition(id: string): DockPageDefinition {
  return {
    id,
    titleKey: "page.frame.picker.main",
    icon: "file",
    zone: "main",
    minWidth: 480,
    component: () => null,
  };
}

/** @returns a registry holding the two pages the shell ships today */
function registry(): ReturnType<typeof createDockPageRegistry> {
  const created = createDockPageRegistry();

  created.register(definition("terminal"));
  created.register(definition("settings"));

  return created;
}

/** The catalogue the assertions read, in the locale the tests render. */
const t = createTranslator("en");

/** The document the frame starts from: one main panel. */
const doc: LayoutDoc = {
  version: 1,
  root: {
    type: "panel",
    id: "main-panel",
    tabs: [{ tabId: "conversation", pageId: "conversation" }],
  },
  activePanelId: "main-panel",
};

/** @param pageId the page an entry names @returns the entry's button */
function trayEntry(pageId: string): HTMLElement {
  const tray = screen.getByRole("navigation", { name: t("page.frame.tray.label") });
  const found = within(tray)
    .getAllByRole("button")
    .find((entry) => entry.getAttribute("data-page-id") === pageId);

  if (found === undefined) throw new Error(`no tray entry for ${pageId}`);

  return found;
}

/** @returns the slots a workspace host provides, with a tray that names pages */
function workspace(): WorkspaceSlots {
  return {
    renderTray: (openPage) => <PageTray onOpen={openPage} />,
    renderRail: () => null,
    renderEmpty: () => null,
  };
}

/** @returns the frame, mounted on the current fake dock state */
function mountFrame(slots?: WorkspaceSlots): void {
  render(
    <LocaleProvider locale="en">
      <AppFrame
        registry={registry()}
        doc={doc}
        revision={1}
        onLayoutChange={vi.fn()}
        {...(slots === undefined ? {} : { workspace: slots })}
      />
    </LocaleProvider>,
  );
}

describe("the tray inside the frame", () => {
  beforeEach(() => {
    state.panels = [];
    state.added = [];
    state.activated = [];
    state.activeListener = null;
  });

  it("opens a page that is not open, in the main area", async () => {
    const user = userEvent.setup();

    mountFrame();
    await user.click(trayEntry("terminal"));

    expect(state.added).toHaveLength(1);
    expect(state.added[0]?.["params"]).toMatchObject({ pageId: "terminal" });
    // A rail click places the panel into the rail's group; the tray appends a
    // group to the dock, which is how a page reaches the main area.
    expect(state.added[0]?.["position"]).toEqual({ direction: "right" });
  });

  it("focuses the open tab instead of opening a second copy", async () => {
    const user = userEvent.setup();

    state.panels = [panel("settings-1", "settings")];

    mountFrame();
    await user.click(trayEntry("settings"));

    expect(state.activated).toEqual(["settings-1"]);
    expect(state.added).toEqual([]);
  });

  it("focuses the first terminal in dock order when several are open, and opens none", async () => {
    const user = userEvent.setup();

    state.panels = [panel("terminal-1", "terminal"), panel("terminal-2", "terminal")];

    mountFrame();
    await user.click(trayEntry("terminal"));

    // The default frame keeps no memory of which terminal the reader visited:
    // a tray entry names a page, and the page is its first instance in dock
    // order.
    expect(state.activated).toEqual(["terminal-1"]);
    expect(state.added).toEqual([]);
  });

  it("keeps dock order when the terminal visited last is not the first", async () => {
    const user = userEvent.setup();

    state.panels = [panel("terminal-1", "terminal"), panel("terminal-2", "terminal")];

    mountFrame();
    // The reader switches to the second terminal before clicking the tray.
    state.activeListener?.({ panel: state.panels[1] });

    await user.click(trayEntry("terminal"));

    expect(state.activated).toEqual(["terminal-1"]);
    expect(state.added).toEqual([]);
  });

  it("follows the terminal visited last when the host provides a workspace", async () => {
    const user = userEvent.setup();

    state.panels = [panel("terminal-1", "terminal"), panel("terminal-2", "terminal")];

    mountFrame(workspace());
    state.activeListener?.({ panel: state.panels[1] });

    await user.click(trayEntry("terminal"));

    expect(state.activated).toEqual(["terminal-2"]);
    expect(state.added).toEqual([]);
  });

  it("hands a page no shell registers to the dock as it is", async () => {
    const user = userEvent.setup();

    mountFrame();

    // "context" has no definition in this registry yet. The click must neither
    // throw nor be dropped: the dock gets the page id, and the existing
    // unknown-page handling answers for it.
    await user.click(trayEntry("context"));

    expect(state.added).toHaveLength(1);
    expect(state.added[0]?.["params"]).toMatchObject({ pageId: "context" });
    expect(state.added[0]?.["title"]).toBe("context");
  });
});
