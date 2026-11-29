/**
 * The scoped readback used when a bind envelope omits `mode_applied`.
 *
 * The fake child accepts one settings action and emits one frame, which is the
 * same two-step the real pipe performs; the assertion is that the request is
 * scoped to this pair and that only `standard` counts as proof.
 */

import { describe, expect, it, vi } from "vitest";

import { createTierVerifier, type TierVerifyCore } from "../settings-tier-verify.js";

/** A child that answers every readSession with one permission mode. */
function coreAnswering(mode: unknown): {
  readonly core: TierVerifyCore;
  readonly request: ReturnType<typeof vi.fn>;
} {
  let listener: ((frame: { readonly payload: string }) => void) | null = null;
  let requestId = "";
  const request = vi.fn((payload: string) => {
    requestId = (JSON.parse(payload) as { requestId: string }).requestId;

    queueMicrotask(() => {
      listener?.({
        payload: JSON.stringify({
          body: {
            kind: "settings.action.result",
            requestId,
            value: { ok: true, value: { permissionMode: mode } },
          },
        }),
      });
    });

    return true;
  });

  return {
    request,
    core: {
      sessionRequest: request,
      onFrame: (next) => {
        listener = next;
        return () => {
          listener = null;
        };
      },
      bindScope: () => true,
    },
  };
}

describe("the scoped tier readback", () => {
  it("asks readSession for the exact pair and generation", async () => {
    const { core, request } = coreAnswering("standard");
    const pair = { agentId: "agent-a", conversationId: "conversation-a" };

    await expect(createTierVerifier(core, () => 7)(pair)).resolves.toBe("standard");
    expect(request).toHaveBeenCalledTimes(1);

    const sent = JSON.parse(request.mock.calls[0]?.[0] as string) as {
      action: string;
      params: { scope: unknown; generation: number };
    };

    expect(sent.action).toBe("readSession");
    expect(sent.params).toEqual({ scope: pair, generation: 7 });
  });

  it("does not treat another tier as standard", async () => {
    const { core } = coreAnswering("unrestricted");

    await expect(
      createTierVerifier(core, () => 1)({ agentId: "agent-a", conversationId: "default" }),
    ).resolves.toBe("not-standard");
  });

  it("reports a failed settings answer as no proof", async () => {
    const { core } = coreAnswering(undefined);

    await expect(
      createTierVerifier(core, () => 1)({ agentId: "agent-a", conversationId: "default" }),
    ).resolves.toBe("unknown");
  });
});
