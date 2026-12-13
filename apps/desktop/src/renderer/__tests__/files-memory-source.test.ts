/**
 * The memory tree's listing port.
 *
 * The cases pin the three facts the tree depends on: a level is one flat listing of
 * the repository, the route's truncation flag is forwarded rather than re-derived,
 * and a claim the main process no longer honours is dropped so the next read claims
 * again instead of replaying a dead token.
 */

import { beforeEach, describe, expect, it } from "vitest";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  createFilesMemoryReader,
  createFilesMemoryList,
  forgetFilesMemoryClaims,
} from "../files-memory-source.js";
import {
  filesTreeScopeKeyOf,
  filesTreeStoreFor,
  resetFilesTreeStores,
} from "../files-tree-scope.js";
import { publishRuntimeConversation } from "../stores.js";

/** One listing answer the memory route could send. */
function listing(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    entries: [
      { path: "memfs/notes.md", kind: "markdown", isSystem: false, description: null, size: 12 },
      {
        path: "memfs/sub/readme.md",
        kind: "markdown",
        isSystem: false,
        description: null,
        size: 8,
      },
    ],
    total: 2,
    truncated: false,
    memfsEnabled: true,
    memfsInitialized: true,
    ...overrides,
  };
}

/**
 * A fake bridge answering the claim and the listing routes.
 *
 * @param options the listing reading and whether the claim is granted
 * @returns the bridge, the channels it was asked on, and the claim switch
 */
function fakeBridge(
  options: {
    readonly reading?: Record<string, unknown>;
    readonly claim?: boolean;
  } = {},
): {
  readonly calls: string[];
  readonly invoke: (channel: string, payload?: unknown) => Promise<unknown>;
  readonly setClaim: (next: boolean) => void;
} {
  const calls: string[] = [];
  let granted = options.claim ?? true;

  return {
    calls,
    setClaim: (next: boolean) => {
      granted = next;
    },
    invoke: async (channel, payload) => {
      calls.push(channel);

      if (channel === BRIDGE_CHANNEL_NAMES.conversationBind) {
        void payload;

        return granted ? { ok: true, token: "token-1" } : { ok: false, reason: "not-ready" };
      }

      if (channel === "bridge:control.memory.run") {
        const operation = (payload as { operation?: unknown }).operation;

        // A claim the next request does not honour is the reconnect case.
        if (!granted) return { ok: false, code: "not-claimed", detail: "gone", engineText: null };

        if (operation === "read") {
          return {
            ok: true,
            operation,
            reading: {
              path: (payload as { path: string }).path,
              content: "# Welcome",
              encoding: "utf8",
            },
          };
        }

        return operation === "list"
          ? { ok: true, operation: "list", reading: options.reading ?? listing() }
          : { ok: false, code: "unreadable-answer", detail: "wrong operation", engineText: null };
      }

      return undefined;
    },
  };
}

beforeEach(() => {
  forgetFilesMemoryClaims();
});

it("opens the listed memory path with the same pane claim and no project read", async () => {
  const bridge = fakeBridge();
  const options = { bridge, agentId: "alice", conversationId: () => "conv" };
  await createFilesMemoryList(options)();
  const reader = createFilesMemoryReader(options);
  expect(await reader.read("onboarding.md")).toMatchObject({
    ok: true,
    file: { path: "onboarding.md", content: "# Welcome", encoding: "utf8" },
  });
  expect(bridge.calls).toEqual([
    BRIDGE_CHANNEL_NAMES.conversationBind,
    "bridge:control.memory.run",
    "bridge:control.memory.run",
  ]);
  bridge.setClaim(false);
  expect(await reader.read("onboarding.md")).toMatchObject({ ok: false });
  bridge.setClaim(true);
  expect(await reader.read("onboarding.md")).toMatchObject({ ok: true });
  expect(bridge.calls.at(-2)).toBe(BRIDGE_CHANNEL_NAMES.conversationBind);
});

describe("createFilesMemoryList", () => {
  it("claims the presented conversation and lists the repository once", async () => {
    const bridge = fakeBridge();
    const list = createFilesMemoryList({
      bridge,
      agentId: "agent-a",
      conversationId: () => "conv-1",
    });

    const settled = await list();

    expect(settled).toEqual({
      ok: true,
      value: {
        entries: [
          { path: "memfs/notes.md", kind: "file" },
          { path: "memfs/sub/readme.md", kind: "file" },
        ],
        truncated: false,
        total: 2,
      },
    });
    expect(
      bridge.calls.filter((channel) => channel === BRIDGE_CHANNEL_NAMES.conversationBind),
    ).toHaveLength(1);

    // A second level reuses the claim: one expansion is one bind.
    await list();
    expect(
      bridge.calls.filter((channel) => channel === BRIDGE_CHANNEL_NAMES.conversationBind),
    ).toHaveLength(1);
  });

  it("forwards the route's truncation flag instead of re-deriving it", async () => {
    const bridge = fakeBridge({ reading: listing({ truncated: true, total: 10 }) });
    const list = createFilesMemoryList({
      bridge,
      agentId: "agent-a",
      conversationId: () => "conv-1",
    });

    const settled = await list();

    expect(settled.ok).toBe(true);
    if (!settled.ok) return;

    expect(settled.value.truncated).toBe(true);
    expect(settled.value.total).toBe(10);
  });

  it("answers not-claimed when no conversation is bound", async () => {
    const bridge = fakeBridge();
    const list = createFilesMemoryList({
      bridge,
      agentId: "agent-a",
      conversationId: () => null,
    });

    const settled = await list();

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("not-claimed");
  });

  it("answers unsupported without a preload bridge", async () => {
    const list = createFilesMemoryList({
      bridge: null,
      agentId: "agent-a",
      conversationId: () => "conv-1",
    });

    const settled = await list();

    expect(settled.ok).toBe(false);
    if (settled.ok) return;

    expect(settled.failure.code).toBe("unsupported");
  });

  it("drops a refused claim so the next read claims again", async () => {
    const bridge = fakeBridge();
    const list = createFilesMemoryList({
      bridge,
      agentId: "agent-a",
      conversationId: () => "conv-1",
    });

    expect((await list()).ok).toBe(true);

    bridge.setClaim(false);
    expect((await list()).ok).toBe(false);

    bridge.setClaim(true);
    expect((await list()).ok).toBe(true);

    // Two claims after the refused one: the cached token was dropped.
    expect(
      bridge.calls.filter((channel) => channel === BRIDGE_CHANNEL_NAMES.conversationBind),
    ).toHaveLength(2);
  });

  it("retries a failed memory root once a conversation becomes available", async () => {
    resetFilesTreeStores();
    publishRuntimeConversation(null);

    let currentConversationId: string | null = null;
    const bridge = fakeBridge();
    const list = createFilesMemoryList({
      bridge,
      agentId: "agent-retry",
      conversationId: () => currentConversationId,
    });

    const store = filesTreeStoreFor(
      filesTreeScopeKeyOf({ home: "home-retry", agentId: "agent-retry" }),
      {
        memory: list,
      },
    );

    store.setSource("memory");
    await store.load("");
    expect(store.getSnapshot().nodes[""]?.kind).toBe("failed");

    currentConversationId = "conv-ready";
    publishRuntimeConversation({ agentId: "agent-retry", conversationId: "conv-ready" });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(store.getSnapshot().nodes[""]?.kind).toBe("ready");

    resetFilesTreeStores();
    publishRuntimeConversation(null);
  });
});
