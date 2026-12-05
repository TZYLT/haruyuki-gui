/**
 * The vector-index settings state machine.
 *
 * These cases pin the rules that are cheaper to prove without a renderer:
 *
 * - a scope change drops every confirmed reading rather than carrying it over;
 * - only a write's read-back replaces the config copy;
 * - a failure is classified into the notice the section draws, with the
 *   read-back failure kept apart from an ordinary refusal;
 * - "this engine has no route" is its own class, not "nothing is configured".
 */

import { describe, expect, it } from "vitest";

import {
  INITIAL_EMBEDDING_STATE,
  embeddingScopeKey,
  embeddingSectionReducer,
  isUnavailable,
  noticeOf,
  type EmbeddingConfigReadingView,
  type EmbeddingConfigWriteReadingView,
  type EmbeddingProfileView,
  type EmbeddingSectionState,
} from "./embedding-state.js";

/** One resolved config read, as the host decodes it. */
function reading(): EmbeddingConfigReadingView {
  return {
    config: {
      enabled: true,
      backend: "builtin",
      model: "mock-embedding-v1",
      endpoint: null,
      weight: 0.5,
      candidateDepth: 20,
      chunkTarget: 200,
      chunkMax: 256,
      chunkOverlap: 20,
      maxChunksPerMessage: 64,
      threads: 4,
      gpu: "auto",
      quantization: "int8",
      keepSpaces: 2,
    },
    keys: [{ key: "weight", value: 0.5 }],
  };
}

/** One stored space. */
function profile(overrides: Partial<EmbeddingProfileView> = {}): EmbeddingProfileView {
  return {
    index: 1,
    spaceId: "space-mock",
    model: "mock-embedding-v1",
    dimensions: 8,
    quantization: "int8",
    chunks: 10,
    bytes: 4096,
    builtAt: "2026-11-29T05:47:39.740Z",
    active: true,
    pinned: false,
    legacy: false,
    ...overrides,
  };
}

/** A state that has already read everything once. */
function ready(): EmbeddingSectionState {
  return embeddingSectionReducer(
    embeddingSectionReducer(
      embeddingSectionReducer(INITIAL_EMBEDDING_STATE, {
        type: "configLoaded",
        reading: reading(),
      }),
      { type: "deviceLoaded", device: null },
    ),
    { type: "profilesLoaded", profiles: [profile()] },
  );
}

describe("the initial state", () => {
  it("claims nothing before the first read", () => {
    expect(INITIAL_EMBEDDING_STATE.read).toBe("idle");
    expect(INITIAL_EMBEDDING_STATE.config).toBeNull();
    expect(INITIAL_EMBEDDING_STATE.device).toBeNull();
    expect(INITIAL_EMBEDDING_STATE.deviceAnswered).toBe(false);
    expect(INITIAL_EMBEDDING_STATE.profiles).toBeNull();
    expect(INITIAL_EMBEDDING_STATE.notice).toBeNull();
  });
});

describe("a scope change", () => {
  it("drops every confirmed reading instead of carrying it to the new pair", () => {
    const next = embeddingSectionReducer(ready(), { type: "scopeChanged" });

    expect(next.read).toBe("loading");
    expect(next.config).toBeNull();
    expect(next.device).toBeNull();
    expect(next.deviceAnswered).toBe(false);
    expect(next.profiles).toBeNull();
    expect(next.requiresRebuild).toBe(false);
  });

  it("keys two pairs apart", () => {
    const left = embeddingScopeKey({ agentId: "agent-a", conversationId: "conversation-1" });
    const right = embeddingScopeKey({ agentId: "agent-a", conversationId: "conversation-2" });

    expect(left).not.toBe(right);
  });
});

describe("a read failure", () => {
  it("clears the config it could not replace", () => {
    const next = embeddingSectionReducer(ready(), {
      type: "configFailed",
      error: { code: "runtime-unavailable", message: "no route" },
    });

    expect(next.read).toBe("failed");
    expect(next.config).toBeNull();
  });

  it("keeps a failed device read beside a good config", () => {
    const next = embeddingSectionReducer(ready(), {
      type: "deviceFailed",
      error: { code: "command-failed", message: "the port threw" },
    });

    expect(next.read).toBe("ready");
    expect(next.deviceRead).toBe("failed");
    expect(next.device).toBeNull();
  });
});

describe("a write's read-back", () => {
  it("is what replaces the config copy", () => {
    const applied: EmbeddingConfigWriteReadingView = {
      config: { ...reading().config, weight: 0.25 },
      keys: [{ key: "weight", value: 0.25 }],
      requiresRebuild: true,
    };
    const next = embeddingSectionReducer(ready(), { type: "configApplied", reading: applied });

    expect(next.config?.config.weight).toBe(0.25);
    expect(next.requiresRebuild).toBe(true);
  });

  it("also replaces the list a pin answered", () => {
    const next = embeddingSectionReducer(ready(), {
      type: "profilesApplied",
      profiles: [profile({ pinned: true })],
    });

    expect(next.profiles?.[0]?.pinned).toBe(true);
  });
});

describe("classifying a failure into a notice", () => {
  it("keeps a refused change as a refusal, with the host's sentence", () => {
    expect(noticeOf({ code: "refused", message: "unknown key" })).toEqual({
      kind: "refused",
      message: "unknown key",
    });
  });

  it("keeps a missing read-back as unconfirmed, not as failed", () => {
    const notice = noticeOf({ code: "readback-unconfirmed", message: "effect unknown" });

    expect(notice.kind).toBe("unconfirmed");
    expect(notice.kind).not.toBe("failed");
  });

  it("treats a stale scope as a re-read, not as a save failure", () => {
    expect(noticeOf({ code: "scope-mismatch", message: "another session is shown" }).kind).toBe(
      "stale",
    );
    expect(noticeOf({ code: "invalid-scope", message: "another session is shown" }).kind).toBe(
      "stale",
    );
  });

  it("falls back to failed for a transport problem", () => {
    expect(noticeOf({ code: "command-failed", message: "the port threw" }).kind).toBe("failed");
  });
});

describe("unavailable is its own class", () => {
  it("recognises the no-route classification", () => {
    expect(isUnavailable({ code: "runtime-unavailable", message: "no route" })).toBe(true);
    expect(isUnavailable({ code: "command-failed", message: "the port threw" })).toBe(false);
  });
});
