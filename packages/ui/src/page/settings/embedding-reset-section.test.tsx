// @vitest-environment jsdom
/**
 * The vector-space reset block, driven through the real hook.
 *
 * These cases pin what a reader sees and what the block sends:
 *
 * - a preview sends no destructive intent and draws the matched spaces with the
 *   model each one recorded;
 * - the confirm sends exactly the ids the preview drew, in that order;
 * - a cancel, a declined confirmation and a preview with nothing matched send no
 *   destructive call;
 * - a changed target draws both id sets and claims no deletion;
 * - a partial failure, an empty target and a rebuild are stated, not smoothed;
 * - a model target refuses without a model id, and the reader's selection
 *   survives every refusal.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_EMBEDDING_COPY } from "./embedding-copy.js";
import { EmbeddingResetBlock } from "./embedding-reset-section.js";
import type {
  EmbeddingActions,
  EmbeddingResetConfirmRequestView,
  EmbeddingResetRead,
  EmbeddingResetReadingView,
  EmbeddingResetRequestView,
  EmbeddingScope,
} from "./embedding-state.js";

const SCOPE: EmbeddingScope = { agentId: "agent-a", conversationId: "conversation-1" };

/** One successful reading. */
function reading(overrides: Partial<EmbeddingResetReadingView> = {}): EmbeddingResetReadingView {
  return {
    matched: [
      { spaceId: "space-a", model: "mock-embedding-v1" },
      { spaceId: "space-b", model: null },
    ],
    removedSpaces: 0,
    failedSpaces: 0,
    failedSpaceIds: [],
    nothingDeleted: true,
    remainingSpaces: 2,
    currentSpaceExists: true,
    requiresRebuild: false,
    requiresConfirmation: true,
    preview: "2 stored spaces would be removed.",
    ...overrides,
  };
}

/** A confirmed reading that removed one space and failed on one. */
function partiallyRemoved(): EmbeddingResetReadingView {
  return reading({
    removedSpaces: 1,
    failedSpaces: 1,
    failedSpaceIds: ["space-b"],
    nothingDeleted: false,
    remainingSpaces: 1,
    currentSpaceExists: false,
    requiresRebuild: true,
    requiresConfirmation: false,
    preview: null,
  });
}

/** The host's two verbs, with the spies they were built from. */
interface HostActions {
  readonly actions: EmbeddingActions;
  readonly resetSpace: ReturnType<typeof vi.fn>;
  readonly confirmResetSpace: ReturnType<typeof vi.fn>;
}

/**
 * Build the reset verbs.
 *
 * @param answers the reset answers, in call order; the last one is reused
 * @param approved what the host's confirmation answers
 * @returns the verbs
 */
function actions(
  answers: readonly EmbeddingResetRead[] = [{ ok: true, value: reading() }],
  approved = true,
): HostActions {
  let call = 0;
  const resetSpace = vi.fn(async (_scope: EmbeddingScope, _request: EmbeddingResetRequestView) => {
    const answer = answers[Math.min(call, answers.length - 1)];
    call += 1;

    return answer ?? { ok: true as const, value: reading() };
  });
  const confirmResetSpace = vi.fn(
    async (
      _scope: EmbeddingScope,
      _request: EmbeddingResetConfirmRequestView,
      _generation: number,
    ) => approved,
  );

  return {
    actions: { resetSpace, confirmResetSpace } as unknown as EmbeddingActions,
    resetSpace,
    confirmResetSpace,
  };
}

/** Render the block with a generation of 1. */
function draw(host: HostActions): void {
  render(
    <EmbeddingResetBlock
      copy={DEFAULT_EMBEDDING_COPY}
      scope={SCOPE}
      actions={host.actions}
      generation={1}
    />,
  );
}

/** Ask for the preview and wait for the matched table. */
async function preview(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  await user.click(screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetPreviewAction }));
  await screen.findByTestId("embedding-reset-matched");
}

describe("the preview", () => {
  it("sends no destructive intent and draws the matched spaces and their models", async () => {
    const user = userEvent.setup();
    const host = actions();
    draw(host);

    await preview(user);

    expect(host.resetSpace).toHaveBeenCalledTimes(1);
    expect(host.resetSpace.mock.calls[0]?.[1]).toEqual({ target: "current" });
    // The request carries no confirmation flag at all, not even `false`.
    expect(Object.keys(host.resetSpace.mock.calls[0]?.[1] ?? {})).toEqual(["target"]);

    const rows = screen.getAllByTestId("embedding-reset-matched-row");

    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("space-a");
    expect(rows[0]?.textContent).toContain("mock-embedding-v1");
    expect(rows[1]?.textContent).toContain("space-b");
    expect(rows[1]?.textContent).toContain(DEFAULT_EMBEDDING_COPY.unreported);
    expect(screen.getByTestId("embedding-reset-preview-text").textContent).toContain(
      "2 stored spaces would be removed.",
    );
    expect(screen.getByTestId("embedding-reset-confirm")).toBeTruthy();
  });

  it("states an empty target instead of drawing a deletion of nothing", async () => {
    const user = userEvent.setup();
    const host = actions([
      {
        ok: true,
        value: reading({
          matched: [],
          nothingDeleted: true,
          remainingSpaces: 1,
          preview: "No stored space matches this target.",
        }),
      },
    ]);
    draw(host);

    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetPreviewAction }),
    );

    expect(await screen.findByTestId("embedding-reset-matched-empty")).toBeTruthy();
    expect(screen.getByTestId("embedding-reset-nothing-deleted").textContent).toContain(
      DEFAULT_EMBEDDING_COPY.resetNothingDeleted,
    );
  });
});

describe("the confirmed call", () => {
  it("sends exactly the ids the preview drew, in order", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      { ok: true, value: partiallyRemoved() },
    ]);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    await waitFor(() => expect(host.resetSpace).toHaveBeenCalledTimes(2));

    const destructive = host.resetSpace.mock.calls[1]?.[1] ?? {};

    expect(destructive.target).toBe("current");
    expect(destructive.confirm).toBe(true);
    expect(destructive.expectedSpaces).toEqual(["space-a", "space-b"]);
    // The confirmation named the same set the table drew.
    expect(host.confirmResetSpace).toHaveBeenCalledTimes(1);
    expect(host.confirmResetSpace.mock.calls[0]?.[1]).toEqual({
      target: "current",
      model: null,
      matched: [
        { spaceId: "space-a", model: "mock-embedding-v1" },
        { spaceId: "space-b", model: null },
      ],
    });
  });

  it("states a partial failure, the failed ids, what remains and the rebuild", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      { ok: true, value: partiallyRemoved() },
    ]);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    expect(await screen.findByTestId("embedding-reset-result")).toBeTruthy();
    expect(screen.getByTestId("embedding-reset-removed").textContent).toBe("1");
    expect(screen.getByTestId("embedding-reset-failed").textContent).toBe("1");
    expect(screen.getByTestId("embedding-reset-failed-ids").textContent).toContain("space-b");
    expect(screen.getByTestId("embedding-reset-remaining").textContent).toBe("1");
    expect(screen.getByTestId("embedding-reset-current-exists").textContent).toBe(
      DEFAULT_EMBEDDING_COPY.deviceNo,
    );
    expect(screen.getByTestId("embedding-reset-rebuild").textContent).toContain(
      DEFAULT_EMBEDDING_COPY.resetRebuildRequired,
    );
  });

  it("states a call that deleted nothing", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      {
        ok: true,
        value: reading({
          matched: [],
          removedSpaces: 0,
          failedSpaces: 0,
          nothingDeleted: true,
          remainingSpaces: 1,
          requiresConfirmation: false,
          preview: null,
        }),
      },
    ]);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    expect(await screen.findByTestId("embedding-reset-result-nothing-deleted")).toBeTruthy();
    expect(screen.getByTestId("embedding-reset-removed").textContent).toBe("0");
  });
});

describe("the ways nothing is deleted", () => {
  it("sends nothing destructive when the reader cancels the preview", async () => {
    const user = userEvent.setup();
    const host = actions();
    draw(host);

    await preview(user);
    await user.click(screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmKeep }));

    expect(screen.queryByTestId("embedding-reset-confirm")).toBeNull();
    expect(host.resetSpace).toHaveBeenCalledTimes(1);
    expect(host.resetSpace.mock.calls[0]?.[1]).toEqual({ target: "current" });
    expect(host.confirmResetSpace).not.toHaveBeenCalled();
  });

  it("sends nothing destructive when the host's confirmation is declined", async () => {
    const user = userEvent.setup();
    const host = actions(undefined, false);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("embedding-reset-notice").getAttribute("data-kind")).toBe(
        "declined",
      ),
    );
    expect(host.confirmResetSpace).toHaveBeenCalledTimes(1);
    expect(host.resetSpace).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("embedding-reset-confirm")).toBeTruthy();
  });

  it("refuses a model target without a model id, and sends nothing", async () => {
    const user = userEvent.setup();
    const host = actions();
    draw(host);

    await user.click(screen.getByRole("radio", { name: DEFAULT_EMBEDDING_COPY.resetTargetModel }));
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetPreviewAction }),
    );

    expect(screen.getByTestId("embedding-reset-notice").getAttribute("data-kind")).toBe(
      "model-required",
    );
    expect(host.resetSpace).not.toHaveBeenCalled();
  });

  it("sends the model id once the reader supplies one", async () => {
    const user = userEvent.setup();
    const host = actions();
    draw(host);

    await user.click(screen.getByRole("radio", { name: DEFAULT_EMBEDDING_COPY.resetTargetModel }));
    await user.type(
      screen.getByLabelText(DEFAULT_EMBEDDING_COPY.resetModelLabel),
      "mock-embedding-v1",
    );
    await preview(user);

    expect(host.resetSpace.mock.calls[0]?.[1]).toEqual({
      target: "model",
      model: "mock-embedding-v1",
    });
  });
});

describe("the changed target", () => {
  it("draws both id sets and claims no deletion", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      {
        ok: false,
        kind: "target-changed",
        expectedSpaces: ["space-a", "space-b"],
        currentSpaces: ["space-a", "space-c"],
        message: "the target changed",
      },
    ]);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    const changed = await screen.findByTestId("embedding-reset-changed");

    expect(changed.textContent).toContain(DEFAULT_EMBEDDING_COPY.resetTargetChanged);
    expect(screen.getByTestId("embedding-reset-changed-expected").textContent).toBe(
      "space-a, space-b",
    );
    expect(screen.getByTestId("embedding-reset-changed-current").textContent).toBe(
      "space-a, space-c",
    );
    // Nothing was deleted, so no result block exists to claim a removal.
    expect(screen.queryByTestId("embedding-reset-result")).toBeNull();
  });

  it("previews again against the same selection", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      {
        ok: false,
        kind: "target-changed",
        expectedSpaces: ["space-a"],
        currentSpaces: ["space-a", "space-z"],
        message: "the target changed",
      },
      { ok: true, value: reading({ matched: [{ spaceId: "space-a", model: null }] }) },
    ]);
    draw(host);

    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );
    await screen.findByTestId("embedding-reset-changed");
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetPreviewAgain }),
    );

    await waitFor(() => expect(host.resetSpace).toHaveBeenCalledTimes(3));
    expect(host.resetSpace.mock.calls[2]?.[1]).toEqual({ target: "current" });
    expect(await screen.findByTestId("embedding-reset-matched-row")).toBeTruthy();
  });
});

describe("a refusal", () => {
  it("keeps the reader's selection and shows the engine sentence", async () => {
    const user = userEvent.setup();
    const host = actions([
      { ok: true, value: reading() },
      {
        ok: false,
        kind: "failed",
        error: { code: "refused", message: "the runtime has no vector index port" },
      },
    ]);
    draw(host);

    await user.click(screen.getByRole("radio", { name: DEFAULT_EMBEDDING_COPY.resetTargetAll }));
    await preview(user);
    await user.click(
      screen.getByRole("button", { name: DEFAULT_EMBEDDING_COPY.resetConfirmAction }),
    );

    const notice = await screen.findByTestId("embedding-reset-notice");

    expect(notice.textContent).toContain("the runtime has no vector index port");
    expect(
      (
        screen.getByRole("radio", {
          name: DEFAULT_EMBEDDING_COPY.resetTargetAll,
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);
    // The preview is still drawn, so the reader can decide again.
    expect(screen.getByTestId("embedding-reset-confirm")).toBeTruthy();
  });
});
