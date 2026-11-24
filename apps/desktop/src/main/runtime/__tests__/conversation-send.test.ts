/**
 * The first send of a session: binding a runtime, then sending into it.
 *
 * Two stories are pinned here, and they are separate on purpose. The bind decides
 * whether a fresh home gets an agent, whether a second send starts a second
 * runtime, and what pair a reply names. The send decides how an acknowledgement is
 * read, and that a blank message never reaches the wire.
 *
 * The fixtures are the recorded engine's own frames, read as data, so the parsers
 * are exercised against the shape the engine wrote rather than a shape written to
 * match them. The body assertions are the load-bearing ones: the measured frame
 * carries the two ids at the top level, but the command layer refuses a body that
 * names them, so a regression here would look correct next to the recording and
 * fail against a real engine.
 */

import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createConversationStarter, mapRuntimeStart } from "../conversation-start.js";
import { dispositionOf, mapInputAccepted, sendMessage } from "../conversation-send.js";

/** One recorded scenario, whose `msg` fields are the frames as the engine wrote them. */
function recording(name: string): { readonly dir: string; readonly msg: unknown }[] {
  const text = readFileSync(
    fileURLToPath(
      new URL(`../../../../../../fixtures/engine/recordings/${name}.jsonl`, import.meta.url),
    ),
    "utf8",
  );

  return text
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line): unknown => JSON.parse(line))
    .filter((row): row is { readonly dir: string; readonly msg: unknown } => !isHeader(row));
}

/** @param row one recorded line @returns whether it is the file's header, not a frame */
function isHeader(row: unknown): boolean {
  return typeof row === "object" && row !== null && "schemaVersion" in row;
}

/** The recorded `runtime_start` answer. */
const START_REPLY = recording("user-message").find(
  (row) => (row.msg as { type?: string }).type === "runtime_start_response",
)?.msg;

/** The recorded `input` answer. */
const ACCEPTED = recording("user-message").find(
  (row) => (row.msg as { type?: string }).type === "input_accepted",
)?.msg;

/** An `answered` reply carrying one payload. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/** The recorder's frame minus the envelope fields the reader strips. */
function payloadOf(frame: unknown): unknown {
  const { type, request_id, success, ...rest } = frame as Record<string, unknown>;

  void type;
  void request_id;
  void success;

  return rest;
}

/** The agent the recorded reply names, read out of the frame rather than typed twice. */
const RECORDED_AGENT = (payloadOf(START_REPLY) as { runtime: { agent_id: string } }).runtime
  .agent_id;

/** One field read off the single call a fake command path received. */
function bodyOf(invoke: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = invoke.mock.calls[0]?.[0] as CommandCall | undefined;

  return call?.body ?? {};
}

/** The scope the single call carried. */
function scopeOf(invoke: ReturnType<typeof vi.fn>): Record<string, unknown> | undefined {
  const call = invoke.mock.calls[0]?.[0] as CommandCall | undefined;

  return call?.runtime as Record<string, unknown> | undefined;
}

describe("mapRuntimeStart", () => {
  it("reads the agent id from the runtime scope the engine answered", () => {
    const result = mapRuntimeStart(answered(payloadOf(START_REPLY)), {
      known: null,
      conversationId: "default",
    });

    expect(result).toEqual({
      ok: true,
      pair: { agentId: RECORDED_AGENT, conversationId: "default" },
      createdAgent: true,
    });
  });

  it("falls back to the caller's agent when the reply names none", () => {
    // A bind-only call: the caller supplied the id, so a reply that only echoes the
    // conversation is still an answer about that pair.
    const result = mapRuntimeStart(answered({ runtime: { agent_id: null } }), {
      known: { agentId: "agent-known", conversationId: "default" },
      conversationId: "default",
    });

    expect(result).toMatchObject({ ok: true, pair: { agentId: "agent-known" } });
  });

  it("refuses a reply that names no agent at all", () => {
    const result = mapRuntimeStart(answered({ runtime: { conversation_id: "default" } }), {
      known: null,
      conversationId: "default",
    });

    expect(result).toMatchObject({ ok: false, code: "MALFORMED_RESPONSE" });
  });

  it("carries the engine's own sentence out of a refusal", () => {
    const result = mapRuntimeStart(
      { ok: false, code: "REJECTED", detail: "engine refused", engineText: "no such agent" },
      { known: null, conversationId: "default" },
    );

    expect(result).toEqual({
      ok: false,
      code: "REJECTED",
      engineText: "no such agent",
      detail: "engine refused",
    });
  });

  it("reports a written-but-unanswered switch as a failure", () => {
    const result = mapRuntimeStart(
      { ok: true, completion: "accepted" },
      {
        known: null,
        conversationId: "default",
      },
    );

    expect(result).toMatchObject({ ok: false, code: "MALFORMED_RESPONSE" });
  });

  it("does not claim a creation the engine did not report", () => {
    const result = mapRuntimeStart(answered({ runtime: { agent_id: "agent-a" } }), {
      known: { agentId: "agent-a", conversationId: "default" },
      conversationId: "default",
    });

    expect(result).toMatchObject({ ok: true, createdAgent: false });
  });
});

describe("createConversationStarter", () => {
  it("bootstraps an agent when the engine named none", async () => {
    const invoke = vi.fn(async () => answered(payloadOf(START_REPLY)));
    const starter = createConversationStarter({ invoke: invoke as never });

    const result = await starter.ensure(null);

    expect(result).toMatchObject({ ok: true, createdAgent: true });
    expect(invoke).toHaveBeenCalledTimes(1);

    const body = bodyOf(invoke);

    expect(body).toHaveProperty("create_agent");
    expect(body["create_agent"]).toMatchObject({
      memfs: false,
      body: { name: "Haruyuki", model: "deepseek/deepseek-flash" },
    });
  });

  it("binds without creating when the engine already listed an agent", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-known" } }));
    const starter = createConversationStarter({ invoke: invoke as never });

    const result = await starter.ensure({ agentId: "agent-known", conversationId: "default" });

    expect(result).toMatchObject({ ok: true, pair: { agentId: "agent-known" } });
    expect(bodyOf(invoke)).not.toHaveProperty("create_agent");
  });

  it("keeps the scope out of the body, because the command layer refuses it there", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-a" } }));
    const starter = createConversationStarter({ invoke: invoke as never });

    await starter.ensure({ agentId: "agent-a", conversationId: "default" });

    const body = bodyOf(invoke);

    expect(body).not.toHaveProperty("conversation_id");
    expect(body).not.toHaveProperty("agent_id");
    expect(scopeOf(invoke)).toEqual({ agent_id: "agent-a", conversation_id: "default" });
  });

  it("binds once for repeated sends into the same pair", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-a" } }));
    const starter = createConversationStarter({ invoke: invoke as never });
    const pair = { agentId: "agent-a", conversationId: "default" };

    await starter.ensure(pair);
    await starter.ensure(pair);
    await starter.ensure(null);

    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("shares one in-flight bind between two racing sends", async () => {
    const invoke = vi.fn(async () => answered(payloadOf(START_REPLY)));
    const starter = createConversationStarter({ invoke: invoke as never });

    const [first, second] = await Promise.all([starter.ensure(null), starter.ensure(null)]);

    // One agent, not two: a racing pair of sends must not bootstrap twice.
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
  });

  it("asks again for a different agent than the one it bound", async () => {
    const invoke = vi.fn(async (call: CommandCall) => {
      const agentId = (call.runtime as { agent_id: string }).agent_id;

      return answered({ runtime: { agent_id: agentId } });
    });
    const starter = createConversationStarter({ invoke: invoke as never });

    await starter.ensure({ agentId: "agent-a", conversationId: "default" });
    await starter.ensure({ agentId: "agent-b", conversationId: "default" });

    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("does not remember a failed bind", async () => {
    const invoke = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, code: "COMMAND_BAD_PAYLOAD" })
      .mockResolvedValueOnce(answered({ runtime: { agent_id: "agent-a" } }));
    const starter = createConversationStarter({ invoke: invoke as never });

    await expect(starter.ensure(null)).resolves.toMatchObject({ ok: false });
    await expect(starter.ensure(null)).resolves.toMatchObject({ ok: true });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("reports a throwing command path as an unanswered question", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("channel gone");
    });
    const starter = createConversationStarter({ invoke: invoke as never });

    await expect(starter.ensure(null)).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("asks the engine to hand back the approvals it is still holding", async () => {
    // The engine keeps a turn's pending approvals across a reconnect, but a bind
    // that does not ask for them is answered with an empty set: a restarted shell
    // drew a turn that was visibly waiting and offered nothing to answer. The flag
    // travels on the same payload object as the permission mode, so this pins the
    // value and that it is set at all - the pair below pins where it lands.
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-a" } }));
    const starter = createConversationStarter({ invoke: invoke as never });

    await starter.ensure({ agentId: "agent-a", conversationId: "default" });

    expect(bodyOf(invoke)["recover_approvals"]).toBe(true);
  });

  it("puts recover_approvals where the permission mode goes, not inside the scope", async () => {
    // The scope carries the two ids and nothing else. A flag written into it
    // instead of onto the payload is not an error at run time and nothing says
    // anything: the engine simply never reads it, which is indistinguishable from
    // never having sent it. Asserting the absence is what makes that visible.
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-a" } }));
    const starter = createConversationStarter({ invoke: invoke as never });

    await starter.ensure({ agentId: "agent-a", conversationId: "default" });

    expect(scopeOf(invoke)).not.toHaveProperty("recover_approvals");
    expect(scopeOf(invoke)).toEqual({ agent_id: "agent-a", conversation_id: "default" });
  });
});

describe("sendMessage", () => {
  it("sends the recorded payload shape with the ids as the scope", async () => {
    const invoke = vi.fn(async () => answered(payloadOf(ACCEPTED)));

    await sendMessage(invoke as never, {
      agentId: RECORDED_AGENT,
      conversationId: "default",
      text: "Reply with exactly one word: ok",
    });

    const body = bodyOf(invoke);

    expect(body).toEqual({
      payload: {
        kind: "create_message",
        messages: [{ role: "user", content: "Reply with exactly one word: ok" }],
      },
    });
    expect(body).not.toHaveProperty("conversation_id");
    expect(body).not.toHaveProperty("agent_id");
    expect(scopeOf(invoke)).toEqual({ agent_id: RECORDED_AGENT, conversation_id: "default" });
  });

  it("reads the disposition the engine stated", async () => {
    const invoke = vi.fn(async () => answered(payloadOf(ACCEPTED)));

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "hi" }),
    ).resolves.toEqual({ ok: true, disposition: "started" });
  });

  it("reports a queued message as queued", async () => {
    const invoke = vi.fn(async () => answered({ accepted: true, disposition: "queued" }));

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "hi" }),
    ).resolves.toEqual({ ok: true, disposition: "queued" });
  });

  it("does not guess a disposition the engine did not state", async () => {
    const invoke = vi.fn(async () => answered({}));

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "hi" }),
    ).resolves.toEqual({ ok: true, disposition: "unknown" });
  });

  it("refuses blank text without touching the wire", async () => {
    const invoke = vi.fn(async () => answered({}));

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "  \n\t " }),
    ).resolves.toMatchObject({ ok: false, code: "COMMAND_BAD_PAYLOAD" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps the engine's sentence when the send is refused", async () => {
    const invoke = vi.fn(async () => ({
      ok: false as const,
      code: "REJECTED" as const,
      engineText: "runtime is not started",
    }));

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "hi" }),
    ).resolves.toEqual({
      ok: false,
      code: "REJECTED",
      engineText: "runtime is not started",
      detail: null,
    });
  });

  it("reports a throwing command path as an unanswered send", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("channel gone");
    });

    await expect(
      sendMessage(invoke as never, { agentId: "a", conversationId: "default", text: "hi" }),
    ).resolves.toMatchObject({ ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE" });
  });
});

describe("mapInputAccepted", () => {
  it("does not claim a disposition a written-but-unanswered send never stated", () => {
    expect(mapInputAccepted({ ok: true, completion: "accepted" })).toEqual({
      ok: true,
      disposition: "unknown",
    });
  });

  it("falls back to this side's detail when the engine gave none", () => {
    expect(mapInputAccepted({ ok: false, code: "TIMEOUT", detail: "expired" })).toEqual({
      ok: false,
      code: "TIMEOUT",
      engineText: null,
      detail: "expired",
    });
  });
});

describe("dispositionOf", () => {
  it.each([undefined, null, 42, "started", [], {}] as const)(
    "answers unknown for %s rather than guessing",
    (value) => {
      expect(dispositionOf(value)).toBe("unknown");
    },
  );

  it("reads the two dispositions the engine states", () => {
    expect(dispositionOf({ disposition: "started" })).toBe("started");
    expect(dispositionOf({ disposition: "queued" })).toBe("queued");
  });
});
