import { describe, expect, it, vi } from "vitest";

import type { CommandReply } from "../command/types.js";
import {
  listConversationModels,
  modelSelectionOf,
  readConversationModel,
  writeConversationModel,
  type ConversationModelInvoker,
} from "./model.js";

const AGENT = "agent-one";
const CONVERSATION = "conversation-one";
const MODEL = "deepseek/deepseek-flash";

function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

describe("conversation model reading", () => {
  it("keeps the catalogue's exact ids for reasoning variants", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue(
      answered({
        entries: [
          {
            id: "flash-none",
            handle: MODEL,
            label: "Flash",
            updateArgs: { reasoning_effort: "none" },
          },
          {
            id: "flash-max",
            handle: MODEL,
            label: "Flash",
            updateArgs: { reasoning_effort: "max" },
          },
          { id: "nameless" },
        ],
      }),
    );

    await expect(listConversationModels(invoke)).resolves.toEqual({
      ok: true,
      value: [
        {
          id: "flash-none",
          handle: MODEL,
          label: "Flash",
          effort: "none",
          effortOverrides: [],
          isDefault: false,
        },
        {
          id: "flash-max",
          handle: MODEL,
          label: "Flash",
          effort: "max",
          effortOverrides: [],
          isDefault: false,
        },
      ],
    });
    expect(invoke).toHaveBeenCalledWith({ capability: "model.list", body: {} });
  });

  it("offers an explicit effort only for families that accept an override", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue(
      answered({
        entries: [
          {
            id: "proxy",
            handle: "proxy/model",
            label: "Proxy",
            isDefault: true,
            updateArgs: { openai_compatible_proxy: true },
          },
          {
            id: "oauth",
            handle: "oauth/model",
            label: "OAuth",
            updateArgs: { provider_type: "chatgpt_oauth" },
          },
        ],
      }),
    );
    const reply = await listConversationModels(invoke);

    if (!reply.ok) throw new Error("expected a catalogue");

    expect(reply.value[0]?.effortOverrides[0]).toBeNull();
    expect(reply.value[0]?.isDefault).toBe(true);
    expect(reply.value[1]?.effortOverrides[0]).toBeNull();
  });

  it("reads an ordinary conversation's own model and effort", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue(
      answered({
        conversation: {
          id: CONVERSATION,
          agent_id: AGENT,
          model: MODEL,
          model_settings: { reasoning: { reasoning_effort: "max" } },
        },
      }),
    );

    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }),
    ).resolves.toEqual({
      ok: true,
      value: { handle: MODEL, effort: "max", scope: "conversation" },
    });
    expect(invoke).toHaveBeenCalledWith({
      capability: "conversation.get",
      body: { conversation_id: CONVERSATION },
    });
  });

  it("reads the implicit default conversation from the agent and marks it agent-scoped", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue(
      answered({
        agent: {
          id: AGENT,
          model: MODEL,
          model_settings: { reasoning: { reasoning_effort: "high" } },
        },
      }),
    );

    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: "default" }),
    ).resolves.toEqual({ ok: true, value: { handle: MODEL, effort: "high", scope: "agent" } });
    expect(invoke).toHaveBeenCalledExactlyOnceWith({
      capability: "agent.get",
      body: { agent_id: AGENT },
    });
  });

  it("falls back to the older direct runtime's llm_config", async () => {
    const invoke = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValueOnce(
        answered({ conversation: { id: CONVERSATION, agent_id: AGENT, model: null } }),
      )
      .mockResolvedValueOnce(
        answered({
          agent: { id: AGENT, llm_config: { model: MODEL, reasoning_effort: "low" } },
        }),
      );

    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }),
    ).resolves.toEqual({
      ok: true,
      value: { handle: MODEL, effort: "low", scope: "conversation" },
    });
  });

  it("refuses a reading about another conversation or agent", async () => {
    const otherConversation = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValue(answered({ conversation: { id: "other", agent_id: AGENT } }));
    const otherAgent = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValue(answered({ agent: { id: "other" } }));

    await expect(
      readConversationModel(otherConversation, {
        agentId: AGENT,
        conversationId: CONVERSATION,
      }),
    ).resolves.toEqual({
      ok: false,
      reason: "The engine did not return the conversation this pane shows.",
    });
    await expect(
      readConversationModel(otherAgent, { agentId: AGENT, conversationId: "default" }),
    ).resolves.toEqual({
      ok: false,
      reason: "The engine did not return the agent this pane shows.",
    });
  });

  it("does not report an unanswered command as a reading", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue({
      ok: true,
      completion: "accepted",
    });

    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: "default" }),
    ).resolves.toEqual({ ok: false, reason: "The engine did not confirm the request." });
  });
});

describe("conversation model writing", () => {
  const selection = {
    model_id: "flash-max",
    model_handle: MODEL,
    reasoning_effort: "max" as const,
  };

  it("confirms the scope the engine reports and re-reads the same conversation", async () => {
    const invoke = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValueOnce(answered({ applied_to: "conversation", model_handle: MODEL }))
      .mockResolvedValueOnce(
        answered({
          conversation: {
            id: CONVERSATION,
            agent_id: AGENT,
            model: MODEL,
            model_settings: { reasoning: { reasoning_effort: "max" } },
          },
        }),
      );

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }, selection),
    ).resolves.toEqual({
      ok: true,
      value: { handle: MODEL, effort: "max", scope: "conversation" },
    });
    expect(invoke.mock.calls.map(([call]) => call)).toEqual([
      {
        capability: "model.update",
        body: { payload: selection },
        runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      },
      { capability: "conversation.get", body: { conversation_id: CONVERSATION } },
    ]);
  });

  it("expects the agent write when the pane shows the implicit default conversation", async () => {
    const invoke = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValueOnce(answered({ applied_to: "agent", model_handle: MODEL }))
      .mockResolvedValueOnce(answered({ agent: { id: AGENT, model: MODEL } }));

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: "default" }, selection),
    ).resolves.toEqual({ ok: true, value: { handle: MODEL, effort: null, scope: "agent" } });
    expect(invoke.mock.calls[0]?.[0]).toMatchObject({
      runtime: { agent_id: AGENT, conversation_id: "default" },
    });
  });

  it("refuses a write the engine applied to the wrong entity", async () => {
    const invoke = vi
      .fn<ConversationModelInvoker>()
      .mockResolvedValue(answered({ applied_to: "agent", model_handle: MODEL }));

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }, selection),
    ).resolves.toEqual({
      ok: false,
      reason: "The engine did not confirm the model for this scope.",
    });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("reports a moved binding without reading back another binding's model", async () => {
    let current = true;
    const invoke = vi.fn<ConversationModelInvoker>().mockImplementation(async (call) => {
      if (call.capability === "model.update") {
        current = false;

        return answered({ applied_to: "conversation", model_handle: MODEL });
      }

      return answered({ conversation: { id: CONVERSATION, agent_id: AGENT, model: MODEL } });
    });

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }, selection, {
        stillCurrent: () => current,
      }),
    ).resolves.toEqual({ ok: false, reason: "This conversation is no longer bound." });
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it("drops the reading when the binding moved during the read-back", async () => {
    let current = true;
    const invoke = vi.fn<ConversationModelInvoker>().mockImplementation(async (call) => {
      if (call.capability === "model.update")
        return answered({ applied_to: "conversation", model_handle: MODEL });

      current = false;

      return answered({ conversation: { id: CONVERSATION, agent_id: AGENT, model: MODEL } });
    });

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }, selection, {
        stillCurrent: () => current,
      }),
    ).resolves.toEqual({ ok: false, reason: "This conversation is no longer bound." });
  });

  it("carries the engine's own words for a refused write", async () => {
    const invoke = vi.fn<ConversationModelInvoker>().mockResolvedValue({
      ok: false,
      code: "REJECTED",
      engineText: "That model is not available on this endpoint.",
    });

    await expect(
      writeConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }, selection),
    ).resolves.toEqual({
      ok: false,
      reason: "That model is not available on this endpoint.",
    });
  });
});

describe("conversation model selection", () => {
  it("keeps an absent effort, an explicit default, and a named effort apart", () => {
    expect(modelSelectionOf({ model_id: "a", model_handle: MODEL })).toEqual({
      model_id: "a",
      model_handle: MODEL,
    });
    expect(
      modelSelectionOf({ model_id: "a", model_handle: MODEL, reasoning_effort: null }),
    ).toEqual({ model_id: "a", model_handle: MODEL, reasoning_effort: null });
    expect(
      modelSelectionOf({ model_id: "a", model_handle: MODEL, reasoning_effort: "xhigh" }),
    ).toEqual({ model_id: "a", model_handle: MODEL, reasoning_effort: "xhigh" });
  });

  it("refuses a selection the engine could not write", () => {
    expect(modelSelectionOf({ model_handle: MODEL })).toBeNull();
    expect(modelSelectionOf({ model_id: "a" })).toBeNull();
    expect(modelSelectionOf({ model_id: "", model_handle: MODEL })).toBeNull();
    expect(
      modelSelectionOf({ model_id: "a", model_handle: MODEL, reasoning_effort: "enormous" }),
    ).toBeNull();
    expect(modelSelectionOf(null)).toBeNull();
    expect(modelSelectionOf("a")).toBeNull();
  });
});
