// @vitest-environment jsdom
/**
 * The webview's vector-space reset verbs.
 *
 * The cases pin what leaves this document and what a host's answer means:
 *
 * - a preview posts the target and nothing destructive;
 * - a confirm posts exactly the ids the page captured, in order;
 * - a request stamped with a connection this document no longer draws posts
 *   nothing;
 * - the native confirmation is asked through the host, and anything that is not
 *   an explicit approval is a refusal.
 */

import { describe, expect, it, vi } from "vitest";

import { embeddingActionsOf } from "../settings-embedding-actions.js";
import type { SettingsActionName } from "../../shared/settings-panel.js";

const SCOPE = { agentId: "agent-a", conversationId: "conversation-a" } as const;

/** One recording call channel that answers a fixed value. */
function channel(answer: unknown = null): {
  readonly call: (action: SettingsActionName, params: unknown) => Promise<unknown>;
  readonly sent: { readonly action: SettingsActionName; readonly params: unknown }[];
} {
  const sent: { readonly action: SettingsActionName; readonly params: unknown }[] = [];

  return {
    sent,
    call: (action, params) => {
      sent.push({ action, params });

      return Promise.resolve(answer);
    },
  };
}

describe("the preview", () => {
  it("posts the target and no confirmation", async () => {
    const { call, sent } = channel({ ok: true, value: { matched: [] } });
    const actions = embeddingActionsOf(call, () => 2);

    await actions.resetSpace(SCOPE, { target: "model", model: "mock-embedding-v1" }, 2);

    expect(sent).toHaveLength(1);
    expect(sent[0]).toEqual({
      action: "embeddingResetSpace",
      params: {
        scope: SCOPE,
        generation: 2,
        target: "model",
        model: "mock-embedding-v1",
      },
    });
  });

  it("posts nothing for a connection this document no longer draws", async () => {
    const { call, sent } = channel({ ok: true, value: { matched: [] } });
    const actions = embeddingActionsOf(call, () => 2);

    const answer = await actions.resetSpace(SCOPE, { target: "current" }, 1);

    expect(answer).toEqual({
      ok: false,
      kind: "failed",
      error: { code: "invalid-scope", message: "another session is shown" },
    });
    expect(sent).toHaveLength(0);
  });
});

describe("the confirmed call", () => {
  it("posts exactly the ids the page captured", async () => {
    const { call, sent } = channel({ ok: true, value: { matched: [] } });
    const actions = embeddingActionsOf(call, () => 2);

    await actions.resetSpace(
      SCOPE,
      { target: "all", confirm: true, expectedSpaces: ["space-b", "space-a"] },
      2,
    );

    expect(sent[0]?.params).toEqual({
      scope: SCOPE,
      generation: 2,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });
  });

  it("turns a rejected transport into the reset's own failure arm", async () => {
    const actions = embeddingActionsOf(
      () => Promise.reject(new Error("the host closed")),
      () => 2,
    );

    const answer = await actions.resetSpace(SCOPE, { target: "current" }, 2);

    expect(answer).toEqual({
      ok: false,
      kind: "failed",
      error: { code: "transport", message: "The settings action failed." },
    });
  });
});

describe("the native confirmation", () => {
  it("asks the host with the matched set and approves on `true`", async () => {
    const { call, sent } = channel({ approved: true });
    const actions = embeddingActionsOf(call, () => 2);

    const approved = await actions.confirmResetSpace(
      SCOPE,
      {
        target: "all",
        model: null,
        matched: [{ spaceId: "space-a", model: "mock-embedding-v1" }],
      },
      2,
    );

    expect(approved).toBe(true);
    expect(sent).toEqual([
      {
        action: "confirmEmbeddingSpaceReset",
        params: {
          scope: SCOPE,
          generation: 2,
          target: "all",
          model: null,
          matched: [{ spaceId: "space-a", model: "mock-embedding-v1" }],
        },
      },
    ]);
  });

  it("does not approve on a missing or non-boolean answer", async () => {
    const missing = embeddingActionsOf(channel().call, () => 2);
    const notBoolean = embeddingActionsOf(channel({ approved: "yes" }).call, () => 2);

    await expect(
      missing.confirmResetSpace(SCOPE, { target: "all", model: null, matched: [] }, 2),
    ).resolves.toBe(false);
    await expect(
      notBoolean.confirmResetSpace(SCOPE, { target: "all", model: null, matched: [] }, 2),
    ).resolves.toBe(false);
  });

  it("does not approve when the host is gone or this document is stale", async () => {
    const failing = embeddingActionsOf(
      () => Promise.reject(new Error("closed")),
      () => 2,
    );
    const { call, sent } = channel({ approved: true });
    const stale = embeddingActionsOf(call, () => 2);

    await expect(
      failing.confirmResetSpace(SCOPE, { target: "all", model: null, matched: [] }, 2),
    ).resolves.toBe(false);
    await expect(
      stale.confirmResetSpace(SCOPE, { target: "all", model: null, matched: [] }, 1),
    ).resolves.toBe(false);
    expect(sent).toHaveLength(0);
  });
});
