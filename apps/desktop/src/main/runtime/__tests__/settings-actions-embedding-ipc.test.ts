/**
 * The vector-space reset at the desktop's IPC boundary.
 *
 * These cases pin the reader between the page's request and the shared verb:
 *
 * - a preview asks for a target and nothing destructive;
 * - a confirm reaches the verb with exactly the ids the page captured;
 * - a model target without a model id, a confirm without ids, a model id on
 *   another target and more ids than the contract allows are refused before the
 *   verb runs;
 * - a request for another pair or an older connection never reaches it.
 *
 * The verbs are spies: a refusal that still called one would be the bug.
 */

import { describe, expect, it, vi } from "vitest";

import { runEmbeddingSettingsAction } from "../settings-actions-embedding-ipc.js";
import type { EmbeddingVerbSet } from "../settings-actions-embedding.js";

const SCOPE = { agentId: "agent-1", conversationId: "default" } as const;

/** The pair an unbound or other window reports. */
type Pair = { readonly agentId: string; readonly conversationId: string };

/** One reset answer, in the page's spelling. */
function reading() {
  return {
    matched: [{ spaceId: "space-a", model: "mock-embedding-v1" }],
    removedSpaces: 0,
    failedSpaces: 0,
    failedSpaceIds: [],
    nothingDeleted: true,
    remainingSpaces: 1,
    currentSpaceExists: true,
    requiresRebuild: false,
    requiresConfirmation: true,
    preview: "1 stored space would be removed.",
  };
}

/** Every verb as a spy that answers one reading. */
function verbs(): EmbeddingVerbSet & { readonly resetSpace: ReturnType<typeof vi.fn> } {
  const unusedRead = vi.fn(async () => ({ ok: true as const, value: {} as never }));

  return {
    readConfig: unusedRead,
    writeConfig: unusedRead,
    readDevice: unusedRead,
    testDevice: unusedRead,
    connect: unusedRead,
    listProfiles: unusedRead,
    selectProfile: unusedRead,
    deleteProfile: unusedRead,
    pinProfile: unusedRead,
    resetSpace: vi.fn(async () => ({ ok: true as const, value: reading() })),
  } as unknown as EmbeddingVerbSet & { readonly resetSpace: ReturnType<typeof vi.fn> };
}

/** Run one reset request through the boundary. */
function run(
  request: unknown,
  options: {
    readonly serving?: number;
    readonly current?: Pair | null;
    readonly verified?: Pair | null;
  } = {},
) {
  const action = verbs();
  const answer = runEmbeddingSettingsAction(
    action,
    "embeddingResetSpace",
    request,
    options.current === undefined ? SCOPE : options.current,
    options.verified,
    options.serving ?? 3,
  );

  return { action, answer };
}

describe("the request reader", () => {
  it("passes a preview's target and nothing else", async () => {
    const { action, answer } = run({ scope: SCOPE, generation: 3, target: "current" });

    expect(await answer).toEqual({ ok: true, value: reading() });
    expect(action.resetSpace).toHaveBeenCalledWith(SCOPE, { target: "current" }, 3, undefined);
  });

  it("passes the model id for a model target", async () => {
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "model",
      model: "mock-embedding-v1",
    });

    await answer;

    expect(action.resetSpace).toHaveBeenCalledWith(
      SCOPE,
      { target: "model", model: "mock-embedding-v1" },
      3,
      undefined,
    );
  });

  it("passes the confirmed ids exactly as the page captured them", async () => {
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-b", "space-a"],
    });

    await answer;

    expect(action.resetSpace).toHaveBeenCalledWith(
      SCOPE,
      { target: "all", confirm: true, expectedSpaces: ["space-b", "space-a"] },
      3,
      undefined,
    );
  });
});

describe("the refusals", () => {
  it("refuses a model target without a model id", async () => {
    const { action, answer } = run({ scope: SCOPE, generation: 3, target: "model" });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses a model id on a target that does not address a model", async () => {
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "all",
      model: "mock-embedding-v1",
    });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses a confirm without the preview's ids", async () => {
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "all",
      confirm: true,
    });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses more ids than one confirm may name", async () => {
    const tooMany = Array.from({ length: 101 }, (_, index) => `space-${String(index)}`);
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "all",
      confirm: true,
      expectedSpaces: tooMany,
    });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses an empty id in the confirmed set", async () => {
    const { action, answer } = run({
      scope: SCOPE,
      generation: 3,
      target: "all",
      confirm: true,
      expectedSpaces: ["space-a", "  "],
    });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-request" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses another pair before the verb runs", async () => {
    const { action, answer } = run(
      { scope: { agentId: "agent-2", conversationId: "default" }, generation: 3, target: "all" },
      { current: { agentId: "agent-2", conversationId: "default" }, verified: SCOPE },
    );

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });

  it("refuses a request stamped with a connection this process no longer serves", async () => {
    const { action, answer } = run({ scope: SCOPE, generation: 2, target: "all" }, { serving: 3 });

    expect(await answer).toMatchObject({ ok: false, error: { code: "invalid-scope" } });
    expect(action.resetSpace).not.toHaveBeenCalled();
  });
});
