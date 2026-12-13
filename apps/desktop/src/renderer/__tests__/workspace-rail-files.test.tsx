// @vitest-environment jsdom
/**
 * The right rail's file tree card, and the page it promotes to.
 *
 * The cases pin the five promises the card makes: one store draws both sources
 * and switching redraws the tree; a click on a file asks the host for the page and
 * leaves that file selected for it; a folder click stays in the rail; a path the
 * host names opens its ancestors and selects it in both surfaces; and every
 * explanation the shared tree can draw reaches the narrow card intact.
 *
 * They also pin the sharing rule itself: one store mounted as both surfaces is one
 * tree. Expanding a folder on the page draws the child row in the card without a
 * second read, which is what "the card and the page share a store" means to a
 * reader rather than to a type.
 */

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  createFilesTranslator,
  createFilesTreeStore,
  type FilesTreeFailureKind,
  type FilesTreeLoad,
  type FilesTreeSource,
} from "@haruyuki/ui";

import { FilesPageBody } from "../files-page-host.js";
import { resetFilesTreeStores } from "../files-tree-scope.js";
import { filesRailCard, WorkspaceFilesCard } from "../workspace-rail-files.js";
import { defaultWorkspaceRailLayout } from "../workspace-rail-layout.js";
import {
  WorkspaceRail,
  workspaceRailLabel,
  type WorkspaceRailInfoCard,
  type WorkspaceRailLabels,
} from "../workspace-rails.js";

const LABELS: WorkspaceRailLabels = {
  region: "Workspace rails",
  leftRail: "Left rail",
  rightRail: "Right rail",
  hideRail: "Hide rail",
  showRail: "Show rail",
  emptyRail: "No cards",
  collapseCard: "Collapse",
  expandCard: "Expand",
  moveCardLeft: "Move to left",
  moveCardRight: "Move to right",
  hideCard: "Hide card",
  showCard: "Show card",
  openCardAsPage: "Open as page",
  hiddenCards: "Hidden cards",
};

/** One level as the store asked for it: literal rows or a live answer. */
type Level = FilesTreeLoad | (() => Promise<FilesTreeLoad>);

/** @param entries the folder's rows @returns a complete reading of that folder */
function ready(...entries: readonly (readonly [string, "file" | "dir"])[]): FilesTreeLoad {
  return {
    ok: true,
    reading: {
      entries: entries.map(([path, type]) => ({ path, type })),
      moreDepth: true,
      truncated: false,
      total: null,
    },
  };
}

/** @returns an empty folder's reading */
function emptyLevel(): FilesTreeLoad {
  return { ok: true, reading: { entries: [], moreDepth: false, truncated: false, total: null } };
}

/** @param kind the failure the folder answers with @returns its load */
function failedLevel(kind: FilesTreeFailureKind): FilesTreeLoad {
  return { ok: false, failure: { kind, message: null } };
}

/**
 * A source over literal levels.
 *
 * @param levels the answer per root-relative folder
 * @param reads the call counter, keyed by folder
 * @returns the source the store reads
 */
function sourceOf(levels: Record<string, Level>, reads?: Map<string, number>): FilesTreeSource {
  return {
    readChildren: async ({ path }) => {
      if (reads !== undefined) reads.set(path, (reads.get(path) ?? 0) + 1);

      const level = levels[path];
      if (level === undefined) return emptyLevel();

      return typeof level === "function" ? level() : level;
    },
  };
}

describe("two sources, one card", () => {
  it("draws the project tree first and replaces it with the memory tree on switch", async () => {
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf({ "": ready(["src", "dir"]) }),
        memory: sourceOf({ "": ready(["MEMORY.md", "file"]) }),
      },
    });

    const openPage = vi.fn();
    render(<WorkspaceFilesCard store={store} openPage={openPage} agentId="alice" />);

    expect(await screen.findByTestId("files-row-src")).toBeTruthy();
    expect(screen.getByTestId("files-source-project").getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(screen.getByTestId("files-source-memory"));

    expect(await screen.findByTestId("files-row-MEMORY.md")).toBeTruthy();
    expect(screen.queryByTestId("files-row-src")).toBeNull();
    expect(screen.getByTestId("files-source-memory").getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByTestId("files-row-button-MEMORY.md"));
    expect(openPage).toHaveBeenCalledWith("viewer", {
      path: "MEMORY.md",
      source: "memory",
      agentId: "alice",
    });
  });
});

describe("opening a file on the middle page", () => {
  it("asks the host for the file page and leaves the file selected", async () => {
    const openPage = vi.fn();
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf({
          "": ready(["src", "dir"]),
          src: ready(["index.ts", "file"]),
        }),
      },
    });

    render(<WorkspaceFilesCard store={store} openPage={openPage} />);

    fireEvent.click(await screen.findByTestId("files-row-button-src"));
    fireEvent.click(await screen.findByTestId("files-row-button-src/index.ts"));

    expect(openPage).toHaveBeenCalledTimes(1);
    // A file click opens the viewer at that path: the tree picks, the middle area
    // reads, and the page it opens is the frozen catalogue's `viewer`.
    expect(openPage).toHaveBeenCalledWith("viewer", { path: "src/index.ts" });
    expect(screen.getByTestId("rail-files-selection").textContent).toBe("src/index.ts");
    expect(store.getSnapshot().selected).toBe("src/index.ts");
  });

  it("expands a folder without asking for the page", async () => {
    const openPage = vi.fn();
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf({ "": ready(["src", "dir"]), src: ready(["index.ts", "file"]) }),
      },
    });

    render(<WorkspaceFilesCard store={store} openPage={openPage} />);

    fireEvent.click(await screen.findByTestId("files-row-button-src"));

    expect(await screen.findByTestId("files-row-src/index.ts")).toBeTruthy();
    expect(openPage).not.toHaveBeenCalled();
    expect(screen.getByTestId("rail-files-selection").textContent).toBe("src");
  });
});

describe("locating a path", () => {
  const levels = {
    "": ready(["src", "dir"]),
    src: ready(["page", "dir"]),
    "src/page": ready(["files.ts", "file"]),
  };

  it("opens every ancestor and selects the file the host named", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(levels) } });

    render(<WorkspaceFilesCard store={store} revealPath="src/page/files.ts" />);

    const row = await screen.findByTestId("files-row-src/page/files.ts");
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("files-row-src").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("files-row-src/page").getAttribute("aria-expanded")).toBe("true");
  });

  it("offers the same reveal as a control for a tree the reader collapsed", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(levels) } });

    render(<WorkspaceFilesCard store={store} revealPath="src/page/files.ts" />);

    // Close the folder the file sits in, then ask the card to locate the path
    // again: the control, not the host, must reopen the ancestors.
    fireEvent.click(await screen.findByTestId("files-row-button-src"));
    await waitFor(() => expect(screen.queryByTestId("files-row-src/page/files.ts")).toBeNull());

    fireEvent.click(screen.getByTestId("rail-files-locate"));

    expect(await screen.findByTestId("files-row-src/page/files.ts")).toBeTruthy();
    expect(screen.getByTestId("files-row-src").getAttribute("aria-expanded")).toBe("true");
  });

  it("says so when the tree does not hold the path", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(levels) } });

    render(<WorkspaceFilesCard store={store} revealPath="src/missing.ts" />);

    expect(await screen.findByTestId("rail-files-locate-notice")).toBeTruthy();
    expect(screen.getByText("That path is not in the tree.")).toBeTruthy();
  });
});

describe("the five explanations", () => {
  /** @param load the folder's answer @returns the notice title the card draws */
  async function noticeTitleOf(load: FilesTreeLoad): Promise<string> {
    const store = createFilesTreeStore({ sources: { project: sourceOf({ "": load }) } });
    const view = render(<WorkspaceFilesCard store={store} />);
    const notice = await screen.findByTestId("files-notice-root");
    const title = notice.querySelector(".hz-files-notice-title")?.textContent ?? "";

    view.unmount();

    return title;
  }

  it("explains an empty folder", async () => {
    expect(await noticeTitleOf(emptyLevel())).toBe("This folder is empty");
  });

  it("keeps an operating-system refusal apart from an agent refusal", async () => {
    expect(await noticeTitleOf(failedLevel("os-permission-denied"))).toBe(
      "The system refused this folder",
    );
    expect(await noticeTitleOf(failedLevel("agent-permission-denied"))).toBe(
      "This agent may not read this folder",
    );
  });

  it("explains a truncated folder and a failed read", async () => {
    const truncated: FilesTreeLoad = {
      ok: true,
      reading: {
        entries: [{ path: "a.md", type: "file" }],
        moreDepth: false,
        truncated: true,
        total: 9000,
      },
    };

    expect(await noticeTitleOf(truncated)).toBe("Only part of this folder is shown");
    expect(await noticeTitleOf(failedLevel("failed"))).toBe("This folder could not be read");
  });

  it("offers a retry for a failed read but not for a refused one", async () => {
    const failed = createFilesTreeStore({
      sources: { project: sourceOf({ "": failedLevel("failed") }) },
    });
    const refused = createFilesTreeStore({
      sources: { project: sourceOf({ "": failedLevel("os-permission-denied") }) },
    });

    const first = render(<WorkspaceFilesCard store={failed} />);
    expect(await screen.findByTestId("files-retry-root")).toBeTruthy();
    first.unmount();

    render(<WorkspaceFilesCard store={refused} />);
    expect(await screen.findByTestId("files-notice-root")).toBeTruthy();
    expect(screen.queryByTestId("files-retry-root")).toBeNull();
  });
});

describe("one store, two surfaces", () => {
  it("draws the page's expansion in the card without reading the folder twice", async () => {
    const reads = new Map<string, number>();
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf({ "": ready(["src", "dir"]), src: ready(["index.ts", "file"]) }, reads),
      },
    });

    render(
      <>
        <WorkspaceFilesCard store={store} />
        <FilesPageBody store={store} />
      </>,
    );

    const page = screen.getByTestId("files-page");
    fireEvent.click(await within(page).findByTestId("files-row-button-src"));

    await within(page).findByTestId("files-row-src/index.ts");

    const card = screen.getByTestId("workspace-rail-files");
    expect(within(card).getByTestId("files-row-src/index.ts")).toBeTruthy();
    expect(reads.get("src")).toBe(1);
  });

  it("shows the selection the other surface made", async () => {
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf({ "": ready(["src", "dir"]), src: ready(["index.ts", "file"]) }),
      },
    });

    render(
      <>
        <WorkspaceFilesCard store={store} />
        <FilesPageBody store={store} />
      </>,
    );

    const page = screen.getByTestId("files-page");
    fireEvent.click(await within(page).findByTestId("files-row-button-src"));
    fireEvent.click(await within(page).findByTestId("files-row-button-src/index.ts"));

    await waitFor(() =>
      expect(
        within(screen.getByTestId("workspace-rail-files")).getByTestId("rail-files-selection")
          .textContent,
      ).toBe("src/index.ts"),
    );
    expect(within(page).getByTestId("files-page-selection").textContent).toBe("src/index.ts");
  });
});

describe("injected copy", () => {
  it("draws the host's sentences instead of the defaults", async () => {
    const store = createFilesTreeStore({
      sources: { project: sourceOf({ "": ready(["src", "dir"]) }) },
    });

    render(
      <WorkspaceFilesCard
        store={store}
        translate={createFilesTranslator({ "page.files.treeLabel": "Project folder tree" })}
        copy={(key) => (key === "page.files.locate" ? "Jump to the path" : key)}
      />,
    );

    expect(screen.getByText("Project folder tree")).toBeTruthy();
    expect(screen.getByTestId("rail-files-locate").getAttribute("aria-label")).toBe(
      "Jump to the path",
    );
  });
});

describe("promotion from the card head", () => {
  it("asks the rail to open the page the card declares", async () => {
    resetFilesTreeStores();

    const onCardToPage = vi.fn();
    const card: WorkspaceRailInfoCard = filesRailCard({ title: "Files" });
    // The file tree's card starts on the right rail: that is where a project tree
    // belongs, and the default layout says so.
    const layout = defaultWorkspaceRailLayout([card.id]);

    render(
      <WorkspaceRail
        side="right"
        visible
        layout={layout}
        content={{
          structure: { title: "Agent sessions", header: <div>Agent head</div>, body: null },
          infoCards: [card],
        }}
        labels={LABELS}
        onLayoutChange={() => undefined}
        onVisibilityChange={() => undefined}
        onCardToPage={onCardToPage}
      />,
    );

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-files")).getByRole("button", {
        name: workspaceRailLabel(LABELS.openCardAsPage, "Files"),
      }),
    );

    expect(onCardToPage).toHaveBeenCalledTimes(1);
    // The card keeps its own rail id; the page it promotes to is the tree's.
    expect(onCardToPage.mock.calls[0]?.[0]).toBe("files");
    expect(onCardToPage.mock.calls[0]?.[1]).toBe("tree");
  });

  it("carries the params a card declares when it is promoted", () => {
    const onCardToPage = vi.fn();
    const card: WorkspaceRailInfoCard = {
      id: "files-rail",
      title: "Files",
      content: <div>tree</div>,
      pageId: "files",
      pageParams: () => ({ path: "src/index.ts" }),
    };
    const layout = defaultWorkspaceRailLayout([card.id]);

    render(
      <WorkspaceRail
        side="left"
        visible
        layout={layout}
        content={{
          structure: { title: "Agent sessions", header: <div>Agent head</div>, body: null },
          infoCards: [card],
        }}
        labels={LABELS}
        onLayoutChange={() => undefined}
        onVisibilityChange={() => undefined}
        onCardToPage={onCardToPage}
      />,
    );

    fireEvent.click(
      within(screen.getByTestId("workspace-rails-card-files-rail")).getByRole("button", {
        name: workspaceRailLabel(LABELS.openCardAsPage, "Files"),
      }),
    );

    expect(onCardToPage).toHaveBeenCalledWith("files-rail", "files", { path: "src/index.ts" });
  });
});
