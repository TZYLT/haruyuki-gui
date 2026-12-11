/**
 * The workspace data plane's main-process routes.
 *
 * What is checked here is the route's own contribution: an untrusted body is
 * narrowed or refused, a request from no window or for a home this process does
 * not serve is refused before anything is read, a path is resolved inside the
 * served home and not outside it, a shell with no command client answers "no
 * route", and the core client's answer is forwarded arm for arm. The engine is a
 * fake; the client, the decoders, the classification and the containment rule are
 * the real ones.
 */

import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import type {
  WorkspaceFileReadReply,
  WorkspaceListProbeReply,
  WorkspaceTreeReadReply,
} from "../../../shared/channels/workspace-tree.js";
import { WORKSPACE_TREE_CHANNELS } from "../../../shared/channels/workspace-tree.js";
import {
  registerWorkspaceTreeIpc,
  workspaceTargetWithin,
  type WorkspaceHomeRoot,
  type WorkspaceTreeIpcMain,
} from "../workspace-tree-ipc.js";

/** A token shaped like the runtime's draft home tokens. */
const TOKEN = "dh-0123456789abcdef";

/** A second token this process never served. */
const STALE_TOKEN = "dh-fedcba9876543210";

/** The directory the fake home serves, in the Windows grammar the tests use. */
const WINDOWS_ROOT = "C:\\Work\\Home";

/** The served home a test's ledger and runtime would report. */
const SERVED: WorkspaceHomeRoot = { token: TOKEN, root: WINDOWS_ROOT };

/** One decoded subtree, as the engine writes it into a successful reply. */
function treePayload(): Record<string, unknown> {
  return {
    path: WINDOWS_ROOT,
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

/** The one sender the fake ledger tracks. */
const TRUSTED_SENDER = { id: 7 };

/** A ledger that knows one window and refuses every other sender. */
function fakeLedger(): { keyOf: (sender: unknown) => string | null } {
  return { keyOf: (sender) => (sender === TRUSTED_SENDER ? "window-1" : null) };
}

/** What one route's answer path is, when it answered with a failure. */
function failureOf(
  reply: WorkspaceTreeReadReply | WorkspaceFileReadReply | WorkspaceListProbeReply,
): {
  readonly code: string;
  readonly message: string;
} {
  if (reply.ok || reply.kind !== "failure") throw new Error("expected a classified failure");

  return reply.failure;
}

/** Register over the fake IPC with the trusted sender, the served home and win32. */
function register(
  overrides: Partial<Parameters<typeof registerWorkspaceTreeIpc>[0]> = {},
): ReturnType<typeof registerWorkspaceTreeIpc> & {
  readonly ipc: ReturnType<typeof fakeIpc>;
  readonly invoke: ReturnType<typeof vi.fn>;
} {
  const ipc = fakeIpc();
  const invoke = "invoke" in overrides ? overrides.invoke : vi.fn(answeredWith(treePayload()));

  const dispose = registerWorkspaceTreeIpc({
    ipc,
    ledger: fakeLedger(),
    home: () => SERVED,
    platform: "win32",
    ...overrides,
    invoke,
  });

  return Object.assign(dispose, { ipc, invoke: invoke as ReturnType<typeof vi.fn> });
}

/**
 * One IPC event from the trusted window.
 *
 * The event is shaped like Electron's: the sender the ledger keys sits beside the
 * payload rather than being the event itself.
 */
const TRUSTED_EVENT = { sender: TRUSTED_SENDER };

/** @param ipc the fake registry @param channel the channel to call */
function call(
  ipc: ReturnType<typeof fakeIpc>,
  channel: string,
  request: unknown,
): Promise<unknown> {
  return Promise.resolve(ipc.handlers.get(channel)?.(TRUSTED_EVENT, request));
}

describe("workspaceTargetWithin", () => {
  it("keeps a relative path inside the root and resolves it against the root", () => {
    expect(workspaceTargetWithin(WINDOWS_ROOT, "src/index.ts", "win32")).toEqual({
      ok: true,
      absolute: path.win32.resolve(WINDOWS_ROOT, "src/index.ts"),
    });
  });

  it("folds case on Windows, so a differently cased root is the same root", () => {
    const target = workspaceTargetWithin("c:\\work\\home", "C:\\Work\\Home\\src", "win32");

    expect(target.ok).toBe(true);
    if (!target.ok) return;

    expect(target.absolute.toLowerCase()).toBe("c:\\work\\home\\src");
  });

  it("refuses a path that climbs out of the root", () => {
    expect(workspaceTargetWithin(WINDOWS_ROOT, "..\\other", "win32")).toEqual({
      ok: false,
      refusal: "out-of-scope",
    });

    expect(workspaceTargetWithin(WINDOWS_ROOT, "src\\..\\..\\other", "win32")).toEqual({
      ok: false,
      refusal: "out-of-scope",
    });
  });

  it("refuses an absolute path outside the root", () => {
    expect(workspaceTargetWithin(WINDOWS_ROOT, "D:\\elsewhere\\x", "win32")).toEqual({
      ok: false,
      refusal: "out-of-scope",
    });
  });

  it("refuses the extended-length and device spellings", () => {
    expect(workspaceTargetWithin(WINDOWS_ROOT, "\\\\?\\C:\\Work\\Home\\src", "win32")).toEqual({
      ok: false,
      refusal: "unsafe-path",
    });

    expect(workspaceTargetWithin(WINDOWS_ROOT, "\\\\.\\C:\\Work", "win32")).toEqual({
      ok: false,
      refusal: "unsafe-path",
    });
  });

  it("refuses a UNC path unless the root is itself UNC", () => {
    expect(workspaceTargetWithin(WINDOWS_ROOT, "\\\\server\\share\\src", "win32")).toEqual({
      ok: false,
      refusal: "unsafe-path",
    });

    const unc = workspaceTargetWithin(
      "\\\\server\\share\\home",
      "\\\\server\\share\\home\\src",
      "win32",
    );

    expect(unc).toEqual({
      ok: true,
      absolute: "\\\\server\\share\\home\\src",
    });
  });
});

describe("registerWorkspaceTreeIpc", () => {
  it("answers a subtree read with the client's reading and releases both channels", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: `${TOKEN}/src`,
      depth: 1,
    })) as WorkspaceTreeReadReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    // The token the renderer carries prefixed the path; the client got the
    // absolute directory that token names, not the token.
    expect(route.invoke).toHaveBeenCalledTimes(1);
    const [sent] = route.invoke.mock.calls[0] as [CommandCall];
    expect(sent.body).toMatchObject({
      path: path.win32.resolve(WINDOWS_ROOT, "src"),
      depth: 1,
    });

    // The engine's depth flag is drawn as the ordinary lazy-load answer.
    expect(reply.result.truncation.kind).toBe("depth");
    expect(reply.result.tree.entries).toEqual([
      { path: "src", type: "dir" },
      { path: "README.md", type: "file" },
    ]);
    expect(reply.result.probed).toBe(false);

    route();
    expect(route.ipc.handlers.size).toBe(0);

    // A second disposal removes nothing and does not throw.
    route();
  });

  it("resolves a path the request names through an explicit home token", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "src",
      home: TOKEN,
    })) as WorkspaceTreeReadReply;

    expect(reply.ok).toBe(true);

    const [sent] = route.invoke.mock.calls[0] as [CommandCall];
    expect(sent.body).toMatchObject({ path: path.win32.resolve(WINDOWS_ROOT, "src") });
  });

  it("refuses a request from a sender this process does not track", async () => {
    const route = register();

    const reply = (await Promise.resolve(
      route.ipc.handlers.get(WORKSPACE_TREE_CHANNELS.tree)?.(
        { sender: { id: 99 } },
        { path: "src" },
      ),
    )) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("unscoped");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses a home token it did not serve rather than reading the current home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: `${STALE_TOKEN}/src`,
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("unknown-home");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses a request while no home is active", async () => {
    const route = register({ home: () => null });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "src",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("unknown-home");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses a path that climbs out of the served home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "../secrets",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("out-of-scope");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses an absolute path outside the served home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "D:\\elsewhere\\notes.md",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("out-of-scope");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses an extended-length spelling even when it names the served home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "\\\\?\\C:\\Work\\Home\\src",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("unsafe-path");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses a UNC path when the served home is a drive path", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "\\\\server\\share\\src",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("unsafe-path");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("answers a file read with the engine's bytes and encoding", async () => {
    const route = register({
      invoke: vi.fn(answeredWith({ path: WINDOWS_ROOT, content: "# hi", encoding: "utf8" })),
    });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.file, {
      path: "a.md",
    })) as WorkspaceFileReadReply;

    expect(reply.ok).toBe(true);
    if (!reply.ok) return;

    expect(reply.reading).toEqual({ path: WINDOWS_ROOT, content: "# hi", encoding: "utf8" });

    const [sent] = route.invoke.mock.calls[0] as [CommandCall];
    expect(sent.body).toMatchObject({ path: path.win32.resolve(WINDOWS_ROOT, "a.md") });
  });

  it("refuses a file read outside the served home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.file, {
      path: "..\\a.md",
    })) as WorkspaceFileReadReply;

    expect(failureOf(reply).code).toBe("out-of-scope");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("classifies an engine refusal as an operating-system permission denial", async () => {
    const route = register({
      invoke: vi.fn((): Promise<CommandReply> =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { success: false, error: "EACCES: permission denied" },
        }),
      ),
    });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "src",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("os-permission-denied");
  });

  it("classifies a missing path apart from a refused one", async () => {
    const route = register({
      invoke: vi.fn((): Promise<CommandReply> =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { success: false, error: "ENOENT: directory not found" },
        }),
      ),
    });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "gone",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("not-found");
  });

  it("refuses a body it cannot read without spending an engine call", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "",
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("invalid-request");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses an unreadable home member rather than treating it as absent", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, {
      path: "src",
      home: 7,
    })) as WorkspaceTreeReadReply;

    expect(failureOf(reply).code).toBe("invalid-request");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("answers no route when no command client exists yet", async () => {
    const route = register({ invoke: undefined });

    const tree = await call(route.ipc, WORKSPACE_TREE_CHANNELS.tree, { path: "src" });
    const file = await call(route.ipc, WORKSPACE_TREE_CHANNELS.file, { path: "a.md" });
    const list = await call(route.ipc, WORKSPACE_TREE_CHANNELS.list, { path: "src" });

    expect(tree).toEqual({ ok: false, kind: "no-route" });
    expect(file).toEqual({ ok: false, kind: "no-route" });
    expect(list).toEqual({ ok: false, kind: "no-route" });
  });

  it("answers the listing probe with the engine's reported count", async () => {
    const route = register({
      invoke: vi.fn((): Promise<CommandReply> =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { path: WINDOWS_ROOT, folders: [], files: [], hasMore: false, total: 0 },
        }),
      ),
    });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.list, {
      path: "src",
    })) as WorkspaceListProbeReply;

    expect(reply).toEqual({ ok: true, total: 0 });

    const [sent] = route.invoke.mock.calls[0] as [CommandCall];
    expect(sent.capability).toBe("workspace.list");
    expect(sent.body).toMatchObject({
      path: path.win32.resolve(WINDOWS_ROOT, "src"),
      include_files: true,
      limit: 1,
    });
  });

  it("refuses a listing probe outside the served home", async () => {
    const route = register();

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.list, {
      path: "..\\elsewhere",
    })) as WorkspaceListProbeReply;

    expect(failureOf(reply).code).toBe("out-of-scope");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("refuses a listing probe from a sender this process does not track", async () => {
    const route = register();

    const reply = (await Promise.resolve(
      route.ipc.handlers.get(WORKSPACE_TREE_CHANNELS.list)?.(
        { sender: { id: 99 } },
        { path: "src" },
      ),
    )) as WorkspaceListProbeReply;

    expect(failureOf(reply).code).toBe("unscoped");
    expect(route.invoke).not.toHaveBeenCalled();
  });

  it("reports a listing answer it cannot read rather than a count", async () => {
    const route = register({
      invoke: vi.fn((): Promise<CommandReply> =>
        Promise.resolve({
          ok: true,
          completion: "answered",
          data: { path: WINDOWS_ROOT, folders: [], files: [], hasMore: false, total: "many" },
        }),
      ),
    });

    const reply = (await call(route.ipc, WORKSPACE_TREE_CHANNELS.list, {
      path: "src",
    })) as WorkspaceListProbeReply;

    expect(failureOf(reply).code).toBe("unreadable-answer");
  });
});
