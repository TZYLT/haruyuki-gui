// @vitest-environment jsdom
/**
 * The memory page's editing controller.
 *
 * The tests pin the guards rather than the rendering: one confirmation at a
 * time, one request at a time, a request that cannot be replayed from a second
 * click in the same tick, and local state that stops belonging to a file or a
 * scope the reader has left. The page tests draw the same controller; these are
 * the cases a user-event sequence cannot drive fast enough.
 */

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { MemoryAck } from "./types.js";
import type { MemoryPageInjection } from "./types.js";
import type { MemoryWriteActions } from "./types.js";
import {
  memoryFileFixture,
  memoryInjectionFixture,
  memoryReadingsFixture,
} from "./test-fixtures.js";
import { useMemoryActions } from "./use-memory-actions.js";

/** A successful ack. */
function accepted(
  overrides: Partial<{ committed: boolean; commitSha: string | null }> = {},
): MemoryAck {
  return {
    ok: true,
    committed: true,
    commitSha: "0123456789abcdef0123456789abcdef01234567",
    ...overrides,
  };
}

/** Two write verbs whose answers a test controls. */
function writeSpies(ack: MemoryAck = accepted()): {
  readonly writes: MemoryWriteActions;
  readonly saveFile: ReturnType<typeof vi.fn>;
  readonly deleteFile: ReturnType<typeof vi.fn>;
} {
  const saveFile = vi.fn(async (input: { readonly path: string; readonly content: string }) => {
    void input;
    return ack;
  });
  const deleteFile = vi.fn(async (input: { readonly path: string }) => {
    void input;
    return ack;
  });

  return { writes: { saveFile, deleteFile }, saveFile, deleteFile };
}

/**
 * Render the hook.
 *
 * @param injection the injection the hook reads
 * @returns the render result
 */
function renderActions(injection: MemoryPageInjection) {
  return renderHook(
    ({ current }: { readonly current: MemoryPageInjection }) => useMemoryActions(current),
    { initialProps: { current: injection } },
  );
}

describe("useMemoryActions", () => {
  it("seeds the editor from the file and tracks a dirty draft", () => {
    const { writes } = writeSpies();
    const { result } = renderActions(memoryInjectionFixture({ writes }));

    expect(result.current.editable).toBe(true);
    expect(result.current.draft).toBe(memoryFileFixture().content);
    expect(result.current.dirty).toBe(false);

    act(() => {
      result.current.edit("changed");
    });

    expect(result.current.draft).toBe("changed");
    expect(result.current.dirty).toBe(true);

    act(() => {
      result.current.discard();
    });

    expect(result.current.draft).toBe(memoryFileFixture().content);
    expect(result.current.dirty).toBe(false);
  });

  it("is read-only when the host injected no write verbs", () => {
    const { result } = renderActions(memoryInjectionFixture());

    expect(result.current.editable).toBe(false);
    expect(result.current.draft).toBeNull();

    act(() => {
      result.current.arm("delete");
      result.current.confirm();
    });

    expect(result.current.armed).toBeNull();
  });

  it("keeps one confirmation open and sends nothing until it is confirmed", () => {
    const { writes, deleteFile } = writeSpies();
    const { result } = renderActions(memoryInjectionFixture({ writes }));

    act(() => {
      result.current.arm("delete");
    });

    expect(result.current.armed).toBe("delete");

    act(() => {
      result.current.arm("save");
      result.current.arm("delete");
    });

    expect(result.current.armed).toBe("delete");
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it("ignores a confirmation nothing armed", () => {
    const { writes, deleteFile } = writeSpies();
    const { result } = renderActions(memoryInjectionFixture({ writes }));

    act(() => {
      result.current.confirm();
    });

    expect(deleteFile).not.toHaveBeenCalled();
  });

  it("cannot be replayed from a second click in the same tick", async () => {
    const { writes, deleteFile } = writeSpies();
    const { result } = renderActions(memoryInjectionFixture({ writes }));

    act(() => {
      result.current.arm("delete");
    });

    await act(async () => {
      result.current.confirm();
      result.current.confirm();
    });

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(deleteFile).toHaveBeenCalledWith({ path: memoryFileFixture().path });
  });

  it("sends the draft, reports the accepted answer and asks for a re-read", async () => {
    const { writes, saveFile } = writeSpies();
    const reloadFile = vi.fn();
    const { result } = renderActions(memoryInjectionFixture({ writes, actions: { reloadFile } }));

    act(() => {
      result.current.edit("edited by the reader");
      result.current.arm("save");
    });

    await act(async () => {
      result.current.confirm();
    });

    expect(saveFile).toHaveBeenCalledWith({
      path: memoryFileFixture().path,
      content: "edited by the reader",
    });
    expect(result.current.notice).toEqual({
      kind: "save-accepted",
      path: memoryFileFixture().path,
      committed: true,
      commitSha: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(reloadFile).toHaveBeenCalledTimes(1);
    expect(result.current.busy).toBeNull();
    expect(result.current.draft).toBe(memoryFileFixture().content);
  });

  it("reports an accepted deletion and asks for the list to be re-read", async () => {
    const { writes, deleteFile } = writeSpies();
    const reloadList = vi.fn();
    const { result } = renderActions(memoryInjectionFixture({ writes, actions: { reloadList } }));

    act(() => {
      result.current.arm("delete");
    });

    await act(async () => {
      result.current.confirm();
    });

    expect(deleteFile).toHaveBeenCalledTimes(1);
    expect(result.current.notice).toEqual({
      kind: "delete-accepted",
      path: memoryFileFixture().path,
      committed: true,
      commitSha: "0123456789abcdef0123456789abcdef01234567",
    });
    expect(reloadList).toHaveBeenCalledTimes(1);
  });

  it("relays the engine's refusal instead of claiming success", async () => {
    const { writes } = writeSpies({
      ok: false,
      failure: { kind: "permission-denied", message: "the store is read-only" },
    });
    const reloadList = vi.fn();
    const { result } = renderActions(memoryInjectionFixture({ writes, actions: { reloadList } }));

    act(() => {
      result.current.arm("delete");
    });

    await act(async () => {
      result.current.confirm();
    });

    expect(result.current.notice).toEqual({
      kind: "action-failed",
      path: memoryFileFixture().path,
      failure: { kind: "permission-denied", message: "the store is read-only" },
    });
    expect(reloadList).not.toHaveBeenCalled();
  });

  it("turns a rejected action into a transport failure", async () => {
    const saveFile = vi.fn(async () => {
      throw new Error("the bridge closed");
    });
    const writes: MemoryWriteActions = {
      saveFile,
      deleteFile: vi.fn(async () => accepted()),
    };
    const { result } = renderActions(memoryInjectionFixture({ writes }));

    act(() => {
      result.current.edit("draft");
      result.current.arm("save");
    });

    await act(async () => {
      result.current.confirm();
    });

    expect(result.current.notice).toEqual({
      kind: "action-failed",
      path: memoryFileFixture().path,
      failure: { kind: "transport", message: "the bridge closed" },
    });
  });

  it("drops a draft and a confirmation that belong to a file the reader left", () => {
    const { writes } = writeSpies();
    const first = memoryInjectionFixture({ writes });
    const { result, rerender } = renderActions(first);

    act(() => {
      result.current.edit("draft for the first file");
      result.current.arm("delete");
    });

    const second: MemoryPageInjection = {
      ...first,
      readings: memoryReadingsFixture({
        scope: first.scope,
        file: {
          kind: "ready",
          file: memoryFileFixture({ path: "notes/other.md", content: "other file" }),
        },
      }),
    };

    rerender({ current: second });

    expect(result.current.armed).toBeNull();
    expect(result.current.draft).toBe("other file");
    expect(result.current.dirty).toBe(false);
  });

  it("hides a notice that belongs to a scope the page left", () => {
    const { writes } = writeSpies();
    const first = memoryInjectionFixture({ writes });
    const { result, rerender } = renderActions(first);

    act(() => {
      result.current.arm("delete");
    });

    const second: MemoryPageInjection = {
      ...first,
      scope: { ...first.scope, homeId: "home-b" },
    };

    rerender({ current: second });

    expect(result.current.notice).toBeNull();
  });
});
