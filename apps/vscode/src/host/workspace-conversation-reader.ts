import { CONVERSATION_ACTION_CAPABILITIES } from "@haruyuki/core";

import type { WorkspaceRuntime } from "./controller-contract.js";
import {
  createConversationRowReader,
  type WorkspacePinRowReader,
} from "./workspace-conversation-pins.js";

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Named records are read by id. A legacy conversation is owned by its agent. */
export function createWorkspaceConversationReader(
  runtime: WorkspaceRuntime,
): WorkspacePinRowReader {
  return createConversationRowReader({
    runtime,
    async readPrimary(home, target) {
      const answer = await runtime.invoke(home, {
        capability: CONVERSATION_ACTION_CAPABILITIES.readAgent,
        body: { agent_id: target.agentId },
      });
      if (!answer.ok) {
        return answer.code === "REJECTED"
          ? { kind: "missing" }
          : { kind: "failed", reason: answer.engineText ?? answer.detail ?? answer.code };
      }
      if (answer.completion !== "answered") {
        return { kind: "failed", reason: "The engine did not answer the agent read." };
      }

      const agent = record(record(answer.data)?.["agent"]);
      return agent?.["id"] === target.agentId
        ? { kind: "found", row: { ...target, title: null } }
        : { kind: "missing" };
    },
  });
}
