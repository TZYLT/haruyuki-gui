/**
 * Tests for the shared file tree store.
 *
 * The store is the only stateful piece of the tree, so its contract is asserted
 * here rather than through the view: which level a call reads, when, what a late
 * answer may overwrite, and which notice a directory state explains. The copy
 * module is exercised on the same four states, because "the reader is told why"
 * is part of the store's contract even though the words live one file away.
 */

import { describe, expect, it } from "vitest";

import { DEFAULT_FILES_COPY, fillFilesCopy, filesNoticeCopyOf } from "./copy.js";
import {
  createFilesTreeStore,
  FILES_TREE_ROOT,
  filesAncestorPathsOf,
  filesLeafNameOf,
  filesNodeNoticeOf,
  filesNodeOf,
  filesParentPathOf,
  isFilesPathExpanded,
  normalizeFilesTreePath,
  type FilesSourceId,
  type FilesTreeFailureKind,
  type FilesTreeLoad,
  type FilesTreeReading,
  type FilesTreeSource,
  type FilesTreeStore,
} from "./store.js";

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

/** One source that records every level it was asked for and answers by path. */
function makeSource(
  answer: (path: string) => FilesTreeLoad | Promise<FilesTreeLoad> = () => reading([]),
): {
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

function storeOver(project: FilesTreeSource, memory?: FilesTreeSource): FilesTreeStore {
  return createFilesTreeStore({
    sources: memory === undefined ? { project } : { project, memory },
  });
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolveIt) => {
    resolve = resolveIt;
  });
  return { promise, resolve };
}

/** Let every pending promise chain settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/* Paths -------------------------------------------------------------------- */

describe("normalizeFilesTreePath", () => {
  it("accepts root-relative names and folds separators and dot segments", () => {
    expect(normalizeFilesTreePath("src")).toBe("src");
    expect(normalizeFilesTreePath("src/page/files")).toBe("src/page/files");
    expect(normalizeFilesTreePath("src\\page\\files")).toBe("src/page/files");
    expect(normalizeFilesTreePath("./src//page/")).toBe("src/page");
    expect(normalizeFilesTreePath("  src/page  ")).toBe("src/page");
  });

  it("refuses the root itself, absolute paths, drive letters and escapes", () => {
    expect(normalizeFilesTreePath("")).toBeNull();
    expect(normalizeFilesTreePath("   ")).toBeNull();
    expect(normalizeFilesTreePath("/src")).toBeNull();
    expect(normalizeFilesTreePath("C:/project/src")).toBeNull();
    expect(normalizeFilesTreePath("src/../elsewhere")).toBeNull();
    expect(normalizeFilesTreePath("..")).toBeNull();
  });
});

describe("path helpers", () => {
  it("lists proper ancestors root first", () => {
    expect(filesAncestorPathsOf("a")).toEqual([""]);
    expect(filesAncestorPathsOf("a/b")).toEqual(["", "a"]);
    expect(filesAncestorPathsOf("a/b/c")).toEqual(["", "a", "a/b"]);
  });

  it("names the parent and the leaf", () => {
    expect(filesParentPathOf("a")).toBe("");
    expect(filesParentPathOf("a/b")).toBe("a");
    expect(filesLeafNameOf("a")).toBe("a");
    expect(filesLeafNameOf("a/b")).toBe("b");
  });
});

/* Loading ------------------------------------------------------------------ */

describe("loading a level", () => {
  it("reads the root once and keeps the snapshot stable afterwards", async () => {
    const project = makeSource(() => reading([["src", "dir"]]));
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);

    expect(project.calls).toEqual([""]);
    expect(filesNodeOf(store.getSnapshot(), "")).toMatchObject({
      kind: "ready",
      entries: [{ path: "src", type: "dir" }],
    });

    const settled = store.getSnapshot();
    await store.load(FILES_TREE_ROOT);
    expect(project.calls).toEqual([""]);
    expect(store.getSnapshot()).toBe(settled);
  });

  it("reads a folder only when it is expanded", async () => {
    const project = makeSource((path) =>
      path === "" ? reading([["src", "dir"]]) : reading([["index.ts", "file"]]),
    );
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);
    expect(project.calls).toEqual([""]);

    await store.expand("src");

    expect(project.calls).toEqual(["", "src"]);
    expect(isFilesPathExpanded(store.getSnapshot(), "src")).toBe(true);
    expect(filesNodeOf(store.getSnapshot(), "src")).toMatchObject({
      kind: "ready",
      entries: [{ path: "index.ts", type: "file" }],
    });
  });

  it("opens and closes a folder through toggle, and keeps the root open", async () => {
    const project = makeSource((path) =>
      path === "" ? reading([["src", "dir"]]) : reading([["index.ts", "file"]]),
    );
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);
    await store.toggle("src");
    expect(isFilesPathExpanded(store.getSnapshot(), "src")).toBe(true);

    await store.toggle("src");
    expect(isFilesPathExpanded(store.getSnapshot(), "src")).toBe(false);

    store.collapse(FILES_TREE_ROOT);
    expect(isFilesPathExpanded(store.getSnapshot(), FILES_TREE_ROOT)).toBe(true);
    expect(project.calls).toEqual(["", "src"]);
  });

  it("does not open a folder whose read failed", async () => {
    const project = makeSource((path) =>
      path === "" ? reading([["locked", "dir"]]) : refused("os-permission-denied", "EACCES"),
    );
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);
    await store.expand("locked");

    expect(isFilesPathExpanded(store.getSnapshot(), "locked")).toBe(false);
    expect(filesNodeOf(store.getSnapshot(), "locked")).toEqual({
      kind: "permission-denied",
      scope: "os",
      message: "EACCES",
    });
  });

  it("answers an unwired source with its own state instead of reading", async () => {
    const store = createFilesTreeStore({
      sources: {},
      initialSource: "memory",
    });

    await store.load(FILES_TREE_ROOT);

    expect(filesNodeOf(store.getSnapshot(), "")).toEqual({ kind: "unavailable" });
  });

  it("folds a throwing source into a retryable failure", async () => {
    const project = makeSource(() => {
      throw new Error("socket closed");
    });
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);

    expect(filesNodeOf(store.getSnapshot(), "")).toEqual({ kind: "failed", message: null });
  });

  it("retries a failed folder and drops the answer still in flight for it", async () => {
    const first = deferred<FilesTreeLoad>();
    let attempt = 0;
    const project = makeSource(() => {
      attempt += 1;
      return attempt === 1 ? first.promise : reading([["index.ts", "file"]]);
    });
    const store = storeOver(project.source);

    void store.load(FILES_TREE_ROOT);
    await flush();
    expect(filesNodeOf(store.getSnapshot(), "")).toEqual({ kind: "loading" });

    await store.retry(FILES_TREE_ROOT);
    expect(filesNodeOf(store.getSnapshot(), "")).toMatchObject({ kind: "ready" });

    first.resolve(reading([["stale.ts", "file"]]));
    await flush();
    expect(filesNodeOf(store.getSnapshot(), "")).toMatchObject({
      kind: "ready",
      entries: [{ path: "index.ts", type: "file" }],
    });
  });
});

/* Selection and reveal ----------------------------------------------------- */

describe("selection", () => {
  it("selects a path and reports it in the snapshot", () => {
    const store = storeOver(makeSource().source);

    store.select("src/index.ts");
    expect(store.getSnapshot().selected).toBe("src/index.ts");

    store.select(null);
    expect(store.getSnapshot().selected).toBeNull();
  });
});

describe("revealPath", () => {
  const tree = (path: string): FilesTreeLoad =>
    path === ""
      ? reading([
          ["src", "dir"],
          ["docs", "dir"],
          ["README.md", "file"],
        ])
      : path === "src"
        ? reading([
            ["index.ts", "file"],
            ["page", "dir"],
          ])
        : reading([["files", "dir"]]);

  it("opens every ancestor and selects the target", async () => {
    const project = makeSource(tree);
    const store = storeOver(project.source);

    const result = await store.revealPath("src/page/files");

    expect(result).toEqual({ kind: "revealed", path: "src/page/files" });
    expect(project.calls).toEqual(["", "src", "src/page"]);
    expect(store.getSnapshot().expanded).toEqual(["", "src", "src/page"]);
    expect(store.getSnapshot().selected).toBe("src/page/files");
  });

  it("folds a backslash path before revealing", async () => {
    const project = makeSource(tree);
    const store = storeOver(project.source);

    expect(await store.revealPath("src\\page\\files")).toEqual({
      kind: "revealed",
      path: "src/page/files",
    });
  });

  it("waits for a read already in flight instead of reporting a failure", async () => {
    const root = deferred<FilesTreeLoad>();
    const project = makeSource((path) =>
      path === "" ? root.promise : reading([["index.ts", "file"]]),
    );
    const store = storeOver(project.source);

    const reveal = store.revealPath("src/index.ts");
    root.resolve(reading([["src", "dir"]]));

    expect(await reveal).toEqual({ kind: "revealed", path: "src/index.ts" });
    expect(project.calls).toEqual(["", "src"]);
  });

  it("refuses a path that does not name a row in the tree", async () => {
    const store = storeOver(makeSource(tree).source);

    expect(await store.revealPath("../escape")).toEqual({ kind: "invalid", path: "../escape" });
    expect(await store.revealPath("/absolute")).toEqual({ kind: "invalid", path: "/absolute" });
    expect(await store.revealPath("")).toEqual({ kind: "invalid", path: "" });
  });

  it("reports the ancestor a missing path stopped under", async () => {
    const store = storeOver(makeSource(tree).source);

    expect(await store.revealPath("src/gone/file.ts")).toEqual({
      kind: "missing",
      path: "src/gone/file.ts",
      at: "src",
    });
  });

  it("reports the ancestor when a segment that should be a folder is a file", async () => {
    const store = storeOver(makeSource(tree).source);

    expect(await store.revealPath("README.md/page")).toEqual({
      kind: "missing",
      path: "README.md/page",
      at: "",
    });
  });

  it("reports the ancestor that could not be read", async () => {
    const project = makeSource((path) =>
      path === "src"
        ? refused("agent-permission-denied", "denied by permission rules")
        : tree(path),
    );
    const store = storeOver(project.source);

    expect(await store.revealPath("src/index.ts")).toEqual({
      kind: "failed",
      path: "src/index.ts",
      at: "src",
      failure: { kind: "agent-permission-denied", message: "denied by permission rules" },
    });
  });
});

/* Sources ------------------------------------------------------------------ */

describe("source switching", () => {
  it("clears what the previous source read and loads the new root", async () => {
    const project = makeSource(() => reading([["project-file", "file"]]));
    const memory = makeSource(() => reading([["memory-file", "file"]]));
    const store = storeOver(project.source, memory.source);

    await store.load(FILES_TREE_ROOT);
    store.select("project-file");

    store.setSource("memory");
    expect(store.getSnapshot()).toMatchObject({
      source: "memory",
      selected: null,
      expanded: [""],
      nodes: { "": { kind: "idle" } },
    });

    await store.load(FILES_TREE_ROOT);

    expect(memory.calls).toEqual([""]);
    expect(filesNodeOf(store.getSnapshot(), "")).toMatchObject({
      entries: [{ path: "memory-file", type: "file" }],
    });
  });

  it("drops a read that was travelling when the source changed", async () => {
    const pending = deferred<FilesTreeLoad>();
    const project = makeSource(() => pending.promise);
    const memory = makeSource(() => reading([["memory-file", "file"]]));
    const store = storeOver(project.source, memory.source);

    void store.load(FILES_TREE_ROOT);
    await flush();

    store.setSource("memory");
    await store.load(FILES_TREE_ROOT);

    pending.resolve(reading([["project-file", "file"]]));
    await flush();

    expect(store.getSnapshot().source).toBe("memory");
    expect(filesNodeOf(store.getSnapshot(), "")).toMatchObject({
      kind: "ready",
      entries: [{ path: "memory-file", type: "file" }],
    });
  });

  it("ignores a switch to the source already drawn", async () => {
    const store = storeOver(makeSource().source);
    await store.load(FILES_TREE_ROOT);
    const settled = store.getSnapshot();

    store.setSource("project");

    expect(store.getSnapshot()).toBe(settled);
  });
});

/* Notices and copy --------------------------------------------------------- */

describe("notices", () => {
  it("explains an empty folder, a truncated folder and an unreadable one", () => {
    expect(filesNodeNoticeOf({ kind: "empty" })).toEqual({ kind: "empty" });
    expect(filesNodeNoticeOf({ kind: "unreadable", known: 3 })).toEqual({
      kind: "unreadable",
      known: 3,
    });
    expect(filesNodeNoticeOf({ kind: "unknown" })).toEqual({ kind: "unknown" });
    expect(
      filesNodeNoticeOf({
        kind: "ready",
        entries: [{ path: "a", type: "file" }],
        moreDepth: true,
        truncated: true,
        total: 5000,
      }),
    ).toEqual({ kind: "truncated", total: 5000 });
    expect(filesNodeNoticeOf({ kind: "failed", message: "boom" })).toEqual({ kind: "failed" });
    expect(filesNodeNoticeOf({ kind: "unavailable" })).toEqual({ kind: "unavailable" });
    expect(filesNodeNoticeOf({ kind: "loading" })).toEqual({ kind: "loading" });
    expect(filesNodeNoticeOf({ kind: "idle" })).toEqual({ kind: "none" });
  });

  it("keeps the two permission scopes apart", () => {
    expect(filesNodeNoticeOf({ kind: "permission-denied", scope: "os", message: null })).toEqual({
      kind: "permission-denied",
      scope: "os",
    });
    expect(filesNodeNoticeOf({ kind: "permission-denied", scope: "agent", message: null })).toEqual(
      { kind: "permission-denied", scope: "agent" },
    );
  });

  it("names every explanation state in copy", () => {
    expect(filesNoticeCopyOf({ kind: "empty" })).toEqual({
      title: "page.files.emptyTitle",
      description: "page.files.emptyBody",
      count: null,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "unreadable", known: 3 })).toEqual({
      title: "page.files.unreadableTitle",
      description: "page.files.unreadableBody",
      count: 3,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "unknown" })).toEqual({
      title: "page.files.unknownTitle",
      description: "page.files.unknownBody",
      count: null,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "permission-denied", scope: "os" })).toEqual({
      title: "page.files.osPermissionTitle",
      description: "page.files.osPermissionBody",
      count: null,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "permission-denied", scope: "agent" })).toEqual({
      title: "page.files.agentPermissionTitle",
      description: "page.files.agentPermissionBody",
      count: null,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "truncated", total: 5000 })).toEqual({
      title: "page.files.truncatedTitle",
      description: "page.files.truncatedBody",
      count: null,
      retry: false,
    });
    expect(filesNoticeCopyOf({ kind: "failed" })).toEqual({
      title: "page.files.failedTitle",
      description: "page.files.failedBody",
      count: null,
      retry: true,
    });
  });

  it("fills a stated count into the sentence instead of drawing the placeholder", () => {
    const copy = filesNoticeCopyOf({ kind: "unreadable", known: 3 });
    expect(copy).not.toBeNull();
    if (copy === null || copy.description === null || copy.count === null) {
      throw new Error("expected a sentence with a count");
    }

    expect(fillFilesCopy(DEFAULT_FILES_COPY[copy.description], { count: copy.count })).toBe(
      "The folder reports 3 entries, but the read returned none of them, so its contents are not shown here.",
    );
    // A sentence whose number the state does not carry keeps its placeholder, so a
    // missing value is visible as a template rather than as a hole in a sentence.
    expect(fillFilesCopy("{count} entries", {})).toBe("{count} entries");
  });

  it("does not claim a folder is empty when nothing confirmed it", () => {
    const unknown = filesNoticeCopyOf({ kind: "unknown" });
    expect(unknown).not.toBeNull();
    if (unknown === null) throw new Error("expected a notice");

    expect(DEFAULT_FILES_COPY[unknown.title]).not.toContain("empty");
    expect(DEFAULT_FILES_COPY[unknown.description ?? "page.files.emptyTitle"]).not.toContain(
      "holds no entries",
    );
  });

  it("draws no notice for a read that has nothing to explain", () => {
    expect(filesNoticeCopyOf({ kind: "none" })).toBeNull();
  });

  it("turns an empty answer into the empty state and a capped one into the truncated state", async () => {
    const empty = makeSource(() => reading([]));
    expect(nodeOf(await loadRoot(empty.source))).toEqual({ kind: "empty" });

    const truncated = makeSource(() =>
      reading([["a", "file"]], { moreDepth: false, truncated: true, total: 5000 }),
    );
    expect(nodeOf(await loadRoot(truncated.source))).toMatchObject({
      kind: "ready",
      truncated: true,
      total: 5000,
    });
  });
});

/* What an empty answer means ------------------------------------------------ */

describe("a level that listed no rows", () => {
  it("is empty only when the source asked the folder and it holds nothing", async () => {
    const source = makeSource(() => reading([], { moreDepth: false, holding: { kind: "empty" } }));

    expect(nodeOf(await loadRoot(source.source))).toEqual({ kind: "empty" });
  });

  it("records the count a partly unreadable folder reports", async () => {
    const source = makeSource(() =>
      reading([], { moreDepth: false, holding: { kind: "unreadable", known: 7 } }),
    );

    const store = await loadRoot(source.source);

    expect(nodeOf(store)).toEqual({ kind: "unreadable", known: 7 });
    expect(filesNodeNoticeOf(nodeOf(store))).toEqual({ kind: "unreadable", known: 7 });
  });

  it("keeps the emptiness unconfirmed when the source could not ask", async () => {
    const source = makeSource(() =>
      reading([], { moreDepth: false, holding: { kind: "unknown" } }),
    );

    expect(nodeOf(await loadRoot(source.source))).toEqual({ kind: "unknown" });
  });

  it("takes an answer that states no holding as the complete read it was", async () => {
    const source = makeSource(() => reading([], { moreDepth: false }));

    expect(nodeOf(await loadRoot(source.source))).toEqual({ kind: "empty" });
  });

  it("opens a folder that answered with no rows so its notice is drawn", async () => {
    const project = makeSource((path) =>
      path === ""
        ? reading([["src", "dir"]])
        : reading([], { moreDepth: false, holding: { kind: "unreadable", known: 2 } }),
    );
    const store = storeOver(project.source);

    await store.load(FILES_TREE_ROOT);
    await store.expand("src");

    expect(isFilesPathExpanded(store.getSnapshot(), "src")).toBe(true);
    expect(filesNodeOf(store.getSnapshot(), "src")).toEqual({ kind: "unreadable", known: 2 });
  });

  it("stops a reveal at a folder the read could not list", async () => {
    const project = makeSource((path) =>
      path === "src"
        ? reading([], { moreDepth: false, holding: { kind: "unreadable", known: 2 } })
        : reading([["src", "dir"]]),
    );
    const store = storeOver(project.source);

    expect(await store.revealPath("src/index.ts")).toEqual({
      kind: "failed",
      path: "src/index.ts",
      at: "src",
      failure: { kind: "failed", message: null },
    });
  });
});

/** A store whose root has been read, and that root's state. */
async function loadRoot(source: FilesTreeSource): Promise<FilesTreeStore> {
  const store = storeOver(source);
  await store.load(FILES_TREE_ROOT);
  return store;
}

function nodeOf(store: FilesTreeStore) {
  return filesNodeOf(store.getSnapshot(), "");
}
