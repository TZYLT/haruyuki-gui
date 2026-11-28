import { describe, expect, it, vi } from "vitest";

import { createPanelDraftSync } from "../draft-sync.js";

const FIRST = { agentId: "agent", conversationId: "first" };
const SECOND = { agentId: "agent", conversationId: "second" };

describe("drafts across editor panels", () => {
  it("mirrors to the same conversation and clears both readers on an accepted send", async () => {
    const storage = {
      load: vi.fn().mockResolvedValue(null),
      save: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const drafts = createPanelDraftSync(storage, vi.fn());
    const writer = { target: () => FIRST, post: vi.fn() };
    const neighbour = { target: () => FIRST, post: vi.fn() };
    const unrelated = { target: () => SECOND, post: vi.fn() };
    drafts.connect(writer);
    drafts.connect(neighbour);
    drafts.connect(unrelated);

    drafts.update(FIRST, "first draft", writer);
    expect(neighbour.post).toHaveBeenCalledWith(expect.objectContaining({ text: "first draft" }));
    expect(unrelated.post).not.toHaveBeenCalled();
    expect(await drafts.read(SECOND)).toBeNull();
    expect(await drafts.read(FIRST)).toBe("first draft");

    drafts.beginSend(FIRST)(FIRST);
    expect(writer.post).toHaveBeenCalledWith(expect.objectContaining({ text: "" }));
    expect(neighbour.post).toHaveBeenLastCalledWith(expect.objectContaining({ text: "" }));
    expect(storage.save).toHaveBeenCalledWith(FIRST.conversationId, "");
    await drafts.close();
  });

  it("clears an unchanged saved draft even if a different conversation has a new edit", async () => {
    const storage = {
      load: vi.fn().mockResolvedValue("saved draft"),
      save: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const drafts = createPanelDraftSync(storage, vi.fn());
    expect(await drafts.read(FIRST)).toBe("saved draft");
    const finishSend = drafts.beginSend(FIRST);

    drafts.update(SECOND, "another draft", { target: () => SECOND, post: vi.fn() });
    finishSend(FIRST);

    expect(await drafts.read(FIRST)).toBe("");
    expect(await drafts.read(SECOND)).toBe("another draft");
    await drafts.close();
  });

  it("keeps a neighbour's newer draft through a late send receipt and a late disk read", async () => {
    let finishReading: (text: string | null) => void = () => undefined;
    const reading = new Promise<string | null>((resolve) => {
      finishReading = resolve;
    });
    const storage = {
      load: () => reading,
      save: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
    };
    const drafts = createPanelDraftSync(storage, vi.fn());
    const onDisk = drafts.read(FIRST);
    const writer = { target: () => FIRST, post: vi.fn() };
    drafts.connect(writer);
    const finishSend = drafts.beginSend(FIRST);

    drafts.update(FIRST, "new draft", writer);
    finishReading("old draft");
    finishSend(FIRST);

    expect(await onDisk).toBe("new draft");
    expect(await drafts.read(FIRST)).toBe("new draft");
    await drafts.close();
    expect(storage.save).toHaveBeenLastCalledWith(FIRST.conversationId, "new draft");
  });
});
