/**
 * The generic command channel must not become a second settings route.
 *
 * The settings page reaches the engine through its own IPC channel, where the
 * main process checks sender, scope and connection generation. These cases pin
 * the other half: a capability whose only owner is a settings action is refused
 * on `commandInvoke`, while the Composer's send/abort and the list/history paths
 * still reach the authorisation behind the gate.
 */

import { describe, expect, it, vi, type Mock } from "vitest";

import type { CommandReply } from "@haruyuki/core";
import { SETTINGS_ROUTE_CAPABILITIES } from "@haruyuki/core";

import { createSettingsCapabilityGuard } from "../settings-capabilities.js";
import type { CommandAuthorizeRequest } from "../register.js";

/** One inbound call at the gate; the sender is irrelevant to this check. */
function question(capability: string): CommandAuthorizeRequest {
  return {
    sender: { id: "window" },
    call: { capability, body: {} },
    binding: null,
  };
}

/** An inner authorisation that allows everything and records what it saw. */
function allowAll(): {
  readonly inner: Mock;
  readonly authorize: ReturnType<typeof createSettingsCapabilityGuard>;
} {
  const inner = vi.fn((): CommandReply | null => null);

  return { inner, authorize: createSettingsCapabilityGuard(inner) };
}

describe("settings capability guard", () => {
  it("refuses every settings-only capability before the inner authorisation", () => {
    const { inner, authorize } = allowAll();

    for (const capability of SETTINGS_ROUTE_CAPABILITIES) {
      expect(authorize(question(capability))).toMatchObject({
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
      });
    }

    expect(inner).not.toHaveBeenCalled();
  });

  it("keeps the composer, list and history capabilities on their existing path", () => {
    const { inner, authorize } = allowAll();

    for (const capability of [
      "message.send",
      "message.abort",
      "message.list",
      "conversation.list",
      "agent.list",
      "conversation.reload",
    ]) {
      expect(authorize(question(capability))).toBeNull();
    }

    expect(inner).toHaveBeenCalledTimes(6);
  });

  it("refuses the hidden-only identity selector but keeps history reads", () => {
    const { inner, authorize } = allowAll();

    expect(authorize(question("conversation.get"))).toMatchObject({
      ok: false,
      code: "COMMAND_CAPABILITY_UNAVAILABLE",
    });
    expect(authorize(question("message.list"))).toBeNull();
    expect(authorize(question("conversation.list"))).toBeNull();
    expect(inner).toHaveBeenCalledTimes(2);
  });

  it.each(["hidden_only", "include_hidden"])(
    "refuses %s while ordinary listing stays generic",
    (selector) => {
      const { inner, authorize } = allowAll();
      const ordinary = {
        sender: { id: "window" },
        call: {
          capability: "conversation.list",
          body: { query: { agent_id: "agent-1" } },
        },
        binding: null,
      };

      expect(
        authorize({
          sender: { id: "window" },
          call: {
            capability: "conversation.list",
            body: { query: { agent_id: "agent-1", [selector]: true } },
          },
          binding: null,
        }),
      ).toMatchObject({ ok: false, code: "COMMAND_CAPABILITY_UNAVAILABLE" });
      expect(inner).not.toHaveBeenCalled();

      expect(authorize(ordinary)).toBeNull();
      expect(inner).toHaveBeenCalledOnce();
    },
  );

  it("refuses every generic agent mutator but keeps the agent listing", () => {
    const { inner, authorize } = allowAll();

    for (const capability of [
      "agent.create",
      "agent.createPreset",
      "agent.delete",
      "agent.secretApply",
      "agent.update",
    ]) {
      expect(authorize(question(capability))).toMatchObject({
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
      });
    }

    expect(inner).not.toHaveBeenCalled();
    expect(authorize(question("agent.list"))).toBeNull();
    expect(inner).toHaveBeenCalledOnce();
  });

  it("lets a malformed call reach the authorisation that owns the envelope", () => {
    const { inner, authorize } = allowAll();

    expect(authorize({ sender: null, call: { body: {} }, binding: null })).toBeNull();
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("does not mistake a body field for the capability name", () => {
    const { inner, authorize } = allowAll();

    expect(
      authorize({
        sender: null,
        call: { capability: "message.send", body: { capability: "provider.connect" } },
        binding: null,
      }),
    ).toBeNull();
    expect(inner).toHaveBeenCalledTimes(1);
  });
});
