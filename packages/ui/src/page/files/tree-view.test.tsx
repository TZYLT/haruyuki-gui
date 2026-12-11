// @vitest-environment jsdom
/**
 * Tests for the shared file tree view.
 *
 * Every assertion is about what the reader can reach: a row that exists, the
 * sentence a state draws, the control that retries a failure, and the one store
 * two surfaces share. The view owns no state, so each test builds a store with an
 * injected source and lets the component read it.
 */

import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import { createFilesTranslator } from "./copy.js";
import {
  createFilesTreeStore,
  FILES_TREE_ROOT,
  type FilesTreeFailureKind,
  type FilesTreeLoad,
  type FilesTreeReading,
  type FilesTreeSource,
} from "./store.js";
import { FilesTreeView } from "./tree-view.js";

/* Fixtures ----------------------------------------------------------------- */

function reading(
  rows: readonly (readonly [string, "file" | "dir"])[],
  extra: Partial<FilesTreeReading> = {},
): FilesTreeLoad {
  return {
    ok: true,
    reading: {
      entries: rows.map(([path, type]) => ({ path, type })),
      moreDepth: true,
      truncated: false,
      total: null,
      ...extra,
    },
  };
}

function refused(kind: FilesTreeFailureKind, message: string | null = null): FilesTreeLoad {
  return { ok: false, failure: { kind, message } };
}

function makeSource(answer: (path: string) => FilesTreeLoad | Promise<FilesTreeLoad>): {
  readonly calls: string[];
  readonly source: FilesTreeSource;
} {
  const calls: string[] = [];
  return {
    calls,
    source: {
      readChildren: async ({ path }) => {
        calls.push(path);
        return answer(path);
      },
    },
  };
}

function renderTree(
  answer: (path: string) => FilesTreeLoad | Promise<FilesTreeLoad>,
  options: {
    readonly density?: "compact" | "comfortable";
    readonly secondView?: boolean;
    readonly memoryAnswer?: (path: string) => FilesTreeLoad | Promise<FilesTreeLoad>;
  } = {},
): {
  readonly project: { calls: string[]; source: FilesTreeSource };
  readonly store: ReturnType<typeof createFilesTreeStore>;
} {
  const project = makeSource(answer);
  const sources =
    options.memoryAnswer === undefined
      ? { project: project.source }
      : { project: project.source, memory: makeSource(options.memoryAnswer).source };
  const store = createFilesTreeStore({ sources });

  render(
    <>
      <FilesTreeView store={store} density={options.density} data-testid="files-tree" />
      {options.secondView === true ? <FilesTreeView store={store} /> : null}
    </>,
  );

  return { project, store };
}

/* Rendering ---------------------------------------------------------------- */

describe("initial read", () => {
  it("reads the root once on mount and draws its rows", async () => {
    const { project } = renderTree(() =>
      reading([
        ["src", "dir"],
        ["README.md", "file"],
      ]),
    );

    expect(await screen.findByTestId("files-row-src")).toBeDefined();
    expect(await screen.findByTestId("files-row-README.md")).toBeDefined();
    expect(project.calls).toEqual([""]);
  });

  it("marks a folder row expandable and a file row not", async () => {
    renderTree(() =>
      reading([
        ["src", "dir"],
        ["README.md", "file"],
      ]),
    );

    const folder = await screen.findByTestId("files-row-src");
    const file = await screen.findByTestId("files-row-README.md");

    expect(folder.getAttribute("aria-expanded")).toBe("false");
    expect(folder.getAttribute("aria-level")).toBe("1");
    expect(file.getAttribute("aria-expanded")).toBeNull();
  });

  it("reads children only when a folder is opened", async () => {
    const { project } = renderTree((path) =>
      path === "" ? reading([["src", "dir"]]) : reading([["index.ts", "file"]]),
    );

    await userEvent.click(await screen.findByTestId("files-row-button-src"));

    expect(await screen.findByTestId("files-row-src/index.ts")).toBeDefined();
    expect(project.calls).toEqual(["", "src"]);
    expect(screen.getByTestId("files-row-src").getAttribute("aria-expanded")).toBe("true");
  });

  it("closes an open folder on a second click without reading it again", async () => {
    const { project } = renderTree((path) =>
      path === "" ? reading([["src", "dir"]]) : reading([["index.ts", "file"]]),
    );

    await userEvent.click(await screen.findByTestId("files-row-button-src"));
    await screen.findByTestId("files-row-src/index.ts");
    await userEvent.click(screen.getByTestId("files-row-button-src"));

    expect(screen.queryByTestId("files-row-src/index.ts")).toBeNull();
    expect(project.calls).toEqual(["", "src"]);
  });
});

/* Explanation states ------------------------------------------------------- */

describe("the explanation states", () => {
  it("explains an empty folder", async () => {
    renderTree(() => reading([]));

    expect(await screen.findByText("This folder is empty")).toBeDefined();
    expect(screen.getByText("The folder was read, and it holds no entries.")).toBeDefined();
  });

  it("names the count a partly unreadable folder reports instead of calling it empty", async () => {
    renderTree(() => reading([], { moreDepth: false, holding: { kind: "unreadable", known: 3 } }));

    expect(await screen.findByText("Part of this folder could not be read")).toBeDefined();
    expect(
      screen.getByText(
        "The folder reports 3 entries, but the read returned none of them, so its contents are not shown here.",
      ),
    ).toBeDefined();
    expect(screen.queryByText("This folder is empty")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("does not claim an unconfirmed folder is empty", async () => {
    renderTree(() => reading([], { moreDepth: false, holding: { kind: "unknown" } }));

    expect(await screen.findByText("No entries to display")).toBeDefined();
    expect(screen.queryByText("This folder is empty")).toBeNull();
    expect(screen.queryByText("The folder was read, and it holds no entries.")).toBeNull();
  });

  it("keeps an operating-system refusal apart from an agent refusal", async () => {
    renderTree(() => refused("os-permission-denied", "EACCES"));

    expect(await screen.findByText("The system refused this folder")).toBeDefined();
    expect(screen.queryByText("This agent may not read this folder")).toBeNull();
  });

  it("explains an agent permission refusal", async () => {
    renderTree(() => refused("agent-permission-denied", "denied by permission rules"));

    expect(await screen.findByText("This agent may not read this folder")).toBeDefined();
    expect(screen.queryByText("The system refused this folder")).toBeNull();
  });

  it("explains a truncated folder", async () => {
    renderTree(() =>
      reading([["first.ts", "file"]], { moreDepth: false, truncated: true, total: 5000 }),
    );

    expect(await screen.findByText("Only part of this folder is shown")).toBeDefined();
    expect(await screen.findByTestId("files-row-first.ts")).toBeDefined();
  });

  it("offers a retry only for a failure, and the retry reads again", async () => {
    let attempt = 0;
    renderTree(() => {
      attempt += 1;
      return attempt === 1
        ? refused("failed", "the link dropped")
        : reading([["index.ts", "file"]]);
    });

    expect(await screen.findByText("This folder could not be read")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByTestId("files-row-index.ts")).toBeDefined();
    expect(screen.queryByText("This folder could not be read")).toBeNull();
  });

  it("does not offer a retry for a permission refusal", async () => {
    renderTree(() => refused("os-permission-denied"));

    await screen.findByText("The system refused this folder");

    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });
});

/* Sources ------------------------------------------------------------------ */

describe("source switching", () => {
  it("reads the other source and replaces the rows", async () => {
    const { store } = renderTree(() => reading([["project.ts", "file"]]), {
      memoryAnswer: () => reading([["memory.md", "file"]]),
    });

    await screen.findByTestId("files-row-project.ts");
    await userEvent.click(screen.getByTestId("files-source-memory"));

    expect(await screen.findByTestId("files-row-memory.md")).toBeDefined();
    expect(screen.queryByTestId("files-row-project.ts")).toBeNull();
    expect(store.getSnapshot().source).toBe("memory");
  });

  it("shows the unavailable state when a source is not wired", async () => {
    renderTree(() => reading([["project.ts", "file"]]));

    await userEvent.click(screen.getByTestId("files-source-memory"));

    expect(await screen.findByText("This source is not connected")).toBeDefined();
  });
});

/* Shared state ------------------------------------------------------------- */

describe("two surfaces, one store", () => {
  it("draws the expansion made in the other instance without reading again", async () => {
    const { project } = renderTree(
      (path) => (path === "" ? reading([["src", "dir"]]) : reading([["index.ts", "file"]])),
      { secondView: true },
    );

    const buttons = await screen.findAllByTestId("files-row-button-src");
    await userEvent.click(buttons[0] as HTMLElement);

    expect(await screen.findAllByTestId("files-row-src/index.ts")).toHaveLength(2);
    expect(project.calls).toEqual(["", "src"]);
  });

  it("draws the selection a reveal made", async () => {
    const { store } = renderTree((path) =>
      path === ""
        ? reading([["src", "dir"]])
        : path === "src"
          ? reading([["page", "dir"]])
          : reading([["files", "dir"]]),
    );

    await screen.findByTestId("files-row-src");
    await act(async () => {
      await store.revealPath("src/page/files");
    });

    expect(await screen.findByTestId("files-row-src/page/files")).toBeDefined();
    expect(screen.getByTestId("files-row-src/page/files").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("files-row-src/page/files").getAttribute("aria-level")).toBe("3");
  });
});

/* Density ------------------------------------------------------------------ */

describe("density", () => {
  it("draws the same rows at either density and only the class differs", async () => {
    renderTree(() => reading([["src", "dir"]]), { density: "compact" });

    const tree = await screen.findByTestId("files-tree");
    expect(tree.className).toContain("hz-files-compact");
    expect(await screen.findByTestId("files-row-src")).toBeDefined();
  });

  it("uses the comfortable density and this module's copy by default", async () => {
    renderTree(() => reading([["src", "dir"]]));

    const tree = await screen.findByTestId("files-tree");
    expect(tree.className).toContain("hz-files-comfortable");
    expect(screen.getByText("Project")).toBeDefined();
    expect(screen.getByText("Memory")).toBeDefined();
  });

  it("draws the partly unreadable notice at the compact density", async () => {
    renderTree(() => reading([], { moreDepth: false, holding: { kind: "unreadable", known: 2 } }), {
      density: "compact",
    });

    const tree = await screen.findByTestId("files-tree");
    expect(tree.className).toContain("hz-files-compact");
    expect(await screen.findByText("Part of this folder could not be read")).toBeDefined();
    expect(screen.getByText(/The folder reports 2 entries/)).toBeDefined();
  });

  it("draws the partly unreadable notice at the comfortable density", async () => {
    renderTree(() => reading([], { moreDepth: false, holding: { kind: "unreadable", known: 2 } }), {
      density: "comfortable",
    });

    const tree = await screen.findByTestId("files-tree");
    expect(tree.className).toContain("hz-files-comfortable");
    expect(await screen.findByText("Part of this folder could not be read")).toBeDefined();
    expect(screen.getByText(/The folder reports 2 entries/)).toBeDefined();
  });
});

/* Translator --------------------------------------------------------------- */

describe("injected copy", () => {
  it("draws the host's sentences instead of the defaults", async () => {
    const project = makeSource(() => reading([]));
    const store = createFilesTreeStore({ sources: { project: project.source } });

    render(
      <FilesTreeView
        store={store}
        translate={createFilesTranslator({ "page.files.emptyTitle": "Nothing here" })}
      />,
    );

    expect(await screen.findByText("Nothing here")).toBeDefined();
    expect(screen.queryByText("This folder is empty")).toBeNull();
  });
});

/* Root reads --------------------------------------------------------------- */

describe("root", () => {
  it("keeps exactly one root read across a re-render", async () => {
    const project = makeSource(() => reading([["src", "dir"]]));
    const store = createFilesTreeStore({ sources: { project: project.source } });
    const { rerender } = render(<FilesTreeView store={store} />);

    await screen.findByTestId("files-row-src");
    rerender(<FilesTreeView store={store} density="compact" />);
    await screen.findByTestId("files-row-src");

    expect(project.calls).toEqual([""]);
    expect(store.getSnapshot().nodes[FILES_TREE_ROOT]).toMatchObject({ kind: "ready" });
  });
});
