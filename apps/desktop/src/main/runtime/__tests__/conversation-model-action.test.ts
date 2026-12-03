import type { IpcMain } from "electron";
import { describe, expect, it, vi } from "vitest";
import type { CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../../shared/bridge.js";
import {
  listConversationModels,
  readConversationModel,
  registerConversationModelIpc,
} from "../conversation-model-action.js";
import { createPaneBindingRegistry, type ConversationCommandInvoker } from "../conversation.js";

const AGENT = "agent-one";
const CONVERSATION = "conversation-one";
const MODEL = "deepseek/deepseek-flash";

function answer(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

describe("conversation model settings", () => {
  it("retains exact model catalogue IDs for reasoning variants", async () => {
    const invoke = vi.fn<ConversationCommandInvoker>().mockResolvedValue(
      answer({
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
        ],
      }),
    );
    const reply = await listConversationModels(invoke);
    expect(invoke).toHaveBeenCalledWith({ capability: "model.list", body: {} });
    expect(reply).toMatchObject({
      ok: true,
      value: [
        { id: "flash-none", effort: "none" },
        { id: "flash-max", effort: "max" },
      ],
    });
  });

  it("shows model inheritance and marks the old direct runtime as agent-scoped", async () => {
    const invoke = vi.fn<ConversationCommandInvoker>().mockImplementation(async (call) =>
      call.capability === "agent.get"
        ? answer({
            agent: {
              id: AGENT,
              model: MODEL,
              model_settings: { reasoning: { reasoning_effort: "high" } },
            },
          })
        : answer({ conversation: { id: CONVERSATION, agent_id: AGENT } }),
    );
    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: CONVERSATION }),
    ).resolves.toEqual({
      ok: true,
      value: { handle: MODEL, effort: "high", scope: "conversation" },
    });
    await expect(
      readConversationModel(invoke, { agentId: AGENT, conversationId: "default" }),
    ).resolves.toEqual({ ok: true, value: { handle: MODEL, effort: "high", scope: "agent" } });
  });

  it("writes through a verified pane token and rereads the same conversation", async () => {
    let generation = 5;
    let invalidate = false;
    const invoke = vi.fn<ConversationCommandInvoker>().mockImplementation(async (call) => {
      if (call.capability === "conversation.list") {
        return answer({ conversations: [{ id: CONVERSATION, agent_id: AGENT }] });
      }
      if (call.capability === "model.update") {
        if (invalidate) generation += 1;
        return answer({ applied_to: "conversation", model_handle: MODEL });
      }
      return answer({
        conversation: {
          id: CONVERSATION,
          agent_id: AGENT,
          model: MODEL,
          model_settings: { reasoning_effort: "max" },
        },
      });
    });
    const bindings = createPaneBindingRegistry({ invoke });
    const result = await bindings.claim({
      senderKey: "window-one",
      generation,
      tabId: "pane",
      agentId: AGENT,
      conversationId: CONVERSATION,
    });
    if (!result.ok) throw new Error("Expected a verified pane");

    const ipc = { handle: vi.fn(), removeHandler: vi.fn() };
    const dispose = registerConversationModelIpc({
      ipc: ipc as unknown as IpcMain,
      bindings,
      ledger: { keyOf: () => "window-one", generationOf: () => 5, dispose: () => undefined },
      invoke,
      generation: () => generation,
    });
    expect(ipc.handle).toHaveBeenCalledWith(
      BRIDGE_CHANNEL_NAMES.conversationModel,
      expect.any(Function),
    );
    const handler = ipc.handle.mock.calls[0]?.[1] as (
      event: unknown,
      value: unknown,
    ) => Promise<unknown>;
    const write = (token: string) =>
      handler(
        { sender: {} },
        { action: "write", token, selection: { model_id: "flash-max", model_handle: MODEL } },
      );
    invoke.mockClear();
    await expect(write("unverified")).resolves.toMatchObject({ ok: false });
    expect(invoke).not.toHaveBeenCalled();

    await expect(write(result.token)).resolves.toEqual({
      ok: true,
      value: { handle: MODEL, effort: "max", scope: "conversation" },
    });
    expect(invoke.mock.calls.map(([call]) => call)).toEqual([
      {
        capability: "model.update",
        body: { payload: { model_id: "flash-max", model_handle: MODEL } },
        runtime: { agent_id: AGENT, conversation_id: CONVERSATION },
      },
      { capability: "conversation.get", body: { conversation_id: CONVERSATION } },
    ]);

    invoke.mockClear();
    invalidate = true;
    await expect(write(result.token)).resolves.toMatchObject({ ok: false });
    expect(invoke.mock.calls.map(([call]) => call.capability)).toEqual(["model.update"]);
    dispose();
    expect(ipc.removeHandler).toHaveBeenCalledWith(BRIDGE_CHANNEL_NAMES.conversationModel);
  });
});

type Handler = (event: unknown, value: unknown) => Promise<unknown>;

/**
 * Register the model channel over one fake invoker and claim a pane for it.
 *
 * @param invoke the command path the handler and the claim both use
 * @returns the registered handler and the verified pane token
 */
async function openChannel(invoke: ConversationCommandInvoker): Promise<{
  readonly handler: Handler;
  readonly token: string;
}> {
  const bindings = createPaneBindingRegistry({ invoke });
  const claimed = await bindings.claim({
    senderKey: "window-one",
    generation: 5,
    tabId: "pane",
    agentId: AGENT,
    conversationId: CONVERSATION,
  });
  if (!claimed.ok) throw new Error("Expected a verified pane");
  const ipc = { handle: vi.fn(), removeHandler: vi.fn() };
  registerConversationModelIpc({
    ipc: ipc as unknown as IpcMain,
    bindings,
    ledger: {
      keyOf: () => "window-one",
      generationOf: () => 5,
      dispose: () => undefined,
    },
    invoke,
    generation: () => 5,
  });
  const handler = ipc.handle.mock.calls[0]?.[1] as Handler;
  return { handler, token: claimed.token };
}

/** The selection every write below asks for. */
const CHOICE = { model_id: "flash-max", model_handle: MODEL };

describe("conversation model IPC failures", () => {
  it("keeps a rejected model write structured instead of rejecting the IPC call", async () => {
    const invoke = vi.fn<ConversationCommandInvoker>().mockImplementation(async (call) => {
      if (call.capability === "conversation.list")
        return answer({ conversations: [{ id: CONVERSATION, agent_id: AGENT }] });
      if (call.capability === "model.update") throw new Error("the pipe closed");

      return answer({});
    });
    const { handler, token } = await openChannel(invoke);

    await expect(
      handler({ sender: {} }, { action: "write", token, selection: CHOICE }),
    ).resolves.toEqual({ ok: false, reason: "the pipe closed" });
  });

  it("keeps a rejected read-back structured instead of rejecting the IPC call", async () => {
    const invoke = vi.fn<ConversationCommandInvoker>().mockImplementation(async (call) => {
      if (call.capability === "conversation.list")
        return answer({ conversations: [{ id: CONVERSATION, agent_id: AGENT }] });
      if (call.capability === "model.update")
        return answer({ applied_to: "conversation", model_handle: MODEL });
      if (call.capability === "conversation.get") throw new Error("the engine went away");

      return answer({});
    });
    const { handler, token } = await openChannel(invoke);

    await expect(
      handler({ sender: {} }, { action: "write", token, selection: CHOICE }),
    ).resolves.toEqual({ ok: false, reason: "the engine went away" });
  });
});
