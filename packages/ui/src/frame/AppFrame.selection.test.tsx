// @vitest-environment jsdom
/**
 * Applying a document that only moves the selection.
 *
 * Activating a tab writes the document (`LayoutPanel.activeTabId`,
 * `LayoutDoc.activePanelId`), the caller saves it, and the saved document comes
 * back as a new `doc` prop. Dockview has already applied that selection locally,
 * so rebuilding the grid for it remounts every page and discards the state
 * inside them -- a draft, a scroll position, a one-shot request a page is still
 * answering.
 *
 * These tests cover the decision at that seam. Dockview is mocked, as in
 * `AppFrame.test.tsx`: the contract under test is which document changes reach
 * `api.fromJSON`, and which are applied by activating a tab.
 */

import { render } from "@testing-library/react";
import { useEffect, useRef } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LayoutDoc, LayoutNode, LayoutTab } from "@haruyuki/protocol";

import { LocaleProvider } from "../i18n/index.js";

/** One fake dock panel, shaped like the part of `IDockviewPanel` the frame uses. */
interface FakePanel {
  readonly id: string;
  readonly params: { readonly pageId: string };
  readonly api: {
    close: () => void;
    setActive: () => void;
    updateParameters: (params: Record<string, unknown>) => void;
    isVisible: boolean;
  };
}

const state = vi.hoisted(() => ({
  fromJSON: vi.fn(),
  toJSON: vi.fn(),
  layoutListener: null as null | (() => void),
  panels: [] as unknown[],
}));

vi.mock("dockview-react", () => ({
  DockviewReact: (props: Record<string, unknown>) => {
    const started = useRef(false);

    useEffect(() => {
      if (started.current) return;

      started.current = true;

      (props["onReady"] as (event: unknown) => void)({
        api: {
          fromJSON: state.fromJSON,
          toJSON: state.toJSON,
          onDidLayoutChange: (listener: () => void) => {
            state.layoutListener = listener;
          },
          onDidActivePanelChange: vi.fn(),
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
          getPanel: (id: string) => (state.panels as FakePanel[]).find((panel) => panel.id === id),
          addPanel: vi.fn(),
          updateOptions: vi.fn(),
        },
      });
    }, [props]);

    return <div data-testid="dock" />;
  },
}));

import { registerSamplePages } from "../page/index.js";

import { AppFrame } from "./AppFrame.js";
import { withoutSelection } from "./layout/map.js";
import { createDockPageRegistry } from "./registry.js";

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

/** @returns a registry with the sample pages placed */
function registry() {
  const result = createDockPageRegistry();

  registerSamplePages(result);

  return result;
}

/** @param pageId the page @returns a fake panel the frame can focus */
function makePanel(pageId: string): FakePanel {
  return {
    id: pageId,
    params: { pageId },
    api: {
      close: vi.fn<() => void>(),
      setActive: vi.fn<() => void>(),
      updateParameters: vi.fn<(params: Record<string, unknown>) => void>(),
      isVisible: true,
    },
  };
}

/** @param panelId the panel in front @returns {@link doc} with one active tab per panel */
function docSelecting(panelId: string): LayoutDoc {
  const split = doc.root as Extract<LayoutNode, { type: "split" }>;
  const children = split.children.map((child) =>
    child.type === "panel" ? { ...child, activeTabId: child.tabs[0]?.tabId ?? "" } : child,
  );

  return { ...doc, root: { ...split, children }, activePanelId: panelId };
}

/** @param tabs the main panel's tabs @returns {@link doc} with those tabs */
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

/** @param id the group @param views its tabs @returns one serialized leaf */
function leaf(id: string, views: string[]): Record<string, unknown> {
  return { type: "leaf", data: { id, views, activeView: views[0] }, size: 333 };
}

/** @param params the conversation tab's dock params @returns a serialization carrying them */
function serialized(params: Record<string, unknown> = {}): Record<string, unknown> {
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
        params: { pageId: "conversation", ...params },
      },
      tree: { id: "tree", contentComponent: "__page__", params: { pageId: "tree" } },
    },
    activeGroup: "main-panel",
  };
}

describe("AppFrame document apply", () => {
  beforeEach(() => {
    state.fromJSON.mockClear();
    state.layoutListener = null;
    state.panels = [makePanel("conversation"), makePanel("nav"), makePanel("tree")];
    state.toJSON.mockReturnValue(serialized());
  });

  it("activates a document whose only change is the tab in front", () => {
    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={docSelecting("main-panel")}
          revision={1}
          onLayoutChange={vi.fn()}
        />
      </LocaleProvider>,
    );

    // The same panels, tabs and props: only the tab and panel in front moved.
    rerender(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={docSelecting("nav-panel")}
          revision={2}
          onLayoutChange={vi.fn()}
        />
      </LocaleProvider>,
    );

    const nav = (state.panels as FakePanel[]).find((panel) => panel.id === "nav");

    expect(state.fromJSON).toHaveBeenCalledTimes(1);
    expect(nav?.api.setActive).toHaveBeenCalled();
  });

  it("rebuilds the dock when a received document changes props or membership", () => {
    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={doc} revision={1} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    rerender(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={docWithMainTabs([
            { tabId: "conversation", pageId: "conversation", props: { seed: 7 } },
          ])}
          revision={2}
          onLayoutChange={vi.fn()}
        />
      </LocaleProvider>,
    );

    expect(state.fromJSON).toHaveBeenCalledTimes(2);

    rerender(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={docWithMainTabs([
            { tabId: "conversation", pageId: "conversation" },
            { tabId: "mystery-1", pageId: "mystery" },
          ])}
          revision={3}
          onLayoutChange={vi.fn()}
        />
      </LocaleProvider>,
    );

    expect(state.fromJSON).toHaveBeenCalledTimes(3);
  });

  it("activates a received document that only lacks the selections the grid names", () => {
    const saved: LayoutDoc[] = [];
    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={docSelecting("main-panel")}
          revision={1}
          onLayoutChange={(next) => {
            saved.push(next);
          }}
        />
      </LocaleProvider>,
    );

    // The grid records its own selection in the document it saves.
    state.layoutListener?.();

    const [grid] = saved;

    if (grid === undefined) throw new Error("the frame did not save the layout");

    // A document without that selection is the same layout: the dock is already
    // showing what it names.
    rerender(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={withoutSelection(grid)}
          revision={2}
          onLayoutChange={vi.fn()}
        />
      </LocaleProvider>,
    );

    expect(state.fromJSON).toHaveBeenCalledTimes(1);
  });

  it("does not rebuild when a save comes back without its one-shot prop", () => {
    const saved: LayoutDoc[] = [];
    const { rerender } = render(
      <LocaleProvider locale="en">
        <AppFrame
          registry={registry()}
          doc={doc}
          revision={1}
          onLayoutChange={(next) => {
            saved.push(next);
          }}
        />
      </LocaleProvider>,
    );

    state.layoutListener?.();

    const [echoed] = saved;

    if (echoed === undefined) throw new Error("the frame did not save the layout");

    rerender(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={echoed} revision={2} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    // The open page is handed a one-shot request, which the dock reports as a
    // param change: the frame saves a document that carries it.
    state.toJSON.mockReturnValue(
      serialized({
        conversationId: "conv-1",
        agentId: "agent-1",
        followsWindow: true,
        compaction: "preview",
      }),
    );
    state.layoutListener?.();

    // The caller strips the request before echoing the save back. The one prop
    // it dropped is not a structural change to the layout.
    rerender(
      <LocaleProvider locale="en">
        <AppFrame registry={registry()} doc={echoed} revision={3} onLayoutChange={vi.fn()} />
      </LocaleProvider>,
    );

    expect(state.fromJSON).toHaveBeenCalledTimes(1);
  });
});
