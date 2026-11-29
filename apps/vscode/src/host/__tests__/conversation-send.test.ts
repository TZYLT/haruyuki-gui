/**
 * The panel's send path: one runtime bind, then one message per click.
 *
 * The claims pinned here are the ones that fail silently otherwise: the bind
 * precedes the send, a fresh home bootstraps exactly one agent, a second click does
 * not start a second runtime, and every refusal carries the engine's own sentence
 * back to the caller.
 *
 * The fixture is the recorded engine's own frames. The body assertions are the
 * load-bearing ones: the measured frame carries the ids at the top level, while the
 * command layer builds them from the call's scope and refuses a body that names
 * them -- a request written to match the recording field for field would look right
 * next to the fixture and be refused by a real engine.
 */

import { fileURLToPath } from "node:url";

import { readFileSync } from "node:fs";

import { describe, expect, it, vi } from "vitest";

import type { CommandCall, CommandReply } from "@haruyuki/core";

import { createPanelSender, dispositionOf, mapAccepted, mapStart } from "../conversation-send.js";

/** The recorded frames of one scenario, without the file's header line. */
function recording(name: string): { readonly dir: string; readonly msg: unknown }[] {
  const text = readFileSync(
    fileURLToPath(
      new URL(`../../../../../fixtures/engine/recordings/${name}.jsonl`, import.meta.url),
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

/** The recorder's frame minus the envelope fields the frame reader strips. */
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

/** One field read off the first call a fake command path received. */
function bodyOf(invoke: ReturnType<typeof vi.fn>): Record<string, unknown> {
  const call = invoke.mock.calls[0]?.[0] as CommandCall | undefined;

  return call?.body ?? {};
}

/** The scope the first call carried. */
function scopeOf(invoke: ReturnType<typeof vi.fn>): Record<string, unknown> | undefined {
  const call = invoke.mock.calls[0]?.[0] as CommandCall | undefined;

  return call?.runtime as Record<string, unknown> | undefined;
}

/** The capabilities a fake command path was asked for, in order. */
function asked(invoke: ReturnType<typeof vi.fn>): string[] {
  return invoke.mock.calls.map(([call]) => (call as CommandCall).capability);
}

describe("mapStart", () => {
  it("reads the agent id from the runtime scope the engine answered", () => {
    expect(
      mapStart(answered(payloadOf(START_REPLY)), { known: null, conversationId: "default" }),
    ).toEqual({
      ok: true,
      pair: { agentId: RECORDED_AGENT, conversationId: "default" },
      createdAgent: true,
    });
  });

  it("falls back to the caller's agent when the reply names none", () => {
    expect(
      mapStart(answered({ runtime: { agent_id: null } }), {
        known: { agentId: "agent-known", conversationId: "default" },
        conversationId: "default",
      }),
    ).toMatchObject({ ok: true, pair: { agentId: "agent-known" } });
  });

  it("refuses a reply that names no agent at all", () => {
    expect(
      mapStart(answered({ runtime: { conversation_id: "default" } }), {
        known: null,
        conversationId: "default",
      }),
    ).toMatchObject({ ok: false, code: "MALFORMED_RESPONSE" });
  });

  it("carries the engine's own sentence out of a refusal", () => {
    expect(
      mapStart(
        { ok: false, code: "REJECTED", detail: "engine refused", engineText: "no such agent" },
        { known: null, conversationId: "default" },
      ),
    ).toEqual({
      ok: false,
      code: "REJECTED",
      engineText: "no such agent",
      detail: "engine refused",
    });
  });

  it("does not claim a creation the engine did not report", () => {
    expect(
      mapStart(answered({ runtime: { agent_id: "agent-a" } }), {
        known: { agentId: "agent-a", conversationId: "default" },
        conversationId: "default",
      }),
    ).toMatchObject({ ok: true, createdAgent: false });
  });
});

describe("mapAccepted", () => {
  it("reads the disposition the recorded acknowledgement states", () => {
    expect(mapAccepted(answered(payloadOf(ACCEPTED)))).toEqual({
      ok: true,
      disposition: "started",
    });
  });

  it("keeps the engine's sentence when the send is refused", () => {
    expect(mapAccepted({ ok: false, code: "TIMEOUT", engineText: "turn took too long" })).toEqual({
      ok: false,
      code: "TIMEOUT",
      engineText: "turn took too long",
      detail: null,
    });
  });
});

describe("dispositionOf", () => {
  it.each([undefined, null, 7, "queued", [], {}] as const)(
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

describe("createPanelSender", () => {
  it("binds a runtime before the message, with the ids as the call's scope", async () => {
    const invoke = vi.fn(async (call: CommandCall) => {
      if (call.capability === "conversation.switch") {
        return answered({
          runtime: { agent_id: "agent-new", conversation_id: "default" },
          mode_applied: true,
        });
      }

      return answered(payloadOf(ACCEPTED));
    });

    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello")).resolves.toEqual({ ok: true, disposition: "started" });
    expect(asked(invoke)).toEqual(["conversation.switch", "message.send"]);

    const [startCall, sendCall] = invoke.mock.calls.map(([call]) => call as CommandCall);

    expect(startCall?.body).not.toHaveProperty("conversation_id");
    expect(startCall?.body).not.toHaveProperty("agent_id");
    expect(startCall?.runtime).toEqual({ agent_id: null, conversation_id: "default" });

    expect(sendCall?.body).toEqual({
      payload: { kind: "create_message", messages: [{ role: "user", content: "hello" }] },
    });
    expect(sendCall?.body).not.toHaveProperty("agent_id");
    expect(sendCall?.runtime).toEqual({ agent_id: "agent-new", conversation_id: "default" });
  });

  it("bootstraps one agent for a fresh home", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new" }, mode_applied: true }),
    );
    const sender = createPanelSender({ invoke: invoke as never });

    const started = await sender.start(null);

    expect(started).toMatchObject({ ok: true });
    expect(bodyOf(invoke)["create_agent"]).toMatchObject({
      memfs: false,
      body: { name: "Haruyuki", model: "deepseek/deepseek-flash" },
    });
  });

  it("binds without creating when the feed resolved an agent", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-known" } }));
    const sender = createPanelSender({ invoke: invoke as never });

    await sender.start({ agentId: "agent-known", conversationId: "default" });

    expect(bodyOf(invoke)).not.toHaveProperty("create_agent");
    expect(scopeOf(invoke)).toEqual({ agent_id: "agent-known", conversation_id: "default" });
  });

  it("sets one explicit tier for a fresh agent, and leaves it out of a rebind", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-known" } }));
    const sender = createPanelSender({ invoke: invoke as never });

    await sender.start(null);
    expect(bodyOf(invoke)).toMatchObject({ mode: "standard" });
    expect(bodyOf(invoke)).toHaveProperty("recover_approvals", true);

    // A separate sender: the first one has bound this pair and would answer
    // from its cache without issuing the rebind this case is about.
    const rebinding = createPanelSender({ invoke: invoke as never });
    invoke.mockClear();
    await rebinding.start({ agentId: "agent-known", conversationId: "default" });

    // The rebind path must not overwrite the reader's saved tier. Omitting the
    // field is the engine's "keep what is stored" instruction; sending the
    // build's default here would silently reset it on every panel open.
    expect(bodyOf(invoke)).not.toHaveProperty("mode");
    expect(bodyOf(invoke)).toHaveProperty("recover_approvals", true);
  });

  it("binds a newly created known pair with standard and leaves an existing one alone", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-new" } }));

    // The settings page created this agent just now: there is no saved tier to
    // preserve, so the first Composer bind must name the safe starting tier.
    const created = createPanelSender({ invoke: invoke as never });
    await created.start({
      agentId: "agent-new",
      conversationId: "default",
      permissionMode: "standard",
    });

    expect(bodyOf(invoke)).toHaveProperty("mode", "standard");

    // A pair restored from history carries no `permissionMode`; omitting the
    // field is the engine's "keep what is stored" instruction.
    const existing = createPanelSender({ invoke: invoke as never });
    invoke.mockClear();
    await existing.start({ agentId: "agent-old", conversationId: "default" });

    expect(bodyOf(invoke)).not.toHaveProperty("mode");
  });

  it("asks the marker at bind time, then leaves the tier alone", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new" }, mode_applied: true }),
    );
    const finish = vi.fn(async () => true);
    const begin = vi
      .fn()
      .mockResolvedValueOnce({ mode: "standard" as const, finish })
      .mockResolvedValueOnce({ mode: undefined, finish });
    const firstTier = { add: async () => true, begin };

    const sender = createPanelSender({
      invoke: invoke as never,
      firstTier,
    });

    await sender.start({ agentId: "agent-new", conversationId: "default" });
    expect(bodyOf(invoke)).toHaveProperty("mode", "standard");
    expect(finish).toHaveBeenCalledWith(true);

    // The second bind is a different panel after the first verified. Its
    // marker is gone, so no mode is sent and a chosen tier survives.
    const later = createPanelSender({
      invoke: invoke as never,
      firstTier,
    });
    invoke.mockClear();
    await later.start({ agentId: "agent-new", conversationId: "default" });
    expect(bodyOf(invoke)).not.toHaveProperty("mode");
  });

  it("fails the bind when the safe-tier marker cannot be cleared", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new" }, mode_applied: true }),
    );
    const finish = vi.fn(async () => false);
    const sender = createPanelSender({
      invoke: invoke as never,
      firstTier: {
        add: async () => true,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    // The runtime exists, but no pair is exposed: a restart must not apply the
    // still-present marker over a tier the reader changes later.
    expect(started).toMatchObject({ ok: false });
    expect(finish).toHaveBeenCalledWith(true);
  });

  it("rejects a positive envelope that reports the mode write did not land", async () => {
    const invoke = vi.fn(async () =>
      answered({
        runtime: { agent_id: "agent-new", conversation_id: "default" },
        mode_applied: false,
      }),
    );
    const finish = vi.fn(async () => true);
    const add = vi.fn(async () => true);
    const sender = createPanelSender({
      invoke: invoke as never,
      firstTier: {
        add,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: false, code: "REJECTED" });
    expect(finish).toHaveBeenCalledWith(false);
    expect(finish).not.toHaveBeenCalledWith(true);
    expect(add).not.toHaveBeenCalled();
  });

  it("uses a scoped readback when the envelope omits mode proof", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new", conversation_id: "default" } }),
    );
    const finish = vi.fn(async () => true);
    const verifyMode = vi.fn(async () => "standard" as const);
    const sender = createPanelSender({
      invoke: invoke as never,
      verifyMode,
      firstTier: {
        add: async () => true,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: true });
    expect(verifyMode).toHaveBeenCalledWith({
      agentId: "agent-new",
      conversationId: "default",
    });
    expect(finish).toHaveBeenCalledWith(true);
  });

  it("refuses a positive envelope with no mode proof", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new", conversation_id: "default" } }),
    );
    const finish = vi.fn(async () => true);
    const sender = createPanelSender({
      invoke: invoke as never,
      firstTier: {
        add: async () => true,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: false, code: "REJECTED" });
    expect(finish).toHaveBeenCalledWith(false);
  });

  it("fences the bind before the engine call when the home changes", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new" }, mode_applied: true }),
    );
    const finish = vi.fn(async () => true);
    const sender = createPanelSender({
      invoke: invoke as never,
      fence: { capture: () => "old", current: () => false },
      firstTier: {
        add: async () => true,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: false, code: "REJECTED" });
    expect(invoke).not.toHaveBeenCalled();
    expect(finish).toHaveBeenCalledWith(false);
  });

  it("does not clear the marker when the home changes before the reply is verified", async () => {
    const invoke = vi.fn(async () =>
      answered({ runtime: { agent_id: "agent-new" }, mode_applied: true }),
    );
    const finish = vi.fn(async () => true);
    let checks = 0;
    const sender = createPanelSender({
      invoke: invoke as never,
      fence: {
        capture: () => "token",
        current: () => {
          checks += 1;
          return checks === 1;
        },
      },
      firstTier: {
        add: async () => true,
        begin: async () => ({ mode: "standard" as const, finish }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: false, code: "REJECTED" });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(finish).toHaveBeenCalledWith(false);
    expect(finish).not.toHaveBeenCalledWith(true);
  });

  it("refuses the bind before the engine call when the marker is unreadable", async () => {
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-new" } }));
    const sender = createPanelSender({
      invoke: invoke as never,
      firstTier: {
        add: async () => true,
        begin: async () => ({
          mode: undefined,
          refusal: "the created-agent marker file is unreadable",
          finish: async () => true,
        }),
      },
    });

    const started = await sender.start({ agentId: "agent-new", conversationId: "default" });

    expect(started).toMatchObject({ ok: false, code: "REJECTED" });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("binds once for repeated sends", async () => {
    const invoke = vi.fn(async (call: CommandCall) =>
      call.capability === "conversation.switch"
        ? answered({ runtime: { agent_id: "agent-new" }, mode_applied: true })
        : answered({ disposition: "started" }),
    );
    const sender = createPanelSender({ invoke: invoke as never });

    await sender.send("one");
    await sender.send("two");

    expect(asked(invoke).filter((capability) => capability === "conversation.switch")).toHaveLength(
      1,
    );
  });

  it("shares one in-flight bind between two racing sends", async () => {
    const invoke = vi.fn(async (call: CommandCall) =>
      call.capability === "conversation.switch"
        ? answered({ runtime: { agent_id: "agent-new" }, mode_applied: true })
        : answered({ disposition: "started" }),
    );
    const sender = createPanelSender({ invoke: invoke as never });

    await Promise.all([sender.send("one"), sender.send("two")]);

    // One agent, not two: a racing pair of clicks must not bootstrap twice.
    expect(asked(invoke).filter((capability) => capability === "conversation.switch")).toHaveLength(
      1,
    );
  });

  it("refuses blank text without touching the wire", async () => {
    const invoke = vi.fn(async () => answered({}));
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send(" \t\n ")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_BAD_PAYLOAD",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("returns a failed bind instead of sending anyway", async () => {
    const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
      if (call.capability === "conversation.switch") {
        return { ok: false, code: "REJECTED", engineText: "home is not writable" };
      }

      return answered({});
    });
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello")).resolves.toMatchObject({
      ok: false,
      code: "REJECTED",
      engineText: "home is not writable",
    });
    expect(asked(invoke)).not.toContain("message.send");
  });

  it("reports a throwing command path as an unanswered call", async () => {
    const invoke = vi.fn(async () => {
      throw new Error("pipe closed");
    });
    const sender = createPanelSender({ invoke: invoke as never });

    await expect(sender.send("hello")).resolves.toMatchObject({
      ok: false,
      code: "COMMAND_CHANNEL_UNAVAILABLE",
    });
  });

  it("tells the diagnostic sink which code a bind failed with", async () => {
    const events: string[] = [];
    const sender = createPanelSender({
      invoke: async () => ({ ok: false, code: "NOT_CONNECTED" }),
      log: (code) => events.push(code),
    });

    await sender.send("hello");

    expect(events).toEqual(["CONVERSATION_START_FAILED"]);
  });

  it("asks the engine to hand back the approvals it is still holding", async () => {
    // The engine keeps a turn's pending approvals across a reconnect, but a bind
    // that does not ask for them is answered with an empty set: a restored panel
    // drew a turn that was visibly waiting and offered nothing to answer. The flag
    // rides on the same payload object as the permission mode.
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-new" } }));
    const sender = createPanelSender({ invoke: invoke as never });

    await sender.send("hello");

    expect(bodyOf(invoke)["recover_approvals"]).toBe(true);
  });

  it("puts recover_approvals where the permission mode goes, not inside the scope", async () => {
    // The scope carries the two ids and nothing else. Written into it instead of
    // onto the payload, the flag is not an error at run time and nothing says
    // anything: the engine never reads it, which is indistinguishable from never
    // having sent it. The absence assertion is what makes that state visible.
    const invoke = vi.fn(async () => answered({ runtime: { agent_id: "agent-new" } }));
    const sender = createPanelSender({ invoke: invoke as never });

    await sender.send("hello");

    expect(scopeOf(invoke)).not.toHaveProperty("recover_approvals");
    expect(scopeOf(invoke)).toEqual({ agent_id: null, conversation_id: "default" });
  });
});
