// @vitest-environment jsdom
/**
 * The middle-area file page: its definition and the path it can be opened for.
 *
 * The definition is part of the behaviour, not paperwork: the frame resolves the
 * page id a rail card promotes, places the page in the main area and focuses the
 * one instance a window may have, all from these fields. A page that declared
 * itself multi-instance or side-zone would open a second tree or a rail tab, so
 * the cases pin the fields the promotion rule depends on.
 *
 * The body cases pin the half of "locate in tree" the page owns: a path passed to
 * the page opens its ancestors and selects it, and a reader who collapsed the tree
 * can ask for it again from the page's own control. Both go through the shared
 * store, so the card beside the page is drawn from the same answer.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  createDockPageRegistry,
  createFilesTreeStore,
  type FilesTreeLoad,
  type FilesTreeSource,
} from "@haruyuki/ui";

import { desktopFilesPage, FilesPageBody } from "../files-page-host.js";
import { FILES_PAGE_ID } from "../files-tree-scope.js";

/** @param entries the folder's rows @returns a reading that flags a deeper level */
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

/**
 * A source over literal levels.
 *
 * @param levels the answer per root-relative folder
 * @returns the source the store reads
 */
function sourceOf(levels: Record<string, FilesTreeLoad>): FilesTreeSource {
  return {
    readChildren: async ({ path }) => {
      const level = levels[path];
      if (level !== undefined) return level;

      return {
        ok: true,
        reading: { entries: [], moreDepth: false, truncated: false, total: null },
      };
    },
  };
}

const LEVELS = {
  "": ready(["src", "dir"]),
  src: ready(["page", "dir"]),
  "src/page": ready(["files.ts", "file"]),
};

describe("the page definition", () => {
  it("is the main-area single instance a card promotion resolves", () => {
    expect(desktopFilesPage.id).toBe(FILES_PAGE_ID);
    expect(desktopFilesPage.zone).toBe("main");
    expect(desktopFilesPage.allowMultiple).toBe(false);
    expect(desktopFilesPage.minWidth).toBeGreaterThanOrEqual(480);
    expect(desktopFilesPage.titleKey).toBe("page.tree.title");
  });

  it("registers in the frame's page registry", () => {
    const registry = createDockPageRegistry();

    expect(() => registry.register(desktopFilesPage)).not.toThrow();
    expect(registry.get(FILES_PAGE_ID)?.zone).toBe("main");
  });
});

describe("the page body", () => {
  it("locates a nested memory file, only opening the viewer on an explicit file click", async () => {
    const store = createFilesTreeStore({
      sources: {
        project: sourceOf(LEVELS),
        memory: sourceOf({ "": ready(["notes", "dir"]), notes: ready(["onboarding.md", "file"]) }),
      },
    });
    const open = vi.fn();
    render(
      <FilesPageBody
        store={store}
        revealPath="notes/onboarding.md"
        revealSource="memory"
        onOpenFile={open}
      />,
    );
    const file = await screen.findByTestId("files-row-button-notes/onboarding.md");
    const group = file.closest('[role="group"]');
    expect(group?.parentElement?.getAttribute("aria-expanded")).toBe("true");
    expect(file.title).toBe("notes/onboarding.md");
    expect(file.querySelector(".hz-files-icon")).toBeTruthy();
    expect(store.getSnapshot().source).toBe("memory");
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(file);
    expect(open).toHaveBeenCalledWith("notes/onboarding.md");
    fireEvent.click(screen.getByTestId("files-row-button-notes"));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("draws the comfortable density the middle area is for", () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(LEVELS) } });

    render(<FilesPageBody store={store} />);

    expect(screen.getByTestId("files-page-tree").className).toContain("hz-files-comfortable");
  });

  it("opens every ancestor of the path it was opened for", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(LEVELS) } });

    render(<FilesPageBody store={store} revealPath="src/page/files.ts" />);

    const row = await screen.findByTestId("files-row-src/page/files.ts");
    expect(row.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("files-row-src").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("files-row-src/page").getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByTestId("files-page-selection").textContent).toBe("src/page/files.ts");
  });

  it("locates the path again after the reader collapsed the tree", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(LEVELS) } });

    render(<FilesPageBody store={store} revealPath="src/page/files.ts" />);

    fireEvent.click(await screen.findByTestId("files-row-button-src"));
    await waitFor(() => expect(screen.queryByTestId("files-row-src/page/files.ts")).toBeNull());

    fireEvent.click(screen.getByTestId("files-page-locate"));

    expect(await screen.findByTestId("files-row-src/page/files.ts")).toBeTruthy();
  });

  it("says so when the path the page was opened for is not in the tree", async () => {
    const store = createFilesTreeStore({ sources: { project: sourceOf(LEVELS) } });

    render(<FilesPageBody store={store} revealPath="src/gone.ts" />);

    expect(await screen.findByTestId("files-page-locate-notice")).toBeTruthy();
    expect(screen.getByText("That path is not in the tree.")).toBeTruthy();
  });
});
