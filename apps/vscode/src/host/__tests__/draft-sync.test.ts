import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { draftPath, type CommandReply } from "@haruyuki/core";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";

import { createConversationFeed } from "../conversation-feed.js";
import { createPanelDraftSync } from "../draft-sync.js";
import { PANEL_SHELL, createPanelDrafts, panelDraftKey } from "../panel-drafts.js";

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

/** One activation the sync files drafts under. */
type Activation = { readonly home: string; readonly generation: number };

/** A reader plus the spy its document posts through. */
interface TestReader {
  readonly reader: {
    target: () => { readonly agentId: string; readonly conversationId: string } | null;
    post: (message: unknown) => void;
    instanceId: string;
    activation?: () => Activation | null;
  };
  readonly post: Mock<(message: unknown) => void>;
}

/**
 * Build one document's reader.
 *
 * @param target what this document currently shows
 * @param instanceId the panel host's opaque instance key
 * @param activation the activation this document is bound to
 * @returns the reader and its post spy
 */
function readerFor(
  target: () => { readonly agentId: string; readonly conversationId: string } | null,
  instanceId: string,
  activation?: () => Activation | null,
): TestReader {
  const post = vi.fn<(message: unknown) => void>();

  return {
    reader: {
      target,
      post,
      instanceId,
      ...(activation === undefined ? {} : { activation }),
    },
    post,
  };
}

/** A storage stub that records the scope every accepted write carries. */
function scopedStorage() {
  return {
    load: vi.fn().mockResolvedValue(null),
    save: vi.fn().mockResolvedValue(undefined),
    close: vi.fn().mockResolvedValue(undefined),
  };
}

const HOME_A = "/homes/alpha";
const HOME_B = "/homes/beta";
const AGENT_A = "agent-a";
const AGENT_B = "agent-b";

describe("one fact per draft", () => {
  it("keeps one live copy shared by two instances of the conversation", async () => {
    const storage = scopedStorage();
    const activation = (): Activation => ({ home: HOME_A, generation: 3 });
    const drafts = createPanelDraftSync(storage, vi.fn(), { activation });
    const first = readerFor(() => FIRST, "panel-a", activation);
    const second = readerFor(() => FIRST, "panel-b", activation);

    drafts.connect(first.reader);
    drafts.connect(second.reader);

    drafts.update(FIRST, "one sentence", first.reader);
    expect(second.post).toHaveBeenCalledWith(expect.objectContaining({ text: "one sentence" }));

    drafts.update(FIRST, "one sentence, finished", second.reader);
    expect(first.post).toHaveBeenLastCalledWith(
      expect.objectContaining({ text: "one sentence, finished" }),
    );

    // One slot: both instances read the last text, not their own earlier text.
    expect(await drafts.read(FIRST)).toBe("one sentence, finished");
    expect(await drafts.read(FIRST)).toBe("one sentence, finished");

    await drafts.close();
    expect(storage.save).toHaveBeenLastCalledWith(FIRST.conversationId, "one sentence, finished", {
      home: HOME_A,
      agentId: FIRST.agentId,
    });
  });

  it("keeps two agents' default conversations apart", async () => {
    const storage = scopedStorage();
    const activation = (): Activation => ({ home: HOME_A, generation: 1 });
    const sync = createPanelDraftSync(storage, vi.fn(), { activation });
    const defaultA = { agentId: AGENT_A, conversationId: "default" };
    const defaultB = { agentId: AGENT_B, conversationId: "default" };
    const instanceA = readerFor(() => defaultA, "panel-a", activation);
    const instanceB = readerFor(() => defaultB, "panel-b", activation);

    sync.connect(instanceA.reader);
    sync.connect(instanceB.reader);

    sync.update(defaultA, "agent a's sentence", instanceA.reader);
    sync.update(defaultB, "agent b's sentence", instanceB.reader);

    expect(await sync.read(defaultA)).toBe("agent a's sentence");
    expect(await sync.read(defaultB)).toBe("agent b's sentence");

    // Neither page is ever handed the other agent's text for the same id.
    expect(instanceA.post).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: "agent b's sentence" }),
    );
    expect(instanceB.post).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: "agent a's sentence" }),
    );

    await sync.close();
    expect(storage.save).toHaveBeenCalledWith("default", "agent a's sentence", {
      home: HOME_A,
      agentId: AGENT_A,
    });
    expect(storage.save).toHaveBeenCalledWith("default", "agent b's sentence", {
      home: HOME_A,
      agentId: AGENT_B,
    });
  });
});

describe("a home that moved", () => {
  it("refuses an old home's write instead of filing it under the new home", async () => {
    const storage = scopedStorage();
    let activation: Activation = { home: HOME_A, generation: 1 };
    const readActivation = (): Activation => activation;
    const log = vi.fn();
    const sync = createPanelDraftSync(storage, log, { activation: readActivation });
    const stale = readerFor(
      () => FIRST,
      "panel-a",
      () => ({ home: HOME_A, generation: 1 }),
    );
    sync.connect(stale.reader);

    sync.update(FIRST, "written in the old home", stale.reader);

    activation = { home: HOME_B, generation: 2 };
    const fresh = readerFor(
      () => FIRST,
      "panel-b",
      () => ({ home: HOME_B, generation: 2 }),
    );
    sync.connect(fresh.reader);

    const savesBefore = storage.save.mock.calls.length;

    sync.update(FIRST, "a late keystroke from the old home", stale.reader);
    expect(storage.save.mock.calls.length).toBe(savesBefore);
    expect(fresh.post).not.toHaveBeenCalledWith(
      expect.objectContaining({ text: "a late keystroke from the old home" }),
    );
    expect(log).toHaveBeenCalledWith("PANEL_DRAFT_STALE_WRITE");

    // The new home's own page writes its own draft, in its own slot.
    sync.update(FIRST, "written in the new home", fresh.reader);
    expect(await sync.read(FIRST, fresh.reader)).toBe("written in the new home");

    // A document still bound to the home this host no longer serves is not
    // answered at all: the read belongs to the activation it was asked under,
    // and that activation is not the one this window names now.
    expect(await sync.read(FIRST, stale.reader)).toBeNull();

    await sync.close();
    expect(storage.save).toHaveBeenCalledWith(FIRST.conversationId, "written in the old home", {
      home: HOME_A,
      agentId: FIRST.agentId,
    });
    expect(storage.save).toHaveBeenCalledWith(FIRST.conversationId, "written in the new home", {
      home: HOME_B,
      agentId: FIRST.agentId,
    });
  });

  it("drops a receipt from a previous generation instead of clearing the new draft", async () => {
    const storage = scopedStorage();
    let activation: Activation = { home: HOME_A, generation: 1 };
    const sync = createPanelDraftSync(storage, vi.fn(), { activation: () => activation });
    const document = readerFor(
      () => FIRST,
      "panel-a",
      () => activation,
    );
    sync.connect(document.reader);

    sync.update(FIRST, "typed before the restart", document.reader);
    const finish = sync.beginSend(FIRST);

    activation = { home: HOME_A, generation: 2 };
    sync.update(FIRST, "typed after the restart", document.reader);
    finish(FIRST);

    expect(await sync.read(FIRST)).toBe("typed after the restart");

    await sync.close();
    expect(storage.save).not.toHaveBeenCalledWith(FIRST.conversationId, "", expect.anything());
    expect(storage.save).toHaveBeenLastCalledWith(
      FIRST.conversationId,
      "typed after the restart",
      expect.objectContaining({ home: HOME_A }),
    );
  });
});

describe("closing one panel", () => {
  it("refuses writes while no activation is live, and resumes when one is", async () => {
    const storage = scopedStorage();
    const log = vi.fn();
    let activation: Activation | null = null;
    const sync = createPanelDraftSync(storage, log, { activation: () => activation });
    const document = readerFor(
      () => FIRST,
      "panel-a",
      () => activation,
    );
    sync.connect(document.reader);

    sync.update(FIRST, "typed while disconnected", document.reader);
    expect(storage.save).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith("PANEL_DRAFT_STALE_WRITE");
    expect(await sync.read(FIRST, document.reader)).toBeNull();

    activation = { home: HOME_A, generation: 1 };
    sync.update(FIRST, "typed after reconnecting", document.reader);

    expect(await sync.read(FIRST, document.reader)).toBe("typed after reconnecting");

    await sync.close();
  });

  it("flushes a draft accepted before the conversation settled", async () => {
    const storage = scopedStorage();
    const activation = (): Activation => ({ home: HOME_A, generation: 1 });
    const sync = createPanelDraftSync(storage, vi.fn(), { activation });
    let target: { readonly agentId: string; readonly conversationId: string } | null = FIRST;
    const document = readerFor(() => target, "panel-a", activation);
    const disconnect = sync.connect(document.reader);

    sync.update(FIRST, "accepted, then the feed cleared", document.reader);

    // The feed re-resolving clears the identity before the page tears down; the
    // accepted text still has to reach the disk.
    target = null;
    disconnect();

    expect(storage.save).toHaveBeenCalledWith(
      FIRST.conversationId,
      "accepted, then the feed cleared",
      expect.objectContaining({ home: HOME_A }),
    );

    await sync.close();
  });

  it("releases only its own instance and leaves the neighbour's draft alone", async () => {
    const storage = scopedStorage();
    const activation = (): Activation => ({ home: HOME_A, generation: 1 });
    const sync = createPanelDraftSync(storage, vi.fn(), { activation });
    const first = readerFor(() => FIRST, "panel-a", activation);
    const second = readerFor(() => SECOND, "panel-b", activation);
    const disconnectFirst = sync.connect(first.reader);
    sync.connect(second.reader);

    sync.update(FIRST, "belongs to the first panel", first.reader);
    sync.update(SECOND, "belongs to the second panel", second.reader);
    storage.save.mockClear();
    first.post.mockClear();

    disconnectFirst();
    disconnectFirst();

    // Only the closing instance's accepted text is flushed; the other panel's
    // pending draft is neither written nor cleared on its behalf.
    expect(storage.save).toHaveBeenCalledWith(FIRST.conversationId, "belongs to the first panel", {
      home: HOME_A,
      agentId: FIRST.agentId,
    });
    expect(storage.save).not.toHaveBeenCalledWith(
      SECOND.conversationId,
      expect.anything(),
      expect.anything(),
    );
    expect(storage.save).not.toHaveBeenCalledWith(FIRST.conversationId, "", expect.anything());
    expect(second.post).not.toHaveBeenCalledWith(expect.objectContaining({ text: "" }));
    expect(await sync.read(SECOND)).toBe("belongs to the second panel");

    // The neighbour keeps its own writer, and the closed panel is not mirrored.
    sync.update(SECOND, "second panel keeps typing", second.reader);
    expect(first.post).not.toHaveBeenCalled();

    await sync.close();
    expect(storage.save).toHaveBeenLastCalledWith(
      SECOND.conversationId,
      "second panel keeps typing",
      { home: HOME_A, agentId: SECOND.agentId },
    );
  });
});

describe("drafts on disk, through the real store", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  });

  /** @returns a fresh global-storage stand-in and the file the store writes */
  function makeRoot(): { root: string; file: string } {
    const root = mkdtempSync(join(tmpdir(), "haruyuki-drafts-"));
    roots.push(root);
    mkdirSync(join(root, "layout"), { recursive: true });

    return { root, file: draftPath(root, PANEL_SHELL) };
  }

  it("stores two agents' default drafts under two keys and reads them back", async () => {
    const { root } = makeRoot();
    const log = vi.fn();
    const drafts = createPanelDrafts({ globalStorage: root, log, home: () => HOME_A });
    const activation = (): Activation => ({ home: HOME_A, generation: 1 });
    const sync = createPanelDraftSync(drafts, log, { activation });
    const defaultA = { agentId: AGENT_A, conversationId: "default" };
    const defaultB = { agentId: AGENT_B, conversationId: "default" };

    sync.update(defaultA, "for agent a", readerFor(() => defaultA, "panel-a", activation).reader);
    sync.update(defaultB, "for agent b", readerFor(() => defaultB, "panel-b", activation).reader);
    await sync.close();

    const reopened = createPanelDrafts({ globalStorage: root, log, home: () => HOME_A });

    expect(await reopened.load("default", { home: HOME_A, agentId: AGENT_A })).toBe("for agent a");
    expect(await reopened.load("default", { home: HOME_A, agentId: AGENT_B })).toBe("for agent b");
    expect(await reopened.load("default", { home: HOME_A, agentId: "agent-c" })).toBeNull();
    await reopened.close();
  });

  it("adopts a provable pre-scope default draft and leaves an unprovable one alone", async () => {
    const { root, file } = makeRoot();
    const legacy = {
      version: 1,
      drafts: {
        default: { text: "a sentence from before scopes", updatedAt: new Date().toISOString() },
      },
    };
    writeFileSync(file, JSON.stringify(legacy));

    const log = vi.fn();
    const provable = createPanelDrafts({
      globalStorage: root,
      log,
      home: () => HOME_A,
      soleAgent: async () => AGENT_A,
      verifyLegacyDefault: async () => true,
    });

    expect(await provable.load("default", { home: HOME_A, agentId: AGENT_A })).toBe(
      "a sentence from before scopes",
    );
    await provable.close();

    // The moved entry now lives under the scoped key and only there.
    const document = JSON.parse(readFileSync(file, "utf8")) as { drafts: Record<string, unknown> };
    expect(document.drafts["default"]).toBeUndefined();
    expect(Object.keys(document.drafts)).toHaveLength(1);
    expect(existsSync(`${file.slice(0, -".json".length)}.legacy-owner.json`)).toBe(true);

    const { root: otherRoot, file: otherFile } = makeRoot();
    writeFileSync(otherFile, JSON.stringify(legacy));

    const unprovable = createPanelDrafts({
      globalStorage: otherRoot,
      log,
      home: () => HOME_A,
      soleAgent: async () => AGENT_A,
      verifyLegacyDefault: async () => false,
    });

    expect(await unprovable.load("default", { home: HOME_A, agentId: AGENT_A })).toBeNull();
    await unprovable.close();

    const untouched = JSON.parse(readFileSync(otherFile, "utf8")) as {
      drafts: Record<string, unknown>;
    };
    expect(untouched.drafts["default"]).toBeDefined();
  });

  it("does not hand one home's pre-scope entry to another home", async () => {
    const { root, file } = makeRoot();
    const legacy = {
      version: 1,
      drafts: { default: { text: "owned by the first home", updatedAt: new Date().toISOString() } },
    };
    writeFileSync(file, JSON.stringify(legacy));

    const log = vi.fn();
    const first = createPanelDrafts({
      globalStorage: root,
      log,
      home: () => HOME_A,
      soleAgent: async () => AGENT_A,
      verifyLegacyDefault: async () => true,
    });

    expect(await first.load("default", { home: HOME_A, agentId: AGENT_A })).toBe(
      "owned by the first home",
    );
    await first.close();

    const second = createPanelDrafts({
      globalStorage: root,
      log,
      home: () => HOME_B,
      soleAgent: async () => AGENT_A,
      verifyLegacyDefault: async () => true,
    });

    // The second home never owned the pre-scope entries: it reads nothing and
    // leaves the file's scoped entry alone.
    expect(await second.load("default", { home: HOME_B, agentId: AGENT_A })).toBeNull();
    await second.close();

    const document = JSON.parse(readFileSync(file, "utf8")) as { drafts: Record<string, unknown> };
    expect(Object.keys(document.drafts)).toHaveLength(1);
    expect(
      document.drafts[panelDraftKey({ home: HOME_A, agentId: AGENT_A }, "default")],
    ).toBeDefined();
  });
});

describe("answers from an activation that moved", () => {
  it("drops a resolution whose generation changed before it answered", async () => {
    let generation = 1;
    const answer: { release: (value: CommandReply) => void } = { release: () => undefined };
    const stalled = new Promise<CommandReply>((resolve) => {
      answer.release = resolve;
    });
    const feed = createConversationFeed({
      invoke: () => stalled,
      generation: () => generation,
    });

    const resolving = feed.resolve();
    generation = 2;
    answer.release({ ok: true, completion: "answered", data: { agents: [{ id: "a-first" }] } });
    await resolving;

    // The answer describes the child this feed no longer shows.
    expect(feed.identity).toBeNull();
    expect(feed.settled).toBe(false);
  });

  it("drops a history page the activation moved away from", async () => {
    let generation = 1;
    const answer: { release: (value: CommandReply) => void } = { release: () => undefined };
    const feed = createConversationFeed({
      invoke: () =>
        new Promise<CommandReply>((resolve) => {
          answer.release = resolve;
        }),
      target: { agentId: AGENT_A, conversationId: "default" },
      generation: () => generation,
    });

    const reading = feed.history(null);
    generation = 2;
    answer.release({
      ok: true,
      completion: "answered",
      data: {
        messages: [{ id: "m-1", message_type: "user_message", content: "hello" }],
        has_more: false,
        next_before: null,
      },
    });

    const page = await reading;
    expect(page.blocks).toEqual([]);
    expect(page.error).not.toBeNull();
  });
});
