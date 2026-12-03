// @vitest-environment jsdom
/**
 * Frame host tests.
 *
 * Dockview itself is mocked: these tests are about the contract at the seam --
 * which components the frame registers, when it applies a document, when it
 * refuses to, how a compact width changes only the view, and how a page this
 * build does not know is hidden rather than dropped. The real mount is covered
 * by the Electron probe and by hand.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import { LocaleProvider } from "../i18n/index.js";

/** One fake dock panel, shaped like the part of `IDockviewPanel` the frame uses. */
interface FakePanel {
  readonly id: string;
  /** The routing key plus whatever the page persisted for this instance. */
  readonly params: { readonly pageId: string; readonly [key: string]: unknown };
  readonly api: {
    close: () => void;
    setActive: () => void;
    updateParameters: (params: Record<string, unknown>) => void;
    isVisible: boolean;
  };
  group?: FakeGroup;
}

/** One fake dock group. */
interface FakeGroup {
  readonly id: string;
  readonly panels: FakePanel[];
  readonly api: {
    maximize: () => void;
    exitMaximized: () => void;
    isMaximized: () => boolean;
  };
}

const state = vi.hoisted(() => ({
  props: null as null | Record<string, unknown>,
  fromJSON: vi.fn(),
  toJSON: vi.fn(),
  layoutListener: null as null | (() => void),
  activeListener: null as null | (() => void),
  maximize: vi.fn(),
  exitMaximized: vi.fn(),
  maximized: false,
  addPanel: vi.fn(),
  getGroup: vi.fn(),
  getPanel: vi.fn(),
  groups: [] as unknown[],
  panels: [] as unknown[],
  updatedThemes: [] as unknown[],
}));

vi.mock("dockview-react", () => ({
  DockviewReact: (props: Record<string, unknown>) => {
    const started = useRef(false);

    state.props = props;

    useEffect(() => {
      if (started.current) return;

      started.current = true;
      const onReady = props["onReady"] as (event: unknown) => void;

      onReady({
        api: {
          fromJSON: state.fromJSON,
          toJSON: state.toJSON,
          onDidLayoutChange: (listener: () => void) => {
            state.layoutListener = listener;
          },
          onDidActivePanelChange: (listener: () => void) => {
            state.activeListener = listener;
          },
          get panels() {
            return state.panels;
          },
          get groups() {
            return state.groups;
          },
          get activePanel() {
            return state.panels[1];
          },
          getGroup: state.getGroup,
          getPanel: state.getPanel,
          addPanel: state.addPanel,
          updateOptions: (options: { theme?: unknown }) => {
            state.updatedThemes.push(options.theme);
          },
        },
      });
    }, [props]);

    return <div data-testid="dock" />;
  },
}));

import { conversationPage, registerSamplePages } from "../page/index.js";

import { AppFrame } from "./AppFrame.js";
import { createDockPageRegistry } from "./registry.js";
import type { WorkspaceSlots } from "./workspace-slots.js";

/** The document the frame starts from: one panel per zone. */
const doc: LayoutDoc = {
  version: 1,
  root: {
    type: "split",
    orientation: "horizontal",
    children: [
      { type: "panel", id: "nav-panel", tabs: [{ tabId: "nav", pageId: "nav" }] },
      {
        type: "panel",
        id: "main-panel",
        tabs: [{ tabId: "conversation", pageId: "conversation" }],
        activeTabId: "conversation",
      },
      { type: "panel", id: "tree-panel", tabs: [{ tabId: "tree", pageId: "tree" }] },
    ],
  },
  activePanelId: "main-panel",
};

/** @param tabs tabs of the main panel @returns the document with those tabs */
function docWithMainTabs(tabs: LayoutTab[]): LayoutDoc {
  const split = doc.root as Extract<LayoutNode, { type: "split" }>;
  const left = split.children[0] as LayoutNode;
  const right = split.children[2] as LayoutNode;

  return {
    ...doc,
    root: {
      ...split,
      children: [left, { type: "panel", id: "main-panel", tabs }, right],
    },
  };
}

/** @param pageId the page @returns a fake panel bound to a group added later */
function makePanel(pageId: string, id = pageId): FakePanel {
  return {
    id,
    params: { pageId },
    api: {
      close: vi.fn<() => void>(),
      setActive: vi.fn<() => void>(),
      updateParameters: vi.fn<(params: Record<string, unknown>) => void>(),
      isVisible: true,
    },
  };
}

/** @param id the group id @param panels its panels @returns a fake group */
function makeGroup(id: string, panels: FakePanel[]): FakeGroup {
  return {
    id,
    panels,
    api: {
      maximize: () => {
        state.maximize();
        state.maximized = true;
      },
      exitMaximized: () => {
        state.exitMaximized();
        state.maximized = false;
      },
      isMaximized: () => state.maximized,
    },
  };
}

/**
 * Build the frame's tab menu for one panel, the way dockview asks for it.
 *
 * @param panel the tab to build the menu for
 * @param group its group, which a split names as the placement reference
 * @returns the items the frame would show
 */
function tabMenu(
  panel: FakePanel,
  group: FakeGroup = makeGroup("main-panel", [panel]),
): Array<{ label: string; action: () => void }> {
  const build = state.props?.["getTabContextMenuItems"] as (
    params: unknown,
  ) => Array<{ label: string; action: () => void }>;

  return build({ panel, group, api: { panels: state.panels }, event: {} });
}

/** @returns the three panels of the default layout, wired into three groups */
function defaultDock(): { panels: FakePanel[]; groups: FakeGroup[] } {
  const nav = makePanel("nav");
  const conversation = makePanel("conversation");
  const tree = makePanel("tree");
  const panels = [nav, conversation, tree];
  const groups = [
    makeGroup("nav-panel", [nav]),
    makeGroup("main-panel", [conversation]),
    makeGroup("tree-panel", [tree]),
  ];

  for (const group of groups) {
    for (const panel of group.panels) panel.group = group;
  }

  state.panels = panels;
  state.groups = groups;
  state.getGroup.mockImplementation((id: string) => groups.find((group) => group.id === id));
  state.getPanel.mockImplementation((id: string) => panels.find((panel) => panel.id === id));

  return { panels, groups };
}

/** ResizeObserver stand-in: jsdom has none, and compact mode is width-driven. */
class ResizeObserverStub {
  static instances: ResizeObserverStub[] = [];

  private readonly callback: ResizeObserverCallback;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    ResizeObserverStub.instances.push(this);
  }

  observe(): void {
    // The frame measures once itself; the tests drive the threshold by hand.
  }

  unobserve(): void {
    // Nothing is observed.
  }

  disconnect(): void {
    ResizeObserverStub.instances = ResizeObserverStub.instances.filter((entry) => entry !== this);
  }

  emit(width: number): void {
    this.callback(
      [{ contentRect: { width } } as ResizeObserverEntry],
      this as unknown as ResizeObserver,
    );
  }
}

/** @param width push a content width through every live observer */
function resize(width: number): void {
  for (const instance of [...ResizeObserverStub.instances]) instance.emit(width);
}

/** @returns a dock registry with the three sample pages placed */
function registry() {
  const result = createDockPageRegistry();

  registerSamplePages(result);

  return result;
}

/** @param children the frame's children @returns one serialized leaf node */
function leaf(id: string, views: string[]): Record<string, unknown> {
  return { type: "leaf", data: { id, views, activeView: views[0] }, size: 333 };
}

/** @returns a dockview-shaped serialization of {@link doc} */
function serialized(): Record<string, unknown> {
  return {
    grid: {
      root: {
        type: "branch",
        data: [
          leaf("nav-panel", ["nav"]),
          leaf("main-panel", ["conversation"]),
          leaf("tree-panel", ["tree"]),
        ],
      },
      width: 1200,
      height: 800,
      orientation: "HORIZONTAL",
    },
    panels: {
      nav: { id: "nav", contentComponent: "__page__", params: { pageId: "nav" } },
      conversation: {
        id: "conversation",
        contentComponent: "__page__",
        params: { pageId: "conversation" },
      },
      tree: { id: "tree", contentComponent: "__page__", params: { pageId: "tree" } },
    },
    activeGroup: "main-panel",
  };
}

/** @returns the slots a workspace host provides, drawing nothing itself */
function workspace(): WorkspaceSlots {
  return {
    renderTray: () => null,
    renderRail: () => null,
    renderEmpty: () => null,
  };
}

describe("AppFrame", () => {
  beforeEach(() => {
    state.fromJSON.mockClear();
    state.maximize.mockClear();
    state.exitMaximized.mockClear();
    state.maximized = false;
    state.addPanel.mockClear();
    state.toJSON.mockReturnValue(serialized());
    defaultDock();
    ResizeObserverStub.instances = [];
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("registers the page host and the custom tab", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(state.props).not.toBeNull();
    expect(state.props?.["components"]).toHaveProperty("__page__");
    expect(state.props?.["tabComponents"]).toHaveProperty("__tab__");
    expect(state.props?.["theme"]).toMatchObject({ className: "dockview-theme-light" });
    expect(state.fromJSON).toHaveBeenCalledTimes(1);
  });

  it("restores no tab header of its own for the default host", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    const restored = state.fromJSON.mock.calls[0]?.[0] as {
      panels: Record<string, { tabComponent?: string }>;
    };

    // Dockview draws its own tab header: the frame registers `__tab__` for the
    // panels it opens, but a restored panel is not one of them unless a host
    // provides a workspace.
    expect(restored.panels["nav"]?.tabComponent).toBeUndefined();
  });

  it("restores the custom tab header when the host provides a workspace", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={doc}
          revision={1}
          onLayoutChange={vi.fn()}
          workspace={workspace()}
        />
      </LocaleProvider>,
    );

    const restored = state.fromJSON.mock.calls[0]?.[0] as {
      panels: Record<string, { tabComponent?: string }>;
    };

    expect(restored.panels["nav"]?.tabComponent).toBe("__tab__");
  });

  it("uses the dark dock theme when the shell is dark", () => {
    document.documentElement.setAttribute("data-theme", "dark");

    try {
      render(
        <LocaleProvider locale="en">
          <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
        </LocaleProvider>,
      );

      expect(state.props?.["theme"]).toMatchObject({ className: "dockview-theme-dark" });
    } finally {
      document.documentElement.removeAttribute("data-theme");
    }
  });

  it("follows a mode change made while the window is open", async () => {
    // A page can offer a theme control, so the grid has to react to the document
    // attribute rather than to the value it saw at mount.
    document.documentElement.setAttribute("data-theme", "light");

    try {
      render(
        <LocaleProvider locale="en">
          <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
        </LocaleProvider>,
      );

      expect(state.props?.["theme"]).toMatchObject({ className: "dockview-theme-light" });

      state.updatedThemes.length = 0;
      document.documentElement.setAttribute("data-theme", "dark");

      await waitFor(() =>
        expect(state.props?.["theme"]).toMatchObject({ className: "dockview-theme-dark" }),
      );
      // The theme prop is read when the dock is created, so a change has to be
      // pushed through the api as well; asserting only the prop would pass while
      // the tab strip and rails kept the mode the dock was born with.
      expect(state.updatedThemes.at(-1)).toMatchObject({ className: "dockview-theme-dark" });
    } finally {
      document.documentElement.removeAttribute("data-theme");
    }
  });

  it("does not re-apply an identical document on a later render", async () => {
    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    rerender(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    await waitFor(() => expect(state.fromJSON).toHaveBeenCalledTimes(1));
  });

  it("shows both rails and their registered side pages", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(screen.getByRole("navigation", { name: "Left rail" })).toBeTruthy();
    expect(screen.getByRole("navigation", { name: "Right rail" })).toBeTruthy();
    expect(screen.getByText("Navigation")).toBeTruthy();
    expect(screen.getByText("Files")).toBeTruthy();
  });

  it("collapses a rail without touching the layout", () => {
    const onLayoutChange = vi.fn();

    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={onLayoutChange} />
      </LocaleProvider>,
    );

    const [collapseLeft] = screen.getAllByRole("button", { name: "Collapse side rail" });

    if (collapseLeft === undefined) throw new Error("left rail toggle is missing");
    fireEvent.click(collapseLeft);

    expect(screen.getAllByRole("button", { name: "Expand side rail" })).toHaveLength(1);
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it("lets the shell own the rail state so a shortcut can move it", () => {
    const onToggleSide = vi.fn();

    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={doc}
          revision={1}
          onLayoutChange={vi.fn()}
          collapsedSides={{ left: false, right: false }}
          onToggleSide={onToggleSide}
        />
      </LocaleProvider>,
    );

    fireEvent.click(
      screen.getAllByRole("button", { name: "Collapse side rail" })[0] as HTMLElement,
    );

    // Controlled: the frame only reports, the shell decides.
    expect(onToggleSide).toHaveBeenCalledWith("left");
    expect(screen.queryAllByRole("button", { name: "Expand side rail" })).toHaveLength(0);

    rerender(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={doc}
          revision={1}
          onLayoutChange={vi.fn()}
          collapsedSides={{ left: true, right: false }}
          onToggleSide={onToggleSide}
        />
      </LocaleProvider>,
    );

    expect(screen.getAllByRole("button", { name: "Expand side rail" })).toHaveLength(1);
  });

  it("switches to one main tab below 1200px and back above it", async () => {
    const onLayoutChange = vi.fn();

    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={onLayoutChange} />
      </LocaleProvider>,
    );

    resize(1000);

    await waitFor(() => expect(state.maximize).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("navigation", { name: "Left rail" })).toBeNull();
    expect(screen.getByRole("button", { name: "Side rail" })).toBeTruthy();
    expect(onLayoutChange).not.toHaveBeenCalled();

    resize(1400);

    await waitFor(() => expect(state.exitMaximized).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("navigation", { name: "Left rail" })).toBeTruthy();
    expect(onLayoutChange).not.toHaveBeenCalled();
  });

  it("cycles tabs with Ctrl+Tab and Ctrl+Shift+Tab", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    const panels = state.panels as FakePanel[];

    fireEvent.keyDown(document, { key: "Tab", ctrlKey: true });
    expect(panels[2]?.api.setActive).toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Tab", ctrlKey: true, shiftKey: true });
    expect(panels[0]?.api.setActive).toHaveBeenCalled();
  });

  it("opens the same page twice with distinct tab ids", async () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    resize(1000);
    await waitFor(() => expect(state.maximize).toHaveBeenCalledTimes(1));

    for (let index = 0; index < 2; index += 1) {
      fireEvent.click(screen.getByRole("button", { name: "Side rail" }));
      fireEvent.click(screen.getByRole("button", { name: "Files" }));
    }

    expect(state.addPanel).toHaveBeenCalledTimes(2);

    const ids = state.addPanel.mock.calls.map((call) => (call[0] as { id: string }).id);
    const params = state.addPanel.mock.calls.map(
      (call) => (call[0] as { params: { pageId: string } }).params.pageId,
    );

    expect(new Set(ids).size).toBe(2);
    expect(params).toEqual(["tree", "tree"]);
  });

  it("focuses an existing single-instance page instead of opening a copy", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open page" }));

    const picker = screen.getByRole("dialog", { name: "Open a page" });
    fireEvent.click(within(picker).getByRole("button", { name: "Navigation" }));

    expect(state.addPanel).not.toHaveBeenCalled();
    expect((state.panels as FakePanel[])[0]?.api.setActive).toHaveBeenCalled();
  });

  it("opens the page picker from a non-empty layout and closes it after a pick", async () => {
    // The empty state's picker only exists while the dock has no panels; a
    // saved three-panel layout would otherwise have no way to open a fourth page.
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open page" }));

    const picker = screen.getByRole("dialog", { name: "Open a page" });
    fireEvent.click(within(picker).getByRole("button", { name: "Files" }));

    expect(state.addPanel).toHaveBeenCalledTimes(1);
    expect(
      (state.addPanel.mock.calls[0]?.[0] as { params: { pageId: string } }).params.pageId,
    ).toBe("tree");
    expect(screen.queryByRole("dialog", { name: "Open a page" })).toBeNull();
  });

  it("opens a page that is not open as a new tab carrying the request's params", async () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={doc}
          revision={1}
          onLayoutChange={vi.fn()}
          loadConversations={() =>
            Promise.resolve({
              ok: true,
              rows: [{ conversationId: "conv-7", agentId: "agent-1", title: "Thread seven" }],
              next: null,
            })
          }
        />
      </LocaleProvider>,
    );

    const conversation = (state.panels as FakePanel[]).find((panel) => panel.id === "conversation");
    const group = conversation?.group;
    const items = (
      state.props?.["getTabContextMenuItems"] as (params: unknown) => Array<{
        label: string;
        action: () => void;
      }>
    )({
      panel: conversation,
      group,
      api: { panels: state.panels, groups: state.groups },
      event: {},
    });

    items.find((item) => item.label === "Open conversation…")?.action();

    const picker = await screen.findByRole("dialog", { name: "Open conversation…" });

    fireEvent.click(await within(picker).findByRole("button", { name: "Thread seven" }));

    expect(state.addPanel).toHaveBeenCalledTimes(1);
    expect(
      (state.addPanel.mock.calls[0]?.[0] as { params: Record<string, unknown> }).params,
    ).toEqual({
      pageId: "conversation",
      conversationId: "conv-7",
      agentId: "agent-1",
      title: "Thread seven",
      followsWindow: false,
    });
  });

  it("keeps a closed unknown tab in the document as hidden", () => {
    const onLayoutChange = vi.fn();
    const unknownDoc = docWithMainTabs([
      { tabId: "conversation", pageId: "conversation" },
      { tabId: "mystery-1", pageId: "mystery" },
    ]);

    render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={unknownDoc}
          revision={1}
          onLayoutChange={onLayoutChange}
        />
      </LocaleProvider>,
    );

    const mystery = makePanel("mystery", "mystery-1");
    const close = (): void => {
      state.panels = (state.panels as FakePanel[]).filter((panel) => panel.id !== "mystery-1");
      state.layoutListener?.();
    };
    const panel = { ...mystery, api: { ...mystery.api, close } };

    state.getPanel.mockImplementation((id: string) =>
      id === "mystery-1" ? panel : (state.panels as FakePanel[]).find((item) => item.id === id),
    );

    const items = (
      state.props?.["getTabContextMenuItems"] as (params: unknown) => Array<{
        label: string;
        action: () => void;
      }>
    )({ panel, api: { panels: state.panels }, group: {}, event: {} });

    items.find((item) => item.label === "Close tab")?.action();

    expect(onLayoutChange).toHaveBeenCalledTimes(1);

    const saved = onLayoutChange.mock.calls[0]?.[0] as LayoutDoc;
    const main = (saved.root as Extract<LayoutNode, { type: "split" }>).children[1];

    expect(main?.type).toBe("panel");

    if (main?.type !== "panel") return;

    expect(main.tabs).toHaveLength(2);
    expect(main.tabs.filter((tab) => tab.hidden === true)).toEqual([
      { tabId: "mystery-1", pageId: "mystery", hidden: true },
    ]);
  });

  it("offers a split beside a tab whose page can be open twice", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(tabMenu(makePanel("conversation", "conversation")).map((item) => item.label)).toEqual([
      "Close tab",
      "Close others",
      "Close all",
      "Open in split right",
    ]);
  });

  it("labels the split item in the active locale", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(tabMenu(makePanel("conversation", "conversation")).map((item) => item.label)).toContain(
      "在右侧分屏打开",
    );
  });

  it("opens the split beside the clicked tab, copying that tab's own params", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    const source: FakePanel = {
      ...makePanel("conversation", "conversation"),
      params: {
        pageId: "conversation",
        conversationId: "conv-1",
        agentId: "agent-1",
        followsWindow: true,
      },
    };
    const group = makeGroup("main-panel", [source]);

    // The dock's panel list is what `openPage` dedupes against, so the split has
    // to differ from the clicked tab's own instance key, not merely from its id.
    state.panels = [source];

    tabMenu(source, group)
      .find((item) => item.label === "Open in split right")
      ?.action();

    expect(state.addPanel).toHaveBeenCalledTimes(1);

    const options = state.addPanel.mock.calls[0]?.[0] as {
      params: Record<string, unknown>;
      position: Record<string, unknown>;
    };

    expect(options.params).toEqual({
      pageId: "conversation",
      conversationId: "conv-1",
      agentId: "agent-1",
      followsWindow: true,
      split: true,
      splitOf: "right",
    });
    expect(options.position).toEqual({ referenceGroup: "main-panel", direction: "right" });
  });

  it("hands a repeated request's params to the instance it focuses", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    // The requested split is already open, so this click must focus that pane
    // instead of opening a second one -- and the pane has to be handed the
    // request, not only brought to the front.
    const source: FakePanel = {
      ...makePanel("conversation", "conversation"),
      params: {
        pageId: "conversation",
        conversationId: "conv-1",
        agentId: "agent-1",
        followsWindow: true,
      },
    };
    const split: FakePanel = {
      ...makePanel("conversation", "conversation-2"),
      params: {
        pageId: "conversation",
        conversationId: "conv-1",
        agentId: "agent-1",
        followsWindow: true,
        split: true,
        splitOf: "right",
      },
    };

    state.panels = [source, split];

    tabMenu(source, makeGroup("main-panel", [source]))
      .find((item) => item.label === "Open in split right")
      ?.action();

    expect(state.addPanel).not.toHaveBeenCalled();
    expect(split.api.setActive).toHaveBeenCalledTimes(1);
    expect(split.api.updateParameters).toHaveBeenCalledWith({
      pageId: "conversation",
      conversationId: "conv-1",
      agentId: "agent-1",
      followsWindow: true,
      split: true,
      splitOf: "right",
    });
  });

  it("keeps a split's instance key stable across a save and a restart", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    const source = makePanel("conversation", "conversation");

    state.panels = [source];

    tabMenu(source)
      .find((item) => item.label === "Open in split right")
      ?.action();

    const opened = (state.addPanel.mock.calls[0]?.[0] as { params: Record<string, unknown> })
      .params;
    const pageParams = { ...opened };

    delete pageParams["pageId"];

    // The save drops the window's derived pair and keeps what the opener chose;
    // the next launch stamps in whichever window opened the file. The two shapes
    // name the same pane only when they key identically -- otherwise the next
    // "split right" click opens a third view instead of focusing this one.
    const restored = {
      ...pageParams,
      conversationId: "conv-9",
      agentId: "agent-9",
      followsWindow: true,
    };

    expect(conversationPage.instanceKey?.(pageParams)).toBe("\u0000window#split-right");
    expect(conversationPage.instanceKey?.(restored)).toBe(
      conversationPage.instanceKey?.(pageParams),
    );
  });

  it("does not offer a split where a second pane would only refocus the same tab", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    // `patterns` may be open once; `tree` declares no instance key, so the dock
    // cannot tell a second pane from the first and `openPage` would focus it.
    expect(tabMenu(makePanel("patterns", "patterns-1")).map((item) => item.label)).toEqual([
      "Close tab",
      "Close others",
      "Close all",
    ]);
    expect(tabMenu(makePanel("tree", "tree-1")).map((item) => item.label)).toEqual([
      "Close tab",
      "Close others",
      "Close all",
    ]);
  });

  it("offers no tab menu on a pinned page", () => {
    render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(tabMenu(makePanel("nav"))).toEqual([]);
  });

  it("renders a shell banner and a hidden-tab banner, and dismisses the latter", () => {
    const hiddenDoc = docWithMainTabs([
      { tabId: "conversation", pageId: "conversation" },
      { tabId: "mystery-1", pageId: "mystery", hidden: true },
    ]);

    render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={hiddenDoc}
          revision={1}
          onLayoutChange={vi.fn()}
          banner={{ tone: "warning", message: "The layout is read-only" }}
        />
      </LocaleProvider>,
    );

    expect(screen.getByText("The layout is read-only")).toBeTruthy();
    expect(screen.getByText(/tabs are hidden/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Dismiss alert" }));

    expect(screen.getByText("The layout is read-only")).toBeTruthy();
    expect(screen.queryByText(/tabs are hidden/)).toBeNull();
  });
});
