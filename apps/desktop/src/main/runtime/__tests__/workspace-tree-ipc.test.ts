/**
 * The workspace data plane's main-process routes.
 *
 * What is checked here is the route's own contribution: an untrusted body is
 * narrowed or refused, a shell with no command client answers "no route", and the
 * core client's answer is forwarded arm for arm -- a subtree with its truncation
 * verdict unchanged, a classified failure with the code the tree branches on. The
 * engine is a fake; the client, the decoders and the classification are the real
 * ones.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type {
  WorkspaceFileReadReply,
  WorkspaceTreeReadReply,
} from "../../../shared/channels/workspace-tree.js";
import { WORKSPACE_TREE_CHANNELS } from "../../../shared/channels/workspace-tree.js";
import { registerWorkspaceTreeIpc, type WorkspaceTreeIpcMain } from "../workspace-tree-ipc.js";

/** One decoded subtree, as the engine writes it into a successful reply. */
function treePayload(): Record<string, unknown> {
  return {
    path: "D:/work",
    entries: [
      { path: "src", type: "dir" },
      { path: "README.md", type: "file" },
    ],
    has_more_depth: true,
  };
}

/** An invoker that answers every call with one payload. */
function answeredWith(payload: unknown): (call: CommandCall) => Promise<CommandReply> {
  return () => Promise.resolve({ ok: true, completion: "answered", data: payload });
}

/** One fake `ipcMain` that keeps the handlers it was given. */
function fakeIpc(): WorkspaceTreeIpcMain & {
  readonly handlers: Map<string, (event: unknown, request?: unknown) => unknown>;
} {
  const handlers = new Map<string, (event: unknown, request?: unknown) => unknown>();

  return {
    handlers,
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
    removeHandler: (channel) => {
      handlers.delete(channel);
    },
  };
}

/** @param reply one route answer @returns its classified failure */
function failureOf(reply: WorkspaceTreeReadReply | WorkspaceFileReadReply): {
  readonly code: string;
  readonly message: string;
} {
  if (reply.ok || reply.kind !== "failure") throw new Error("expected a classified failure");

  return reply.failure;
}

describe("registerWorkspaceTreeIpc", () => {
  it("answers a subtree read with the client's reading and releases both channels", async () => {
    const ipc = fakeIpc();
    const dispose = registerWorkspaceTreeIpc({ ipc, invoke: answeredWith(treePayload()) });

    const reply = (await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.({}, { path: "D:/work", depth: 1 }),
    )) as WorkspaceTreeReadReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    // The engine's depth flag is drawn as the ordinary lazy-load answer.
    expect(reply.result.truncation.kind).toBe("depth");
    expect(reply.result.tree.entries).toEqual([
      { path: "src", type: "dir" },
      { path: "README.md", type: "file" },
    ]);
    expect(reply.result.probed).toBe(false);

    dispose();
    expect(ipc.handlers.size).toBe(0);

    // A second disposal removes nothing and does not throw.
    dispose();
  });

  it("answers a file read with the engine's bytes and encoding", async () => {
    const ipc = fakeIpc();

    registerWorkspaceTreeIpc({
      ipc,
      invoke: answeredWith({ path: "D:/work/a.md", content: "# hi", encoding: "utf8" }),
    });

    const reply = (await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.file)?.({}, { path: "D:/work/a.md" }),
    )) as WorkspaceFileReadReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading).toEqual({ path: "D:/work/a.md", content: "# hi", encoding: "utf8" });
  });

  it("classifies an engine refusal as an operating-system permission denial", async () => {
    const ipc = fakeIpc();

    registerWorkspaceTreeIpc({
      ipc,
      invoke: () =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { success: false, error: "EACCES: permission denied" },
        }),
    });

    const reply = (await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.({}, { path: "D:/work" }),
    )) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("os-permission-denied");
  });

  it("classifies a missing path apart from a refused one", async () => {
    const ipc = fakeIpc();

    registerWorkspaceTreeIpc({
      ipc,
      invoke: () =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { success: false, error: "ENOENT: directory not found" },
        }),
    });

    const reply = (await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.({}, { path: "D:/gone" }),
    )) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("not-found");
  });

  it("refuses a body it cannot read without spending an engine call", async () => {
    const ipc = fakeIpc();
    const invoke = vi.fn(answeredWith(treePayload()));

    registerWorkspaceTreeIpc({ ipc, invoke });

    const reply = (await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.({}, { path: "" }),
    )) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("invalid-request");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("answers no route when no command client exists yet", async () => {
    const ipc = fakeIpc();

    registerWorkspaceTreeIpc({ ipc, invoke: undefined });

    const tree = await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.({}, { path: "D:/work" }),
    );
    const file = await Promise.resolve(
      ipc.handlers.get(WORKSPACE_TREE_CHANNELS.file)?.({}, { path: "D:/work/a.md" }),
    );

    expect(tree).toEqual({ ok: false, kind: "no-route" });
    expect(file).toEqual({ ok: false, kind: "no-route" });
  });
});
