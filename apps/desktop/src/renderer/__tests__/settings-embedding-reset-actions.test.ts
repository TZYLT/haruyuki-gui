// @vitest-environment jsdom
/**
 * The desktop's vector-space reset verbs, from the page's call to the bridge.
 *
 * Three things are proven here:
 *
 * - **The preview carries no destructive intent.** A preview request has no
 *   confirmation flag on the wire.
 * - **The confirmed set is the page's set.** The ids the page captured are the
 *   ids on the wire, in that order, and this adapter never derives or extends
 *   them.
 * - **The modal decides.** A declined window modal answers `false` and sends no
 *   destructive request; the question names exactly the spaces the page showed.
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createDesktopSettingsActions,
  resetConfirmMessage,
  type SettingsActionsBridge,
} from "../settings-actions.js";

/** The pair the page draws. */
const SCOPE = { agentId: "agent-a", conversationId: "conversation-1" } as const;

/** One bridge that records what the page asked for. */
function bridgeOf(answer: unknown = { ok: true, value: {} }): {
  readonly bridge: SettingsActionsBridge;
  readonly calls: unknown[];
} {
  const calls: unknown[] = [];
  const bridge: SettingsActionsBridge = {
    invoke(channel, payload) {
      calls.push(payload);

      return Promise.resolve(answer);
    },
    on() {
      return () => undefined;
    },
  };

  return { bridge, calls };
}

/** The page's embedding group over one recording bridge. */
function groupOf(answer?: unknown) {
  const { bridge, calls } = bridgeOf(answer);
  const actions = createDesktopSettingsActions(bridge, () => undefined);

  return { embedding: actions.embedding, calls };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the preview", () => {
  it("sends the target and nothing destructive", async () => {
    const { embedding, calls } = groupOf({ ok: true, value: { matched: [] } });

    await embedding.resetSpace(SCOPE, { target: "model", model: "mock-embedding-v1" }, 4);

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      action: "embeddingResetSpace",
      request: { scope: SCOPE, generation: 4, target: "model", model: "mock-embedding-v1" },
    });
    expect((calls[0] as { request: Record<string, unknown> }).request).not.toHaveProperty(
      "confirm",
    );
  });
});

describe("the confirmed call", () => {
  it("forwards exactly the ids the page captured", async () => {
    const { embedding, calls } = groupOf({ ok: true, value: { matched: [] } });

    await embedding.resetSpace(
      SCOPE,
      { target: "all", confirm: true, expectedSpaces: ["space-b", "space-a"] },
      4,
    );

    expect((calls[0] as { request: Record<string, unknown> }).request).toEqual({
      scope: SCOPE,
      generation: 4,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });
  });

  it("answers a transport rejection in the page's own failure arm", async () => {
    const { bridge } = bridgeOf();
    const failing: SettingsActionsBridge = {
      ...bridge,
      invoke() {
        return Promise.reject(new Error("the bridge closed"));
      },
    };
    const embedding = createDesktopSettingsActions(failing, () => undefined).embedding;

    const answer = await embedding.resetSpace(SCOPE, { target: "current" }, 4);

    expect(answer).toEqual({
      ok: false,
      kind: "failed",
      error: { code: "transport", message: "the bridge closed" },
    });
  });
});

describe("the window modal", () => {
  it("asks with the spaces the page showed, including a space with no recorded model", async () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const { embedding } = groupOf(true);

    const approved = await embedding.confirmResetSpace(
      SCOPE,
      {
        target: "all",
        model: null,
        matched: [
          { spaceId: "space-a", model: "mock-embedding-v1" },
          { spaceId: "space-b", model: null },
        ],
      },
      4,
    );

    expect(approved).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(1);

    const message = confirm.mock.calls[0]?.[0] ?? "";

    expect(message).toContain("2");
    expect(message).toContain("space-a");
    expect(message).toContain("space-b");
    expect(message).toContain("every space stored for this agent");
  });

  it("declines when the reader dismisses the modal, and sends nothing", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    const { embedding, calls } = groupOf();

    const approved = await embedding.confirmResetSpace(
      SCOPE,
      { target: "current", model: null, matched: [{ spaceId: "space-a", model: null }] },
      4,
    );

    expect(approved).toBe(false);
    expect(calls).toHaveLength(0);
  });

  it("builds the question from the matched set rather than from a target rule", () => {
    const message = resetConfirmMessage(SCOPE, {
      target: "model",
      model: "mock-embedding-v1",
      matched: [{ spaceId: "space-only", model: "mock-embedding-v1" }],
    });

    expect(message).toContain("1 stored vector space");
    expect(message).toContain("space-only");
    expect(message).toContain("mock-embedding-v1");
  });
});
