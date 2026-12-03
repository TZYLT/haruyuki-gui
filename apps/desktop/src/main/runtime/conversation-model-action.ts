import type { IpcMain } from "electron";
import { CONVERSATION_ACTION_CAPABILITIES } from "@haruyuki/core";
import { REASONING_EFFORTS } from "@haruyuki/protocol";
import type {
  ConversationModel,
  ConversationModelOption,
  ConversationModelResult,
  ModelEffort,
  ModelSelection,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type {
  ConversationCommandInvoker,
  PaneBindingRegistry,
  SenderLedger,
} from "./conversation.js";

type RecordValue = Readonly<Record<string, unknown>>;
type Scope = { readonly agentId: string; readonly conversationId: string };
type Result<T> = ConversationModelResult<T>;

function record(value: unknown): RecordValue {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as RecordValue)
    : {};
}

function nonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function modelEffort(value: unknown): ModelEffort | null {
  return REASONING_EFFORTS.find((effort) => effort === value) ?? null;
}

function readEffort(settings: unknown): ModelEffort | null {
  const value = record(settings);
  return modelEffort(record(value["reasoning"])["reasoning_effort"] ?? value["reasoning_effort"]);
}

async function ask(
  invoke: ConversationCommandInvoker,
  call: Parameters<ConversationCommandInvoker>[0],
): Promise<Result<RecordValue>> {
  const reply = await invoke(call);
  if (!reply.ok) return { ok: false, reason: reply.engineText ?? reply.detail ?? reply.code };
  if (reply.completion !== "answered")
    return { ok: false, reason: "The engine did not confirm the request." };
  return { ok: true, value: record(reply.data) };
}

export async function readConversationModel(
  invoke: ConversationCommandInvoker,
  scope: Scope,
): Promise<Result<ConversationModel>> {
  const ownedByAgent = scope.conversationId === "default";
  if (!ownedByAgent) {
    const reply = await ask(invoke, {
      capability: CONVERSATION_ACTION_CAPABILITIES.readConversation,
      body: { conversation_id: scope.conversationId },
    });
    if (!reply.ok) return reply;
    const conversation = record(reply.value["conversation"]);
    if (conversation["id"] !== scope.conversationId || conversation["agent_id"] !== scope.agentId) {
      return { ok: false, reason: "The engine did not return the conversation this pane shows." };
    }
    const handle = nonEmpty(conversation["model"]);
    if (handle !== null) {
      return {
        ok: true,
        value: {
          handle,
          effort: readEffort(conversation["model_settings"]),
          scope: "conversation",
        },
      };
    }
  }

  const reply = await ask(invoke, {
    capability: CONVERSATION_ACTION_CAPABILITIES.readAgent,
    body: { agent_id: scope.agentId },
  });
  if (!reply.ok) return reply;
  const agent = record(reply.value["agent"]);
  if (agent["id"] !== scope.agentId) {
    return { ok: false, reason: "The engine did not return the agent this pane shows." };
  }
  return {
    ok: true,
    value: {
      handle: nonEmpty(agent["model"]) ?? nonEmpty(record(agent["llm_config"])["model"]),
      effort: readEffort(agent["model_settings"]) ?? readEffort(agent["llm_config"]),
      scope: ownedByAgent ? "agent" : "conversation",
    },
  };
}

export async function listConversationModels(
  invoke: ConversationCommandInvoker,
): Promise<Result<readonly ConversationModelOption[]>> {
  const reply = await ask(invoke, {
    capability: CONVERSATION_ACTION_CAPABILITIES.listModels,
    body: {},
  });
  if (!reply.ok) return reply;
  const entries = reply.value["entries"];
  if (!Array.isArray(entries))
    return { ok: false, reason: "The engine did not return a model catalogue." };

  return {
    ok: true,
    value: entries.flatMap((entry: unknown) => {
      const row = record(entry);
      const handle = nonEmpty(row["handle"]);
      if (handle === null) return [];
      const settings = record(row["updateArgs"]);
      return [
        {
          id: nonEmpty(row["id"]) ?? handle,
          handle,
          label: nonEmpty(row["label"]) ?? handle,
          effort: readEffort(settings),
          effortOverrides:
            settings["openai_compatible_proxy"] === true ||
            settings["provider_type"] === "chatgpt_oauth"
              ? [null, ...REASONING_EFFORTS]
              : [],
          isDefault: row["isDefault"] === true,
        },
      ];
    }),
  };
}

function selectionOf(raw: unknown): ModelSelection | null {
  const value = record(raw);
  const id = nonEmpty(value["model_id"]);
  const handle = nonEmpty(value["model_handle"]);
  const effort = value["reasoning_effort"];
  if (id === null || handle === null) return null;
  if (effort === undefined) return { model_id: id, model_handle: handle };
  if (effort === null) return { model_id: id, model_handle: handle, reasoning_effort: null };
  const checked = modelEffort(effort);
  return checked === null
    ? null
    : { model_id: id, model_handle: handle, reasoning_effort: checked };
}

interface ModelIpcDeps {
  readonly ipc: IpcMain;
  readonly invoke: ConversationCommandInvoker;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: SenderLedger;
  readonly generation: () => number;
}

export function registerConversationModelIpc(deps: ModelIpcDeps): () => void {
  const channel = BRIDGE_CHANNEL_NAMES.conversationModel;
  deps.ipc.handle(channel, async (event, raw: unknown) => {
    const request = record(raw);
    const token = nonEmpty(request["token"]);
    const key = deps.ledger.keyOf(event.sender);
    const document = deps.ledger.generationOf(event.sender);
    const generation = deps.generation();
    const binding =
      key === null || token === null ? null : deps.bindings.resolve(key, document, token);
    const scopeLost = { ok: false as const, reason: "This conversation is no longer bound." };
    if (binding === null || token === null || key === null) return scopeLost;

    const stillBound = () =>
      generation === deps.generation() &&
      document === deps.ledger.generationOf(event.sender) &&
      deps.bindings.resolve(key, document, token) === binding;

    try {
      switch (request["action"]) {
        case "read": {
          const reply = await readConversationModel(deps.invoke, binding);
          return stillBound() ? reply : scopeLost;
        }
        case "list": {
          const reply = await listConversationModels(deps.invoke);
          return stillBound() ? reply : scopeLost;
        }
        case "write": {
          const selection = selectionOf(request["selection"]);
          if (selection === null)
            return { ok: false, reason: "Choose a model from the catalogue." };
          const reply = await ask(deps.invoke, {
            capability: CONVERSATION_ACTION_CAPABILITIES.changeModel,
            body: { payload: selection },
            runtime: { agent_id: binding.agentId, conversation_id: binding.conversationId },
          });
          if (!stillBound()) return scopeLost;
          if (!reply.ok) return reply;
          const expected = binding.conversationId === "default" ? "agent" : "conversation";
          if (
            reply.value["applied_to"] !== expected ||
            nonEmpty(reply.value["model_handle"]) === null
          ) {
            return { ok: false, reason: "The engine did not confirm the model for this scope." };
          }
          const reading = await readConversationModel(deps.invoke, binding);
          return stillBound() ? reading : scopeLost;
        }
        default:
          return { ok: false, reason: "Unknown model action." };
      }
    } catch (thrown) {
      return { ok: false, reason: thrown instanceof Error ? thrown.message : String(thrown) };
    }
  });

  return () => deps.ipc.removeHandler(channel);
}
