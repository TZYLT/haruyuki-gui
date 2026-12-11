/**
 * Tests for the workspace tree data plane.
 *
 * The decoder, the refusal classifier and the truncation classifier are pure, so
 * they are exercised directly. The two actions are exercised through one injected
 * sender that records every command, which is how "nothing was sent" is asserted
 * as a fact rather than inferred from an error code.
 */

import { describe, expect, it } from "vitest";

import type { CommandRequest, CommandResult } from "./types.js";
import {
  WORKSPACE_TREE_ENTRY_CAP,
  WORKSPACE_TREE_MAX_DEPTH,
  WORKSPACE_TREE_PROBE_THRESHOLD,
  buildWorkspaceFileBody,
  buildWorkspaceListProbeBody,
  buildWorkspaceTreeBody,
  classifyWorkspaceRefusal,
  classifyWorkspaceTreeTruncation,
  countRootChildren,
  createWorkspaceTreeActions,
  decodeWorkspaceFile,
  decodeWorkspaceList,
  decodeWorkspaceTree,
  readWorkspaceDepth,
  readWorkspacePath,
  type WorkspaceListReading,
  type WorkspaceTreeEntry,
  type WorkspaceTreeReading,
} from "./workspace-tree.js";

/** A sender that records every request and answers from one function. */
function makeSender(
  answer: (request: CommandRequest) => CommandResult | Promise<CommandResult> = () => success({}),
): {
  readonly calls: CommandRequest[];
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
} {
  const calls: CommandRequest[] = [];
  return {
    calls,
    send: async (request) => {
      calls.push(request);
      return answer(request);
    },
  };
}

function success(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

function refusal(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

function reply(overrides: Record<string, unknown>, root = "C:/project"): Record<string, unknown> {
  return { path: root, entries: [], has_more_depth: false, ...overrides };
}

function entry(path: string, type: "file" | "dir" = "file"): WorkspaceTreeEntry {
  return { path, type };
}

function reading(
  entries: readonly WorkspaceTreeEntry[],
  moreDepth: boolean,
  root = "C:/project",
): WorkspaceTreeReading {
  return { root, entries, moreDepth };
}

function listing(total: number | null, folders: readonly string[] = []): WorkspaceListReading {
  return { path: "C:/project", folders, files: [], hasMore: false, total };
}

/* Decoding ----------------------------------------------------------------- */

describe("decodeWorkspaceTree", () => {
  it("reads a well-formed subtree", () => {
    const decoded = decodeWorkspaceTree(
      reply({
        entries: [
          { path: "src", type: "dir" },
          { path: "README.md", type: "file" },
        ],
      }),
    );

    expect(decoded).toEqual({
      kind: "value",
      value: {
        root: "C:/project",
        entries: [
          { path: "src", type: "dir" },
          { path: "README.md", type: "file" },
        ],
        moreDepth: false,
      },
    });
  });

  it("keeps the engine's refusal sentence and reads it before any member", () => {
    const decoded = decodeWorkspaceTree({
      success: false,
      error: "EACCES: permission denied, scandir 'C:/project'",
    });

    expect(decoded).toEqual({
      kind: "refused",
      message: "EACCES: permission denied, scandir 'C:/project'",
    });
  });

  it("treats an expired or failed frame as a refusal even when it carries empty entries", () => {
    const decoded = decodeWorkspaceTree({ entries: [], has_more_depth: false, error: "refused" });

    expect(decoded.kind).toBe("refused");
  });

  it("names the member that could not be read", () => {
    expect(decodeWorkspaceTree(null)).toEqual({ kind: "unreadable", problem: "payload" });
    expect(decodeWorkspaceTree(reply({ entries: [{ path: "", type: "file" }] }))).toEqual({
      kind: "unreadable",
      problem: "path",
    });
    expect(decodeWorkspaceTree(reply({ entries: [{ path: "a", type: "link" }] }))).toEqual({
      kind: "unreadable",
      problem: "entry",
    });
    expect(decodeWorkspaceTree(reply({ has_more_depth: undefined }))).toEqual({
      kind: "unreadable",
      problem: "flag",
    });
  });
});

describe("decodeWorkspaceList", () => {
  it("reads a probe page, treating an absent files list as empty", () => {
    const decoded = decodeWorkspaceList({
      path: "C:/project",
      folders: ["src", "test"],
      hasMore: true,
      total: 9,
    });

    expect(decoded).toEqual({
      kind: "value",
      value: {
        path: "C:/project",
        folders: ["src", "test"],
        files: [],
        hasMore: true,
        total: 9,
      },
    });
  });

  it("keeps an absent total absent rather than inventing a count", () => {
    const decoded = decodeWorkspaceList({
      path: "C:/project",
      folders: [],
      hasMore: false,
    });

    expect(decoded.kind).toBe("value");
    if (decoded.kind !== "value") return;
    expect(decoded.value.total).toBeNull();
  });

  it("refuses a negative total and a non-boolean hasMore", () => {
    expect(decodeWorkspaceList({ path: "C:/p", folders: [], hasMore: false, total: -1 }).kind).toBe(
      "unreadable",
    );
    expect(decodeWorkspaceList({ path: "C:/p", folders: [1], hasMore: false })).toEqual({
      kind: "unreadable",
      problem: "entry",
    });
    expect(decodeWorkspaceList({ path: "C:/p", folders: [], hasMore: "no" })).toEqual({
      kind: "unreadable",
      problem: "flag",
    });
  });
});

describe("decodeWorkspaceFile", () => {
  it("reads text and base64 answers", () => {
    expect(
      decodeWorkspaceFile({ path: "C:/project/a.md", content: "hello", encoding: "utf8" }),
    ).toEqual({
      kind: "value",
      value: { path: "C:/project/a.md", content: "hello", encoding: "utf8" },
    });
    expect(
      decodeWorkspaceFile({ path: "C:/project/a.bin", content: "AAEC", encoding: "base64" }),
    ).toEqual({
      kind: "value",
      value: { path: "C:/project/a.bin", content: "AAEC", encoding: "base64" },
    });
  });

  it("reports a null content under a successful envelope as unreadable, not empty", () => {
    expect(decodeWorkspaceFile({ path: "C:/a", content: null, encoding: "utf8" })).toEqual({
      kind: "unreadable",
      problem: "content",
    });
  });

  it("classifies an unreadable file's refusal", () => {
    const decoded = decodeWorkspaceFile({
      success: false,
      error: "EPERM: operation not permitted",
    });

    expect(decoded).toEqual({ kind: "refused", message: "EPERM: operation not permitted" });
  });
});

/* Refusal classification --------------------------------------------------- */

describe("classifyWorkspaceRefusal", () => {
  it("separates an agent permission rule from an operating-system refusal", () => {
    expect(classifyWorkspaceRefusal("Error: request to call tool denied. User reason: no")).toBe(
      "agent-permission-denied",
    );
    expect(classifyWorkspaceRefusal("Tool read is denied by permission rules")).toBe(
      "agent-permission-denied",
    );
    expect(
      classifyWorkspaceRefusal("Tool write needs approval, which a script cannot request"),
    ).toBe("agent-permission-denied");
    expect(classifyWorkspaceRefusal("EACCES: permission denied, scandir 'C:/root'")).toBe(
      "os-permission-denied",
    );
    expect(classifyWorkspaceRefusal("EPERM: operation not permitted")).toBe("os-permission-denied");
    expect(classifyWorkspaceRefusal("Access is denied")).toBe("os-permission-denied");
  });

  it("names a missing directory and falls back to a plain refusal", () => {
    expect(classifyWorkspaceRefusal("ENOENT: no such file or directory")).toBe("not-found");
    expect(classifyWorkspaceRefusal("Directory not found: C:/gone")).toBe("not-found");
    expect(classifyWorkspaceRefusal("the listener is shutting down")).toBe("refused");
  });
});

/* Request construction ----------------------------------------------------- */

describe("readWorkspacePath", () => {
  it("accepts the three absolute shapes the engine resolves", () => {
    expect(readWorkspacePath("/home/me/project")).toEqual({ kind: "ok", path: "/home/me/project" });
    expect(readWorkspacePath("C:\\project")).toEqual({ kind: "ok", path: "C:\\project" });
    expect(readWorkspacePath("\\\\server\\share")).toEqual({
      kind: "ok",
      path: "\\\\server\\share",
    });
  });

  it("refuses an empty, an oversized and a relative path", () => {
    expect(readWorkspacePath("   ")).toEqual({ kind: "problem", problem: "empty" });
    expect(readWorkspacePath(undefined)).toEqual({ kind: "problem", problem: "empty" });
    expect(readWorkspacePath(`C:/${"a".repeat(5000)}`)).toEqual({
      kind: "problem",
      problem: "too-long",
    });
    expect(readWorkspacePath("project/src")).toEqual({ kind: "problem", problem: "not-absolute" });
  });
});

describe("readWorkspaceDepth", () => {
  it("accepts integers from zero through the ceiling", () => {
    expect(readWorkspaceDepth(0)).toBe(0);
    expect(readWorkspaceDepth(WORKSPACE_TREE_MAX_DEPTH)).toBe(WORKSPACE_TREE_MAX_DEPTH);
  });

  it("refuses a fractional, negative or deeper value", () => {
    expect(readWorkspaceDepth(1.5)).toBeNull();
    expect(readWorkspaceDepth(-1)).toBeNull();
    expect(readWorkspaceDepth(WORKSPACE_TREE_MAX_DEPTH + 1)).toBeNull();
    expect(readWorkspaceDepth(undefined)).toBeNull();
  });
});

describe("body builders", () => {
  it("applies the default depth and refuses a stated depth outside the bound", () => {
    expect(buildWorkspaceTreeBody({ path: "/home/me/p" })).toEqual({
      ok: true,
      body: { path: "/home/me/p", depth: 2 },
    });
    expect(buildWorkspaceTreeBody({ path: "/home/me/p", depth: 3 })).toEqual({
      ok: true,
      body: { path: "/home/me/p", depth: 3 },
    });
    expect(buildWorkspaceTreeBody({ path: "/home/me/p", depth: 99 })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
  });

  it("states the path problem rather than sending a relative path", () => {
    expect(buildWorkspaceTreeBody({ path: "src" })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
  });

  it("asks the probe for files and one page, so the count covers both kinds", () => {
    expect(buildWorkspaceListProbeBody("C:/project")).toEqual({
      ok: true,
      body: { path: "C:/project", include_files: true, limit: 1, offset: 0 },
    });
  });

  it("passes an encoding only when the caller stated one", () => {
    expect(buildWorkspaceFileBody({ path: "C:/project/a.md" })).toEqual({
      ok: true,
      body: { path: "C:/project/a.md" },
    });
    expect(buildWorkspaceFileBody({ path: "C:/project/a.bin", encoding: "base64" })).toEqual({
      ok: true,
      body: { path: "C:/project/a.bin", encoding: "base64" },
    });
  });
});

/* Truncation --------------------------------------------------------------- */

describe("classifyWorkspaceTreeTruncation", () => {
  it("reports a complete read as no truncation", () => {
    const verdict = classifyWorkspaceTreeTruncation(reading([entry("a"), entry("b")], false), null);

    expect(verdict).toEqual({
      kind: "none",
      returned: 2,
      cap: WORKSPACE_TREE_ENTRY_CAP,
      total: null,
    });
  });

  it("reports a depth bound as the normal lazy-load case", () => {
    const verdict = classifyWorkspaceTreeTruncation(reading([entry("src", "dir")], true), null);

    expect(verdict.kind).toBe("depth");
  });

  it("reports the engine ceiling from the returned count alone", () => {
    const entries = Array.from({ length: WORKSPACE_TREE_ENTRY_CAP }, (_, index) =>
      entry(`src/f${String(index)}.ts`),
    );
    const verdict = classifyWorkspaceTreeTruncation(reading(entries, true), null);

    expect(verdict.kind).toBe("entries");
    expect(verdict.returned).toBe(WORKSPACE_TREE_ENTRY_CAP);
  });

  it("reports the ceiling when the probe counts more root children than were returned", () => {
    const tree = reading([entry("src", "dir"), entry("docs", "dir")], true);
    const verdict = classifyWorkspaceTreeTruncation(tree, listing(9, ["src", "docs"]));

    expect(verdict).toMatchObject({ kind: "entries", total: 9 });
  });

  it("keeps a depth verdict when the probe agrees every root child was returned", () => {
    const tree = reading([entry("src", "dir"), entry("docs", "dir")], true);
    const verdict = classifyWorkspaceTreeTruncation(tree, listing(2, ["src", "docs"]));

    expect(verdict.kind).toBe("depth");
  });

  it("keeps the depth verdict when the probe reported no total", () => {
    const tree = reading([entry("src", "dir")], true);
    const verdict = classifyWorkspaceTreeTruncation(tree, listing(null, ["src"]));

    expect(verdict.kind).toBe("depth");
    expect(verdict.total).toBeNull();
  });

  it("counts only root rows as root children", () => {
    expect(countRootChildren([entry("src", "dir"), entry("src/index.ts"), entry("a")])).toBe(2);
  });
});

/* Actions ------------------------------------------------------------------ */

describe("createWorkspaceTreeActions.readTree", () => {
  it("sends nothing when the request cannot be stated", async () => {
    const sender = makeSender();
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "relative/path" });

    expect(settled).toMatchObject({ ok: false, failure: { code: "invalid-request" } });
    expect(sender.calls).toHaveLength(0);
  });

  it("answers a small read with the tree and no probe command", async () => {
    const sender = makeSender(() => success(reply({ entries: [{ path: "src", type: "dir" }] })));
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project", depth: 1 });

    expect(settled).toMatchObject({
      ok: true,
      value: {
        tree: { root: "C:/project", entries: [{ path: "src", type: "dir" }], moreDepth: false },
        truncation: { kind: "none" },
        probed: false,
      },
    });
    expect(sender.calls).toHaveLength(1);
    expect(sender.calls[0]?.capability).toBe("workspace.tree");
    expect(sender.calls[0]?.body).toEqual({ path: "C:/project", depth: 1 });
  });

  it("probes the root once a depth-flagged read is large enough to need it", async () => {
    const entries = Array.from({ length: WORKSPACE_TREE_PROBE_THRESHOLD }, (_, index) =>
      entry(`src/f${String(index)}.ts`),
    );
    const sender = makeSender((request) =>
      request.capability === "workspace.tree"
        ? success(reply({ entries, has_more_depth: true }))
        : success({ path: "C:/project", folders: ["src"], hasMore: true, total: 5000 }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project", depth: 2 });

    expect(settled).toMatchObject({ ok: true, value: { probed: true } });
    expect(sender.calls.map((call) => call.capability)).toEqual([
      "workspace.tree",
      "workspace.list",
    ]);
    expect(sender.calls[1]?.body).toEqual({
      path: "C:/project",
      include_files: true,
      limit: 1,
      offset: 0,
    });
    if (!settled.ok) return;
    expect(settled.value.truncation).toMatchObject({ kind: "entries", total: 5000 });
  });

  it("answers a depth verdict when the probe proves the root was walked whole", async () => {
    const entries = Array.from({ length: WORKSPACE_TREE_PROBE_THRESHOLD }, (_, index) =>
      entry(index === 0 ? "src" : `src/f${String(index)}.ts`, index === 0 ? "dir" : "file"),
    );
    const sender = makeSender((request) =>
      request.capability === "workspace.tree"
        ? success(reply({ entries, has_more_depth: true }))
        : success({ path: "C:/project", folders: ["src"], hasMore: false, total: 1 }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project", depth: 2 });

    if (!settled.ok) throw new Error("the read should settle with a value");
    expect(settled.value.truncation.kind).toBe("depth");
    expect(settled.value.probed).toBe(true);
  });

  it("keeps the read when the probe command fails", async () => {
    const entries = Array.from({ length: WORKSPACE_TREE_PROBE_THRESHOLD }, (_, index) =>
      entry(`src/f${String(index)}.ts`),
    );
    const sender = makeSender((request) =>
      request.capability === "workspace.tree"
        ? success(reply({ entries, has_more_depth: true }))
        : { ok: false, error: { code: "TIMEOUT", detail: "probe timed out" } },
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project", depth: 2 });

    if (!settled.ok) throw new Error("a failed probe must not fail the read");
    expect(settled.value.probed).toBe(false);
    expect(settled.value.truncation.kind).toBe("depth");
  });

  it("classifies a refusal sentence from the tree command", async () => {
    const sender = makeSender(() =>
      refusal({ success: false, error: "EACCES: permission denied, scandir 'C:/project'" }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project" });

    expect(settled).toMatchObject({
      ok: false,
      failure: {
        code: "os-permission-denied",
        message: "EACCES: permission denied, scandir 'C:/project'",
      },
    });
  });

  it("classifies an agent permission refusal from the tree command", async () => {
    const sender = makeSender(() =>
      refusal({ success: false, error: "Error: request to call tool denied. User reason: no" }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readTree({ path: "C:/project" });

    expect(settled).toMatchObject({ ok: false, failure: { code: "agent-permission-denied" } });
  });

  it("folds a thrown sender and a malformed answer into its own codes", async () => {
    const throwing = createWorkspaceTreeActions({
      send: async () => {
        throw new Error("socket closed");
      },
    });
    expect(await throwing.readTree({ path: "C:/project" })).toMatchObject({
      ok: false,
      failure: { code: "transport-failed" },
    });

    const malformed = createWorkspaceTreeActions({
      send: async () => ({ ok: true, data: { entries: "no" }, raw: null }),
    });
    expect(await malformed.readTree({ path: "C:/project" })).toMatchObject({
      ok: false,
      failure: { code: "unreadable-answer" },
    });
  });
});

describe("createWorkspaceTreeActions.readFile", () => {
  it("reads one file and keeps its encoding", async () => {
    const sender = makeSender(() =>
      success({ path: "C:/project/a.md", content: "hello", encoding: "utf8" }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    const settled = await actions.readFile({ path: "C:/project/a.md" });

    expect(settled).toEqual({
      ok: true,
      value: { path: "C:/project/a.md", content: "hello", encoding: "utf8" },
    });
    expect(sender.calls[0]?.capability).toBe("file.read");
  });

  it("refuses a relative path before sending", async () => {
    const sender = makeSender();
    const actions = createWorkspaceTreeActions({ send: sender.send });

    expect(await actions.readFile({ path: "a.md" })).toMatchObject({
      ok: false,
      failure: { code: "invalid-request" },
    });
    expect(sender.calls).toHaveLength(0);
  });

  it("classifies a missing file", async () => {
    const sender = makeSender(() =>
      refusal({ success: false, error: "ENOENT: no such file or directory" }),
    );
    const actions = createWorkspaceTreeActions({ send: sender.send });

    expect(await actions.readFile({ path: "C:/project/gone.md" })).toMatchObject({
      ok: false,
      failure: { code: "not-found" },
    });
  });
});
