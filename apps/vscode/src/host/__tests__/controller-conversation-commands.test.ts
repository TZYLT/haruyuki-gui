import { describe, expect, it, vi } from "vitest";

import type { CoreStatusSnapshot } from "../../core/ipc.js";
import type { ConversationHistoryReply } from "../conversation-feed.js";
import { controllerConversationCommands } from "../controller-conversation-commands.js";

/** One page of history, as a host read answers it. */
function page(error: string | null = null): ConversationHistoryReply {
  return { blocks: [], hasMore: false, cursor: null, error };
}

/** The status a measured local child reports. */
function measured(): CoreStatusSnapshot {
  return {
    phase: "ready",
    backend: "local",
    engineVersion: "0.7.0",
  } as CoreStatusSnapshot;
}

/**
 * Build the dispatcher over fakes.
 *
 * @param input the status the child reports and the history answer
 * @returns the dispatcher and the spies it was built with
 */
function build(input: {
  status?: CoreStatusSnapshot;
  history?: ConversationHistoryReply;
  current?: Parameters<typeof controllerConversationCommands>[0]["current"];
}) {
  const history = vi.fn(async () => input.history ?? page());
  const invoke = vi.fn(async () => ({
    ok: true as const,
    completion: "answered" as const,
    data: null,
  }));

  const dispatch = controllerConversationCommands({
    core: { invoke },
    conversation: { history },
    status: () => input.status,
    current: input.current,
  });

  return { dispatch, history, invoke };
}

describe("controllerConversationCommands", () => {
  it("answers /session id with the conversation the host verified", async () => {
    const { dispatch } = build({});

    const reply = await dispatch.run({ agentId: "a1", conversationId: "c1" }, "session id", "");

    expect(reply).toEqual({ ok: true, completion: "answered", data: { output: "c1" } });
  });

  it("reads one page of the panel's conversation for /messages history", async () => {
    const { dispatch, history } = build({});

    const reply = await dispatch.run(
      { agentId: "a1", conversationId: "c1" },
      "messages history",
      "",
    );

    expect(history).toHaveBeenCalledWith(null, "c1");
    expect(reply).toEqual({ ok: true, completion: "answered", data: { output: null } });
  });

  it("reports the engine's own sentence when the history read is refused", async () => {
    const { dispatch } = build({ history: page("that conversation is gone") });

    const reply = await dispatch.run(
      { agentId: "a1", conversationId: "c1" },
      "messages history",
      "",
    );

    expect(reply).toEqual({ ok: false, code: "REJECTED", detail: "that conversation is gone" });
  });

  it("refuses /clear on a hosted backend instead of running anything", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      completion: "answered" as const,
      data: null,
    }));
    const { dispatch } = build({
      status: { phase: "ready", backend: "api", engineVersion: "0.7.0" } as CoreStatusSnapshot,
      current: () => ({ run }),
    });

    const reply = await dispatch.run({ agentId: "a1", conversationId: "c1" }, "clear", "");

    expect(run).not.toHaveBeenCalled();
    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
    expect((reply as { detail: string }).detail).toContain("backend-api");
  });

  it("refuses /clear on a build the local behaviour was not measured on", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      completion: "answered" as const,
      data: null,
    }));
    const { dispatch } = build({
      status: { phase: "ready", backend: "local", engineVersion: "0.8.0" } as CoreStatusSnapshot,
      current: () => ({ run }),
    });

    const reply = await dispatch.run({ agentId: "a1", conversationId: "c1" }, "clear", "");

    expect(run).not.toHaveBeenCalled();
    expect((reply as { detail: string }).detail).toContain("engine-unmeasured");
  });

  it("runs the create-and-open navigation for /clear on a measured local child", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      completion: "answered" as const,
      data: null,
    }));
    const { dispatch } = build({ status: measured(), current: () => ({ run }) });

    const reply = await dispatch.run({ agentId: "a1", conversationId: "c1" }, "clear", "");

    expect(run).toHaveBeenCalledWith({ agentId: "a1", conversationId: "c1" }, "new", "");
    expect(reply).toEqual({ ok: true, completion: "answered", data: null });
  });

  it("refuses /clear when no session dispatcher is wired", async () => {
    const { dispatch } = build({ status: measured() });

    const reply = await dispatch.run({ agentId: "a1", conversationId: "c1" }, "clear", "");

    expect(reply).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
  });

  it("keeps the composed dispatcher as the answer for every other path", async () => {
    const run = vi.fn(async () => ({
      ok: true as const,
      completion: "answered" as const,
      data: { output: null },
    }));
    const { dispatch } = build({ current: () => ({ run }) });

    await dispatch.run({ agentId: "a1", conversationId: "c1" }, "new", "");

    expect(run).toHaveBeenCalledWith({ agentId: "a1", conversationId: "c1" }, "new", "");
  });
});
