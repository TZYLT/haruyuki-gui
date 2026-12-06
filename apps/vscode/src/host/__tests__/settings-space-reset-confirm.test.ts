/**
 * The editor's consent question before stored vector spaces are deleted.
 *
 * The cases pin what the modal is asked about and what its answer means:
 *
 * - the request is the page's matched set, read field by field;
 * - a malformed request is refused before any modal is raised;
 * - a decline, a thrown prompt and a loader that cannot find the editor are all
 *   "not approved", because no answer is not consent;
 * - only the affirmative answer approves the destructive call.
 */

import { describe, expect, it, vi } from "vitest";

import {
  answerSpaceResetConfirmation,
  readSpaceResetConfirmation,
  spaceResetConfirmationDetail,
  type SpaceResetConfirmation,
} from "../settings-space-reset-confirm.js";
import { SPACE_RESET_CONFIRM_SETTINGS_ACTION } from "../../shared/settings-panel.js";

/** One confirmation request, as the page sends it. */
function request(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    target: "all",
    model: null,
    matched: [
      { spaceId: "space-a", model: "mock-embedding-v1" },
      { spaceId: "space-b", model: null },
    ],
    ...overrides,
  };
}

describe("reading the request", () => {
  it("reads the target and the matched set", () => {
    expect(readSpaceResetConfirmation(request())).toEqual({
      target: "all",
      model: null,
      matched: [
        { spaceId: "space-a", model: "mock-embedding-v1" },
        { spaceId: "space-b", model: null },
      ],
    });
  });

  it("requires a model id for a model target", () => {
    expect(readSpaceResetConfirmation(request({ target: "model" }))).toBeNull();
    expect(
      readSpaceResetConfirmation(request({ target: "model", model: "mock-embedding-v1" })),
    ).toEqual({
      target: "model",
      model: "mock-embedding-v1",
      matched: [
        { spaceId: "space-a", model: "mock-embedding-v1" },
        { spaceId: "space-b", model: null },
      ],
    });
  });

  it("refuses an undeclared target, a malformed row and an unbounded list", () => {
    expect(readSpaceResetConfirmation(request({ target: "everything" }))).toBeNull();
    expect(readSpaceResetConfirmation(request({ matched: [{ spaceId: "" }] }))).toBeNull();
    expect(readSpaceResetConfirmation(request({ matched: "space-a" }))).toBeNull();
    expect(
      readSpaceResetConfirmation(request({ matched: [{ spaceId: "space-a", model: 7 }] })),
    ).toBeNull();
  });
});

describe("the question", () => {
  it("names the ids the page drew and what an approval does", () => {
    const detail = spaceResetConfirmationDetail({
      target: "current",
      model: null,
      matched: [{ spaceId: "space-a", model: null }],
    });

    expect(detail).toContain("space-a");
    expect(detail).toContain("the space the current settings address");
    expect(detail).toContain("cannot be undone here");
  });

  it("says an empty set deletes nothing", () => {
    const detail = spaceResetConfirmationDetail({ target: "all", model: null, matched: [] });

    expect(detail).toContain("deletes nothing");
  });
});

describe("answering the action", () => {
  it("is not the owner of another action", async () => {
    expect(await answerSpaceResetConfirmation("embeddingResetSpace", request(), vi.fn())).toEqual({
      kind: "unowned",
    });
  });

  it("refuses a malformed request without raising a modal", async () => {
    const confirm = vi.fn(async () => true);

    expect(
      await answerSpaceResetConfirmation(
        SPACE_RESET_CONFIRM_SETTINGS_ACTION,
        { target: "all" },
        confirm,
      ),
    ).toEqual({ kind: "malformed" });
    expect(confirm).not.toHaveBeenCalled();
  });

  it("approves only on an affirmative answer", async () => {
    const asked: SpaceResetConfirmation[] = [];
    const confirm = vi.fn(async (value: SpaceResetConfirmation) => {
      asked.push(value);

      return true;
    });

    expect(
      await answerSpaceResetConfirmation(SPACE_RESET_CONFIRM_SETTINGS_ACTION, request(), confirm),
    ).toEqual({ kind: "answered", approved: true });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.matched.map((fact) => fact.spaceId)).toEqual(["space-a", "space-b"]);
  });

  it("keeps a decline as a decline", async () => {
    expect(
      await answerSpaceResetConfirmation(
        SPACE_RESET_CONFIRM_SETTINGS_ACTION,
        request(),
        async () => false,
      ),
    ).toEqual({ kind: "answered", approved: false });
  });

  it("treats a prompt that throws as no consent", async () => {
    expect(
      await answerSpaceResetConfirmation(
        SPACE_RESET_CONFIRM_SETTINGS_ACTION,
        request(),
        async () => {
          throw new Error("the window closed");
        },
      ),
    ).toEqual({ kind: "answered", approved: false });
  });

  it("treats a missing editor module as no consent", async () => {
    // No loader is injected here, so the default confirmer tries the editor
    // module; a test tree has none, and that must be a refusal.
    expect(
      await answerSpaceResetConfirmation(SPACE_RESET_CONFIRM_SETTINGS_ACTION, request(), undefined),
    ).toEqual({ kind: "answered", approved: false });
  });
});
