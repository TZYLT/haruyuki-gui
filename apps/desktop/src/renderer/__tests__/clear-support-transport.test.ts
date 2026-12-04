import { afterEach, describe, expect, it, vi } from "vitest";

import type { ConversationHistoryReply } from "../../shared/bridge.js";
import {
  buildConversationCommandTransport,
  runSessionCommand,
  sessionCommandAvailability,
  type SessionCommandBinding,
  type SessionCommandPorts,
} from "../workspace-session-command-transport.js";
import { clearSupportOfStatus, publishClearSupport } from "../clear-support-store.js";

/** The binding every case starts from. */
function binding(): SessionCommandBinding {
  return {
    homeId: "dh-0123456789abcdef",
    connectionGeneration: "3",
    agentId: "agent-alpha",
    conversationId: "conversation-1",
  };
}

/** One empty history page. */
const EMPTY_HISTORY: ConversationHistoryReply = {
  blocks: [],
  hasMore: false,
  cursor: null,
  error: null,
};

/**
 * Build the window's verbs over recorded answers.
 *
 * @returns the verbs and what they recorded
 */
function harness() {
  const opened: { readonly agentId: string; readonly conversationId: string }[] = [];
  const ports: SessionCommandPorts = {
    create: vi.fn(async (agentId: string) => ({
      status: "created" as const,
      agentId,
      conversationId: "conversation-2",
      reused: false,
    })),
    resume: vi.fn(async () => ({
      status: "not-found" as const,
      agentId: "agent-alpha",
      conversationId: "conversation-1",
    })),
    open: (target) => opened.push(target),
    readHistory: vi.fn(async () => EMPTY_HISTORY),
    currentAgentId: () => "agent-alpha",
  };

  return { ports, opened };
}

afterEach(() => {
  // The store is module-level state, so every case starts from "no verdict".
  publishClearSupport(null);
});

describe("/clear on the desktop command transport", () => {
  it("is absent from the paths the build always performs", () => {
    const { ports } = harness();

    expect(sessionCommandAvailability(ports, binding()).has("clear")).toBe(false);
  });

  it("is advertised only after the runtime publishes proof", () => {
    const { ports } = harness();

    publishClearSupport({ supported: true, reason: null });

    expect(sessionCommandAvailability(ports, binding()).has("clear")).toBe(true);
  });

  it("stays unadvertised when the proof names a refusal reason", () => {
    const { ports } = harness();

    publishClearSupport({ supported: false, reason: "backend-api" });

    expect(sessionCommandAvailability(ports, binding()).has("clear")).toBe(false);
    expect(
      buildConversationCommandTransport({ binding: binding(), ports, scopeKey: "s" }).supports(
        "clear",
      ),
    ).toBe(false);
  });

  it("answers supports from the proof, not from what the page already had", () => {
    const { ports } = harness();
    const transport = buildConversationCommandTransport({
      binding: binding(),
      ports,
      scopeKey: "s",
    });

    expect(transport.supports("clear")).toBe(false);

    publishClearSupport({ supported: true, reason: null });

    expect(transport.supports("clear")).toBe(true);
  });

  it("runs the create-and-open navigation the proof names", async () => {
    const { ports, opened } = harness();

    publishClearSupport({ supported: true, reason: null });

    const result = await runSessionCommand("clear", "", binding(), ports);

    expect(ports.create).toHaveBeenCalledWith("agent-alpha");
    expect(opened).toEqual([{ agentId: "agent-alpha", conversationId: "conversation-2" }]);
    expect(result).toEqual({ kind: "completed", output: null });
  });

  it("keeps the typed line when the create is refused", async () => {
    const { ports } = harness();
    const refused: SessionCommandPorts = {
      ...ports,
      create: vi.fn(async () => ({
        status: "refused" as const,
        agentId: null,
        code: "unavailable" as const,
      })),
    };

    publishClearSupport({ supported: true, reason: null });

    const result = await runSessionCommand("clear", "", binding(), refused);

    expect(result).toEqual({ kind: "refused", reason: null });
  });
});

describe("clearSupportOfStatus", () => {
  it("reads a ready verdict", () => {
    expect(
      clearSupportOfStatus({
        phase: "ready",
        appVersion: "1.0.0",
        clearSupport: { supported: true, reason: null },
      }),
    ).toEqual({ supported: true, reason: null });
  });

  it("publishes nothing for a failed runtime", () => {
    expect(
      clearSupportOfStatus({ phase: "failed", appVersion: "1.0.0", failure: {} as never }),
    ).toBeNull();
  });

  it("publishes nothing when the status carried no verdict", () => {
    expect(clearSupportOfStatus({ phase: "starting", appVersion: "1.0.0" })).toBeNull();
  });
});
