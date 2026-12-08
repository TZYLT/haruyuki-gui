import type { CommandCall } from "../command/types.js";

export function renameConversationCall(conversationId: string, title: string): CommandCall {
  return {
    capability: "conversation.update",
    body: { conversation_id: conversationId, body: { summary: title } },
  };
}

export function forkConversationCall(conversationId: string, agentId: string): CommandCall {
  return {
    capability: "conversation.fork",
    body: {
      conversation_id: conversationId,
      ...(conversationId === "default" ? { body: { agent_id: agentId } } : {}),
    },
  };
}

export function deleteConversationCall(conversationId: string): CommandCall {
  return {
    capability: "conversation.delete",
    body: { conversation_id: conversationId },
  };
}
