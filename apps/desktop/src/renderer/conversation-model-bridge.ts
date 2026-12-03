import type {
  ConversationModel,
  ConversationModelResult,
  ConversationModelTransport,
} from "@haruyuki/ui";

import { BRIDGE_CHANNEL_NAMES } from "../shared/bridge.js";

const listeners = new Set<() => void>();
const writes = new Set<string>();

function publishChange(): void {
  for (const listener of listeners) listener();
}

export function conversationModelBridge(
  bridge: { invoke(channel: string, payload?: unknown): Promise<unknown> },
  token: string,
  scopeKey: string,
): ConversationModelTransport {
  async function invoke<T>(
    action: string,
    selection?: unknown,
  ): Promise<ConversationModelResult<T>> {
    try {
      const reply = (await bridge.invoke(BRIDGE_CHANNEL_NAMES.conversationModel, {
        token,
        action,
        selection,
      })) as ConversationModelResult<T> | undefined;
      return reply ?? { ok: false, reason: "The engine did not return model settings." };
    } catch (thrown) {
      return { ok: false, reason: thrown instanceof Error ? thrown.message : String(thrown) };
    }
  }

  return {
    read: () => invoke("read"),
    list: () => invoke("list"),
    write: async (selection) => {
      if (writes.has(scopeKey))
        return { ok: false, reason: "This conversation is saving its model settings." };
      writes.add(scopeKey);
      publishChange();
      try {
        return await invoke<ConversationModel>("write", selection);
      } finally {
        writes.delete(scopeKey);
        publishChange();
      }
    },
    isWriting: () => writes.has(scopeKey),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
