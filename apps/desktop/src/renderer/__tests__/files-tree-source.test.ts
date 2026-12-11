// @vitest-environment jsdom
/**
 * The desktop adapter from the workspace data plane onto the shared file tree.
 *
 * The two vocabularies meet in this module, so the cases pin exactly what crosses
 * the seam: a depth-one read becomes one folder's rows, the truncation verdict
 * becomes the tree's two flags, and the core failure codes keep an operating
 * system refusal, an agent permission refusal and a missing path apart from every
 * other fault. The memory source is pinned the same way: a flat listing becomes a
 * tree, and a truncated listing is a truncated folder rather than a short one.
 *
 * The selection helper is covered too, because both surfaces decide "is this row a
 * file" from the parent folder's answer, and a wrong answer there would open the
 * page for a folder.
 */

import { describe, expect, it, vi } from "vitest";

import type {
  WorkspaceTreeFailureCode,
  WorkspaceTreeResult,
  WorkspaceTreeSettled,
} from "@haruyuki/core";
import { createFilesTreeStore, type FilesTreeLoad, type FilesTreeState } from "@haruyuki/ui";

import {
  createMemoryFilesTreeSource,
  createWorkspaceFilesTreeSource,
  filesAbsolutePath,
  filesMemoryRowsOf,
  filesTreeEntriesOf,
  filesTreeEntryTypeOf,
  filesTreeFailureOf,
  filesTreeLoadOf,
  filesTreeReadingOf,
} from "../files-tree-source.js";

/** @param entries rows as `[path, type]` pairs @returns decoded tree entries */
function treeEntries(
  ...entries: readonly (readonly [string, "file" | "dir"])[]
): readonly { readonly path: string; readonly type: "file" | "dir" }[] {
  return entries.map(([path, type]) => ({ path, type }));
}

/**
 * A settled project read at one depth.
 *
 * @param entries the decoded rows
 * @param truncation the verdict, defaulting to a complete read
 * @returns the value the injected port would answer
 */
function projectResult(
  entries: readonly { readonly path: string; readonly type: "file" | "dir" }[],
  truncation: WorkspaceTreeResult["truncation"]["kind"] = "none",
): WorkspaceTreeResult {
  return {
    tree: { root: "/workspace", entries, moreDepth: truncation === "depth" },
    truncation: { kind: truncation, returned: entries.length, cap: 5000, total: null },
    probed: false,
  };
}

/** @param value a settled success @returns the settled value */
function answered<T>(value: T): { readonly ok: true; readonly value: T } {
  return { ok: true, value };
}

describe("project rows", () => {
  it("keeps names without separators and takes the first segment of a deeper row", () => {
    expect(
      filesTreeEntriesOf(
        treeEntries(
          ["MEMORY.md", "file"],
          ["src/index.ts", "file"],
          ["node_modules", "dir"],
          ["", "file"],
        ),
      ),
    ).toEqual([
      { path: "MEMORY.md", type: "file" },
      { path: "src", type: "dir" },
      { path: "node_modules", type: "dir" },
    ]);
  });

  it("never draws a folder as a file when a deeper row names it", () => {
    expect(
      filesTreeEntriesOf(treeEntries(["src/index.ts", "file"], ["src/readme.md", "file"])),
    ).toEqual([{ path: "src", type: "dir" }]);
  });

  it("joins the absolute root and the root-relative folder", () => {
    expect(filesAbsolutePath("/workspace", "")).toBe("/workspace");
    expect(filesAbsolutePath("/workspace", "src/page")).toBe("/workspace/src/page");
    expect(filesAbsolutePath("D:\\\\workspace\\\\", "src")).toBe("D:\\\\workspace/src");
  });
});

describe("truncation", () => {
  it("turns a depth bound into the lazy-load flag and no truncation", () => {
    const reading = filesTreeReadingOf(projectResult(treeEntries(["src", "dir"]), "depth"));

    expect(reading.moreDepth).toBe(true);
    expect(reading.truncated).toBe(false);
  });

  it("turns the entry ceiling into a truncated folder that cannot be expanded further", () => {
    const reading = filesTreeReadingOf(projectResult(treeEntries(["a.md", "file"]), "entries"));

    expect(reading.moreDepth).toBe(false);
    expect(reading.truncated).toBe(true);
  });

  it("draws no notice for a complete read", () => {
    const reading = filesTreeReadingOf(projectResult(treeEntries(["a.md", "file"])));

    expect(reading.moreDepth).toBe(false);
    expect(reading.truncated).toBe(false);
    expect(reading.total).toBeNull();
  });
});

describe("failure codes", () => {
  it("keeps the operating system and the agent refusals apart", () => {
    expect(filesTreeFailureOf({ code: "os-permission-denied", message: "EACCES" })).toEqual({
      kind: "os-permission-denied",
      message: "EACCES",
    });
    expect(filesTreeFailureOf({ code: "agent-permission-denied", message: "denied" })).toEqual({
      kind: "agent-permission-denied",
      message: "denied",
    });
  });

  it("keeps a missing path its own state and folds every other fault into the generic one", () => {
    expect(filesTreeFailureOf({ code: "not-found", message: "gone" }).kind).toBe("not-found");
    const generic: WorkspaceTreeFailureCode[] = [
      "invalid-request",
      "refused",
      "unreadable-answer",
      "transport-failed",
    ];
    for (const code of generic) {
      expect(filesTreeFailureOf({ code, message: "x" }).kind).toBe("failed");
    }
  });
});

describe("source over the injected read", () => {
  it("asks for one level under the absolute folder the tree names", async () => {
    const read = vi.fn(async (request: { path: string; depth?: number }) =>
      answered(projectResult(treeEntries(["index.ts", "file"]))),
    );
    const source = createWorkspaceFilesTreeSource({ root: "/workspace", read });

    const load = await source.readChildren({ path: "src/page" });

    expect(read).toHaveBeenCalledWith({ path: "/workspace/src/page", depth: 1 });
    expect(load.ok && load.reading.entries).toEqual([{ path: "index.ts", type: "file" }]);
  });

  it("folds a read that throws into the generic failure instead of rejecting", async () => {
    const source = createWorkspaceFilesTreeSource({
      root: "/workspace",
      read: async () => {
        throw new Error("boom");
      },
    });

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: false,
      failure: { kind: "failed", message: null },
    });
  });

  it("answers a failed read with the classified failure", async () => {
    const settled: WorkspaceTreeSettled<WorkspaceTreeResult> = {
      ok: false,
      failure: { code: "os-permission-denied", message: "EACCES" },
    };
    const source = createWorkspaceFilesTreeSource({
      root: "/workspace",
      read: async () => settled,
    });

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: false,
      failure: { kind: "os-permission-denied", message: "EACCES" },
    });
  });

  it("maps one settled success without losing the reading's flags", () => {
    const load: FilesTreeLoad = filesTreeLoadOf(answered(projectResult([], "depth")));

    expect(load.ok).toBe(true);
    if (load.ok)
      expect(load.reading).toEqual({
        entries: [],
        moreDepth: true,
        truncated: false,
        total: null,
      });
  });
});

describe("memory rows", () => {
  const entries = [
    { path: "MEMORY.md", kind: "markdown" },
    { path: "notes/today.md", kind: "markdown" },
    { path: "notes/archive/old.md", kind: "markdown" },
    { path: "images/diagram.png", kind: "image" },
  ];

  it("turns a flat listing into the root's direct children, folders first", () => {
    expect(filesMemoryRowsOf(entries, "")).toEqual([
      { path: "images", type: "dir" },
      { path: "notes", type: "dir" },
      { path: "MEMORY.md", type: "file" },
    ]);
  });

  it("draws one folder's children from the whole listing", () => {
    expect(filesMemoryRowsOf(entries, "notes")).toEqual([
      { path: "archive", type: "dir" },
      { path: "today.md", type: "file" },
    ]);
  });

  it("draws nothing for a folder the listing does not contain", () => {
    expect(filesMemoryRowsOf(entries, "missing")).toEqual([]);
  });
});

describe("memory source", () => {
  it("answers one level and reports a truncated listing as a truncated folder", async () => {
    const source = createMemoryFilesTreeSource(async () =>
      answered({
        entries: [{ path: "MEMORY.md", kind: "markdown" }],
        truncated: true,
        total: 9000,
      }),
    );

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: true,
      reading: {
        entries: [{ path: "MEMORY.md", type: "file" }],
        moreDepth: false,
        truncated: true,
        total: 9000,
      },
    });
  });

  it("keeps the memory route's permission refusal as an agent refusal", async () => {
    const source = createMemoryFilesTreeSource(async () => ({
      ok: false as const,
      failure: { code: "permission-denied", message: "memfs is off" },
    }));

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: false,
      failure: { kind: "agent-permission-denied", message: "memfs is off" },
    });
  });

  it("draws an unmounted memory route as not connected rather than as a failed read", async () => {
    const source = createMemoryFilesTreeSource(async () => ({
      ok: false as const,
      failure: { code: "unsupported", message: null },
    }));

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: false,
      failure: { kind: "unavailable", message: null },
    });
  });

  it("folds a listing that throws into the generic failure", async () => {
    const source = createMemoryFilesTreeSource(async () => {
      throw new Error("boom");
    });

    expect(await source.readChildren({ path: "" })).toEqual({
      ok: false,
      failure: { kind: "failed", message: null },
    });
  });
});

describe("selected row kind", () => {
  /** A store over one literal folder with one folder and one file. */
  function loadedStore(): Promise<FilesTreeState> {
    const store = createFilesTreeStore({
      sources: {
        project: {
          readChildren: async ({ path }) => {
            const levels: Record<string, FilesTreeLoad> = {
              "": {
                ok: true,
                reading: {
                  entries: treeEntries(["src", "dir"], ["README.md", "file"]),
                  moreDepth: true,
                  truncated: false,
                  total: null,
                },
              },
              src: {
                ok: true,
                reading: {
                  entries: treeEntries(["index.ts", "file"]),
                  moreDepth: false,
                  truncated: false,
                  total: null,
                },
              },
            };
            return (
              levels[path] ?? {
                ok: true,
                reading: { entries: [], moreDepth: false, truncated: false, total: null },
              }
            );
          },
        },
      },
    });

    return store.revealPath("src/index.ts").then(() => store.getSnapshot());
  }

  it("reads a file's kind from its parent folder", async () => {
    const state = await loadedStore();

    expect(filesTreeEntryTypeOf(state, "src/index.ts")).toBe("file");
    expect(filesTreeEntryTypeOf(state, "src")).toBe("dir");
  });

  it("answers null for a path no answered folder contains", async () => {
    const state = await loadedStore();

    expect(filesTreeEntryTypeOf(state, "nowhere/x.ts")).toBeNull();
    expect(filesTreeEntryTypeOf(state, null)).toBeNull();
  });
});
