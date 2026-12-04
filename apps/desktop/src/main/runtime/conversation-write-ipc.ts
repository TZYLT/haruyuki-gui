import {
  forkConversationCall,
  renameConversationCall,
  type CommandCall,
  type CommandReply,
} from "@haruyuki/core";
import type { IpcMain, IpcMainInvokeEvent } from "electron";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import type { ConversationForkRequest } from "../../shared/channels/conversation.js";
import type { PaneBindingRegistry } from "./conversation.js";
import { readTopicSelection } from "./topics.js";

interface ConversationWritePorts {
  readonly ipc: IpcMain;
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: {
    keyOf(sender: unknown): string | null;
    generationOf(sender: unknown): number;
  };
}

const BAD_REQUEST = { ok: false, code: "COMMAND_BAD_PAYLOAD" } as const;
const OUTCOME_UNKNOWN = { ok: false, code: "NOT_CONNECTED" } as const;
const DEFAULT_RENAME_REFUSED = {
  ok: false,
  code: "REJECTED",
  detail: "The default conversation cannot be renamed.",
} as const;

function targetOf(raw: unknown): ConversationForkRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const request = raw as Record<string, unknown>;
  const { token, agentId, conversationId } = request;
  if (
    typeof token !== "string" ||
    !token ||
    typeof agentId !== "string" ||
    !agentId ||
    typeof conversationId !== "string" ||
    !conversationId
  )
    return null;
  return { token, agentId, conversationId };
}

export function registerConversationWriteIpc(ports: ConversationWritePorts): () => void {
  const rename = BRIDGE_CHANNEL_NAMES.conversationUpdate;
  const fork = BRIDGE_CHANNEL_NAMES.conversationFork;
  const topic = BRIDGE_CHANNEL_NAMES.topicSelection;

  function checkedTarget(event: IpcMainInvokeEvent, raw: unknown) {
    const target = targetOf(raw);
    if (target === null) return null;
    const senderKey = ports.ledger.keyOf(event.sender);
    if (senderKey === null) return null;
    const current = () =>
      ports.bindings.resolve(senderKey, ports.ledger.generationOf(event.sender), target.token);
    const binding = current();
    if (binding?.agentId !== target.agentId || binding.conversationId !== target.conversationId) {
      return null;
    }
    return { target, current };
  }

  async function write(event: IpcMainInvokeEvent, raw: unknown, action: "rename" | "fork") {
    const claim = checkedTarget(event, raw);
    if (claim === null) return BAD_REQUEST;
    const { target, current } = claim;
    if (action === "rename" && target.conversationId === "default") return DEFAULT_RENAME_REFUSED;

    const call =
      action === "rename"
        ? renameCall(target, (raw as Record<string, unknown>)["title"])
        : forkConversationCall(target.conversationId, target.agentId);
    if (call === null) return BAD_REQUEST;
    try {
      const result = await ports.invoke(call);
      return current() === null ? OUTCOME_UNKNOWN : result;
    } catch {
      return OUTCOME_UNKNOWN;
    }
  }

  ports.ipc.handle(rename, (event, raw: unknown) => write(event, raw, "rename"));
  ports.ipc.handle(fork, (event, raw: unknown) => write(event, raw, "fork"));
  ports.ipc.handle(topic, async (event, raw: unknown) => {
    const claim = checkedTarget(event, raw);
    if (claim === null)
      return { ok: false, reason: "The current pane no longer owns this topic index." };
    const number = (raw as Record<string, unknown>)["number"];
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 1) {
      return { ok: false, reason: "Choose a positive topic number." };
    }
    const result = await readTopicSelection(ports.invoke, claim.target, number);
    if (claim.current() === null)
      return { ok: false, reason: "The conversation changed while reading its topics." };
    return result.kind === "selected"
      ? { ok: true, selection: result.selection }
      : { ok: false, reason: result.failure.engineText ?? result.failure.code };
  });
  return () => {
    ports.ipc.removeHandler(rename);
    ports.ipc.removeHandler(fork);
    ports.ipc.removeHandler(topic);
  };
}

function renameCall(target: ConversationForkRequest, value: unknown): CommandCall | null {
  const title = typeof value === "string" ? value.trim() : "";
  if (!title || title.length > 240) return null;
  return renameConversationCall(target.conversationId, title);
}
