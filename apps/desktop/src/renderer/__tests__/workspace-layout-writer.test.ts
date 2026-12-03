import type { LayoutDoc, LayoutSaveAck } from "@haruyuki/protocol";
import { describe, expect, it, vi } from "vitest";

import { createWorkspaceLayoutWriter } from "../workspace-layout-writer.js";

function layout(tabId: string): LayoutDoc {
  return {
    version: 1,
    root: { type: "panel", id: "main", tabs: [{ tabId, pageId: "conversation" }] },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("the workspace layout writer", () => {
  it("does not let an in-flight save's snapshot switch the active workspace back", async () => {
    const firstAck = deferred<LayoutSaveAck>();
    const secondAck = deferred<LayoutSaveAck>();
    const save = vi
      .fn<(_doc: LayoutDoc, _revision: number) => Promise<LayoutSaveAck>>()
      .mockReturnValueOnce(firstAck.promise)
      .mockReturnValueOnce(secondAck.promise);
    const show = vi.fn();
    const start = layout("start");
    const first = layout("first");
    const last = layout("last");
    const writer = createWorkspaceLayoutWriter(
      { doc: start, revision: 0 },
      { save, show, onFailure: vi.fn() },
    );

    const inFlight = writer.save(first);
    const queued = writer.save(last);
    writer.receive(first, 1);
    expect(show).toHaveBeenLastCalledWith(last, 0);
    firstAck.resolve({ ok: true, revision: 1 });
    await expect(inFlight).resolves.toBe(true);
    expect(save).toHaveBeenLastCalledWith(last, 1);

    writer.receive(last, 2);
    secondAck.resolve({ ok: true, revision: 2 });
    await expect(queued).resolves.toBe(true);
    expect(show).toHaveBeenLastCalledWith(last, 2);
    writer.receive(first, 1);
    expect(show).toHaveBeenLastCalledWith(last, 2);
  });

  it("keeps a refused layout visible and makes it retryable", async () => {
    const initial = layout("start");
    const changed = layout("edited");
    const onFailure = vi.fn();
    const show = vi.fn();
    const save = vi
      .fn<(_doc: LayoutDoc, _revision: number) => Promise<LayoutSaveAck>>()
      .mockResolvedValueOnce({ ok: false, revision: 0, code: "LAYOUT_IO_ERROR" })
      .mockResolvedValueOnce({ ok: true, revision: 1 });
    const writer = createWorkspaceLayoutWriter(
      { doc: initial, revision: 0 },
      { save, show, onFailure },
    );

    await expect(writer.save(changed)).resolves.toBe(false);
    expect(onFailure).toHaveBeenLastCalledWith("LAYOUT_IO_ERROR");
    writer.receive(initial, 0);
    expect(show).toHaveBeenLastCalledWith(changed, 0);

    await expect(writer.retry()).resolves.toBe(true);
    expect(save).toHaveBeenLastCalledWith(changed, 0);
    expect(show).toHaveBeenLastCalledWith(changed, 1);
    expect(onFailure).toHaveBeenLastCalledWith(null);
  });
});
