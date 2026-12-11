/**
 * The renderer's workspace adapters and the per-scope port rule.
 *
 * Three promises are pinned here: an answer the main process sent is narrowed
 * again before the tree trusts it, a "no route" answer is the tree's not-connected
 * source rather than a refused folder, and the project read is rooted at the scope's
 * own home so two engine homes never share one tree.
 */

import { describe, expect, it } from "vitest";

import type { WorkspaceTreeSettled, WorkspaceTreeResult } from "@haruyuki/core";

import {
  createWorkspaceTreeRead,
  workspaceFileSettledOf,
  workspaceTreeSettledOf,
} from "../files-tree-port.js";
import {
  filesTreePortsForScope,
  installFilesProjectRead,
  installFilesTreePorts,
  resetFilesTreeStores,
  type FilesProjectPort,
} from "../files-tree-scope.js";
import type { FilesWorkspaceRead } from "../files-tree-source.js";
import { viewerFailureKindOf } from "../workspace-file-open.js";

/** @param value a reply the main process could send @returns a bridge answering it */
function bridgeReturning(value: unknown): { invoke: () => Promise<unknown> } {
  return { invoke: () => Promise.resolve(value) };
}

/** One decoded subtree answer, as the route forwards it. */
const TREE_REPLY = {
  ok: true,
  result: {
    tree: { root: "D:/work", entries: [{ path: "src", type: "dir" }], moreDepth: true },
    truncation: { kind: "depth", returned: 1, cap: 5000, total: null },
    probed: false,
  },
};

describe("workspaceTreeSettledOf", () => {
  it("passes a decoded result through unchanged", () => {
    const settled = workspaceTreeSettledOf(TREE_REPLY);

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.truncation.kind).toBe("depth");
  });

  it("keeps the engine's own failure code", () => {
    const settled = workspaceTreeSettledOf({
      ok: false,
      kind: "failure",
      failure: { code: "not-found", message: "ENOENT" },
    });

    expect(settled).toEqual({ ok: false, failure: { code: "not-found", message: "ENOENT" } });
  });

  it("turns no route into the retryable transport failure", () => {
    const settled = workspaceTreeSettledOf({ ok: false, kind: "no-route" });

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("transport-failed");
  });

  it("folds an answer this side cannot read into the unreadable-answer failure", () => {
    expect(workspaceTreeSettledOf({ ok: true }).ok).toBe(false);
    expect(workspaceTreeSettledOf("nonsense").ok).toBe(false);
  });
});

describe("workspaceFileSettledOf", () => {
  it("reads a text file answer", () => {
    expect(
      workspaceFileSettledOf({
        ok: true,
        reading: { path: "/a.md", content: "# hi", encoding: "utf8" },
      }),
    ).toEqual({ ok: true, value: { path: "/a.md", content: "# hi", encoding: "utf8" } });
  });

  it("refuses an encoding this build does not draw", () => {
    expect(
      workspaceFileSettledOf({ ok: true, reading: { path: "/a", content: "x", encoding: "hex" } })
        .ok,
    ).toBe(false);
  });
});

describe("createWorkspaceTreeRead", () => {
  it("sends one read and answers with the settled result", async () => {
    const read = createWorkspaceTreeRead(bridgeReturning(TREE_REPLY));

    const settled: WorkspaceTreeSettled<WorkspaceTreeResult> = await read({
      path: "D:/work",
      depth: 1,
    });

    expect(settled.ok).toBe(true);
  });

  it("turns a rejected invoke into a transport failure instead of rejecting", async () => {
    const read = createWorkspaceTreeRead({
      invoke: () => Promise.reject(new Error("no handler")),
    });

    const settled = await read({ path: "D:/work" });

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("transport-failed");
  });
});

describe("filesTreePortsForScope", () => {
  const read: FilesWorkspaceRead = () =>
    Promise.resolve({ ok: false, failure: { code: "not-found", message: "no" } });

  it("roots the installed project read at the scope's own home", () => {
    resetFilesTreeStores();
    installFilesTreePorts({});
    const dispose = installFilesProjectRead(read);

    const ports = filesTreePortsForScope({ home: "D:/home-a", agentId: "agent-1" });

    expect(ports.project).toEqual({ root: "D:/home-a", read });
    expect(filesTreePortsForScope({ home: "D:/home-b", agentId: "agent-1" }).project?.root).toBe(
      "D:/home-b",
    );

    dispose();
    expect(
      filesTreePortsForScope({ home: "D:/home-a", agentId: "agent-1" }).project,
    ).toBeUndefined();
  });

  it("leaves a scope with no home without a project source", () => {
    installFilesProjectRead(read);

    expect(filesTreePortsForScope({ home: null, agentId: "agent-1" }).project).toBeUndefined();
  });

  it("prefers an explicitly installed project port", () => {
    const explicit: FilesProjectPort = { root: "D:/explicit", read };
    installFilesTreePorts({ project: explicit });
    installFilesProjectRead(read);

    expect(filesTreePortsForScope({ home: "D:/home-a", agentId: null }).project).toBe(explicit);

    installFilesTreePorts({});
    installFilesProjectRead(null);
  });
});

describe("viewerFailureKindOf", () => {
  it("maps the two permission denials, a missing path and a size refusal apart", () => {
    expect(viewerFailureKindOf("os-permission-denied", "EACCES")).toBe("permission");
    expect(viewerFailureKindOf("agent-permission-denied", "denied by permission rules")).toBe(
      "permission",
    );
    expect(viewerFailureKindOf("not-found", "ENOENT")).toBe("missing");
    expect(viewerFailureKindOf("refused", "the file is too large to read")).toBe("too-large");
    expect(viewerFailureKindOf("refused", "something else")).toBe("transport");
    expect(viewerFailureKindOf("transport-failed", "gone")).toBe("transport");
  });
});
