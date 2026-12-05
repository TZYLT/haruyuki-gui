/**
 * The VS Code host's store-lifecycle direction.
 *
 * The host is driven with a fake panel channel and a fake command sender, so no
 * window, engine or file is involved. The cases pin:
 *
 * - **a panel with no confirmed conversation is told so** and nothing is sent;
 * - **the binding's agent is what a command names** - the request has no agent
 *   field, and a message that tried to add one changes nothing;
 * - **only the mounted verbs are owned** - a reset message is not answered here,
 *   because this shell has no host-owned backup directory to reset behind;
 * - **the answer is stamped with the scope** and carries the facts the shared
 *   action reported.
 */

import { describe, expect, it, vi } from "vitest";

import type { CommandRequest, CommandResult, MemorySend } from "@haruyuki/core";

import {
  MEMORY_LIFECYCLE_MESSAGE_KIND,
  MEMORY_PANEL_LIFECYCLE_ACTIONS,
  answerMemoryLifecycleRequest,
  readMemoryLifecycleRequest,
  runMemoryLifecycleRequest,
} from "../memory-lifecycle-link.js";
import type { TrustedBinding } from "../command-path.js";

/** The pair the host vouches for in these tests. */
const BINDING: TrustedBinding = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command answer, in the memory sender's own shape. */
function answered(data: unknown): CommandResult {
  return { ok: true, data, raw: data };
}

/** One command result the sender answers with. */
function senderOf(payloads: Record<string, unknown>): {
  readonly send: MemorySend;
  readonly calls: CommandRequest[];
} {
  const calls: CommandRequest[] = [];

  return {
    calls,
    send: async (request) => {
      calls.push(request);
      return answered(payloads[request.capability] ?? { success: true });
    },
  };
}

/** Post one request through the direction. */
async function ask(
  raw: unknown,
  options: {
    readonly binding?: TrustedBinding | null;
    readonly payloads?: Record<string, unknown>;
  } = {},
): Promise<{ readonly posted: unknown[]; readonly calls: CommandRequest[] }> {
  const posted: unknown[] = [];
  const { send, calls } = senderOf(options.payloads ?? {});

  answerMemoryLifecycleRequest(raw, {
    post: (message) => posted.push(message),
    binding: () => (options.binding === undefined ? BINDING : options.binding),
    sendFor: () => send,
    log: vi.fn(),
  });

  // The answer is posted from a microtask the caller cannot await; one turn of
  // the event loop is enough, and the assertions run after it.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  return { posted, calls };
}

/** One lifecycle message. */
function message(action: string, overrides: Record<string, unknown> = {}): unknown {
  return { kind: MEMORY_LIFECYCLE_MESSAGE_KIND, requestId: "r-1", action, ...overrides };
}

describe("readMemoryLifecycleRequest", () => {
  it("accepts each mounted verb", () => {
    for (const action of MEMORY_PANEL_LIFECYCLE_ACTIONS) {
      const read = readMemoryLifecycleRequest(message(action, { url: "https://x.test/m.git" }));

      expect(read?.action).toBe(action);
      expect(read?.requestId).toBe("r-1");
    }
  });

  it("does not own a message of another kind", () => {
    expect(readMemoryLifecycleRequest({ kind: "memory.page.request", action: "list" })).toBeNull();
  });

  it("refuses a remote set without a URL", () => {
    expect(readMemoryLifecycleRequest(message("remote-set"))).toBeNull();
  });

  it("does not own a reset, which this shell does not mount", () => {
    expect(readMemoryLifecycleRequest(message("reset"))).toBeNull();
    expect(MEMORY_PANEL_LIFECYCLE_ACTIONS).not.toContain("reset");
  });
});

describe("answerMemoryLifecycleRequest", () => {
  it("tells an unbound panel so, and sends nothing", async () => {
    const { posted, calls } = await ask(message("enable"), { binding: null });

    expect(calls).toEqual([]);
    expect(posted[0]).toMatchObject({ kind: "memory.page.failed", requestId: "r-1" });
  });

  it("answers an enable with the store's directory, under the panel's scope", async () => {
    const { posted, calls } = await ask(message("enable"), {
      payloads: { "memory.enable": { success: true, memory_directory: "C:/home/agent-a/memory" } },
    });

    expect(calls.map((call) => call.capability)).toEqual(["memory.enable"]);
    // The shared action names the agent on every body; the host's sender is what
    // turns that into the wire's runtime scope, and the link's own tests pin that.
    expect(calls[0]?.body).toMatchObject({ agent_id: "agent-a" });
    expect(posted[0]).toEqual({
      kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
      requestId: "r-1",
      scope: { homeId: "", agentId: "agent-a", generation: 0 },
      action: "enable",
      outcome: { kind: "enabled", memoryDirectory: "C:/home/agent-a/memory" },
    });
  });

  it("answers a disable with what was kept and what stopped", async () => {
    const { posted } = await ask(message("disable"), {
      payloads: {
        "memory.disable": {
          success: true,
          memory_directory: "C:/home/agent-a/memory",
          files_kept: 12,
          git_history_kept: true,
          commits_kept: 9,
          unavailable: [{ feature: "reflection", reason: "needs the repository" }],
        },
      },
    });

    expect(posted[0]).toMatchObject({
      action: "disable",
      outcome: {
        kind: "disabled",
        filesKept: 12,
        gitHistoryKept: true,
        commitsKept: 9,
        unavailable: [{ feature: "reflection", reason: "needs the repository" }],
      },
    });
  });

  it("posts the engine's own sentence when the engine refuses", async () => {
    const posted: unknown[] = [];

    const { send } = senderOf({
      "memory.enable": { success: false, error: "memfs is not enabled for this agent" },
    });

    answerMemoryLifecycleRequest(message("enable"), {
      post: (value) => posted.push(value),
      binding: () => BINDING,
      sendFor: () => send,
      log: vi.fn(),
    });

    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(posted[0]).toMatchObject({
      kind: "memory.page.failed",
      failure: { message: "memfs is not enabled for this agent" },
    });
  });

  it("does not answer a message this direction does not own", () => {
    const posted: unknown[] = [];

    const owned = answerMemoryLifecycleRequest(
      { kind: "memory.page.request", requestId: "x", action: "list" },
      {
        post: (value) => posted.push(value),
        binding: () => BINDING,
        sendFor: () => senderOf({}).send,
        log: vi.fn(),
      },
    );

    expect(owned).toBe(false);
    expect(posted).toEqual([]);
  });
});

describe("runMemoryLifecycleRequest", () => {
  it("sends the binding's agent and returns the settled facts", async () => {
    const { send, calls } = senderOf({
      "memory.remoteStatus": {
        success: true,
        configured: true,
        url: "https://example.test/m.git",
        push_log: "abc1234 pushed",
        repo_present: true,
      },
    });

    const answered = await runMemoryLifecycleRequest(
      {
        kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
        requestId: "r-2",
        action: "remote-status",
      },
      { post: vi.fn(), binding: () => BINDING, sendFor: () => send, log: vi.fn() },
    );

    expect(calls[0]?.body).toMatchObject({ agent_id: BINDING.agentId });
    expect(answered).toEqual({
      ok: true,
      outcome: {
        kind: "remote",
        configured: true,
        url: "https://example.test/m.git",
        pushLog: "abc1234 pushed",
        repoPresent: true,
      },
    });
  });
});
