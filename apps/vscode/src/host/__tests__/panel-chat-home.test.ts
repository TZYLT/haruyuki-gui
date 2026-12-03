/**
 * A conversation panel's home is part of its target.
 *
 * The panel keeps the pair it bound, and the same agent/conversation ids can
 * exist in another engine home. After adoption the old panel must refuse to
 * send rather than reusing those ids against the new engine; a same-home
 * reconnect, which only changes the child generation, must still send.
 */

import { describe, expect, it, vi } from "vitest";

import { createConversationFeed } from "../conversation-feed.js";
import {
  createHomeScopedChat,
  createHomeScopedFeed,
  createHomeScopedSend,
} from "../home-scoped-chat.js";
import { createPanelChat, type PanelChatDeps } from "../panel-chat.js";

/** A sender double that binds once and accepts every message. */
function senderDouble(): PanelChatDeps["sender"] {
  return {
    start: vi.fn(async () => ({
      ok: true as const,
      pair: { agentId: "agent-a", conversationId: "conversation-a" },
      createdAgent: false,
    })),
    send: vi.fn(async () => ({ ok: true as const, disposition: "started" as const })),
  };
}

/** Build one chat whose bound home is controlled by the test. */
function chatWithHome(home: () => string): {
  readonly chat: ReturnType<typeof createPanelChat>;
  readonly sender: PanelChatDeps["sender"];
  readonly abort: ReturnType<typeof vi.fn>;
  readonly drafts: { load: ReturnType<typeof vi.fn>; save: ReturnType<typeof vi.fn> };
  readonly log: ReturnType<typeof vi.fn>;
} {
  const sender = senderDouble();
  const abort = vi.fn(async () => undefined);
  const drafts = {
    load: vi.fn(async () => null),
    save: vi.fn(async () => undefined),
  };
  const log = vi.fn();

  const chat = createPanelChat({
    sender,
    knownPair: () => ({ agentId: "agent-a", conversationId: "conversation-a" }),
    boundHome: {
      capture: () => home(),
      current: (token) => token === home(),
    },
    abort,
    drafts,
    log,
  });

  return { chat, sender, abort, drafts, log };
}

describe("a conversation panel across a home change", () => {
  it("refuses to send a bound pair after the home changes", async () => {
    let home = "home-a";
    const { chat, sender } = chatWithHome(() => home);

    await expect(chat.send("one")).resolves.toEqual({ kind: "accepted" });
    expect(sender.send).toHaveBeenCalledTimes(1);

    home = "home-b";

    await expect(chat.send("two")).resolves.toEqual({
      kind: "failed",
      reason: "The engine home changed; reopen this conversation.",
    });
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.start).toHaveBeenCalledTimes(1);
  });

  it("refuses a bind that finishes after the home changes", async () => {
    let home = "home-a";
    const { chat, sender } = chatWithHome(() => home);
    const response = await senderDouble().start(null);
    let complete!: (value: typeof response) => void;
    vi.mocked(sender.start).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    );

    const sending = chat.send("one");
    home = "home-b";
    complete(response);

    await expect(sending).resolves.toEqual({
      kind: "failed",
      reason: "The engine home changed; reopen this conversation.",
    });
    expect(sender.send).not.toHaveBeenCalled();
  });

  it("refuses an open page's old target after the home changes", async () => {
    let home = "home-a";
    const inner = vi.fn(async () => ({ kind: "accepted" as const }));
    const send = createHomeScopedSend(() => home, home, inner);

    await expect(send("one")).resolves.toEqual({ kind: "accepted" });
    home = "home-b";

    await expect(send("two")).resolves.toEqual({
      kind: "failed",
      reason: "The engine home changed; reopen this conversation.",
    });
    expect(inner).toHaveBeenCalledTimes(1);
  });

  it("blocks stale stop and draft verbs on a bound panel", async () => {
    let home = "home-a";
    const { chat, abort, drafts } = chatWithHome(() => home);

    await chat.send("one");
    expect(drafts.load).not.toHaveBeenCalled();

    home = "home-b";
    chat.stop();
    await expect(chat.readDraft()).resolves.toBeNull();
    await chat.writeDraft("two");

    expect(abort).not.toHaveBeenCalled();
    expect(drafts.load).not.toHaveBeenCalled();
    expect(drafts.save).not.toHaveBeenCalled();
  });

  it("blocks every page verb after the home changes", async () => {
    let home = "home-a";
    const verbs = {
      send: vi.fn(async () => ({ kind: "accepted" as const })),
      stop: vi.fn(),
      readDraft: vi.fn(async () => "draft"),
      writeDraft: vi.fn(async () => undefined),
    };
    const scoped = createHomeScopedChat(() => home, home, verbs);

    await scoped.send("one");
    scoped.stop();
    await expect(scoped.readDraft()).resolves.toBe("draft");
    await scoped.writeDraft("two");
    expect(verbs.stop).toHaveBeenCalledTimes(1);

    home = "home-b";
    await expect(scoped.send("three")).resolves.toMatchObject({ kind: "failed" });
    scoped.stop();
    await expect(scoped.readDraft()).resolves.toBeNull();
    await scoped.writeDraft("four");

    expect(verbs.send).toHaveBeenCalledTimes(1);
    expect(verbs.stop).toHaveBeenCalledTimes(1);
    expect(verbs.readDraft).toHaveBeenCalledTimes(1);
    expect(verbs.writeDraft).toHaveBeenCalledTimes(1);
  });

  it("refuses an old targeted feed's history read in the new home", async () => {
    let home = "home-a";
    const invoke = vi.fn(async () => ({ ok: true as const, completion: "answered" as const }));
    const feed = createConversationFeed({
      target: { agentId: "agent-a", conversationId: "default" },
      invoke: invoke as never,
    });
    const scoped = createHomeScopedFeed(() => home, "home-a", feed);

    home = "home-b";

    await expect(scoped.history(null)).resolves.toMatchObject({
      blocks: [],
      error: "The engine home changed; reopen this conversation.",
    });
    expect(invoke).not.toHaveBeenCalled();
  });

  it("keeps sending while the home stays the same", async () => {
    const { chat, sender } = chatWithHome(() => "home-a");

    await expect(chat.send("one")).resolves.toEqual({ kind: "accepted" });
    await expect(chat.send("two")).resolves.toEqual({ kind: "accepted" });

    expect(sender.send).toHaveBeenCalledTimes(2);
    expect(sender.start).toHaveBeenCalledTimes(1);
  });
});

describe("a panel's draft verbs and the home they belong to", () => {
  /**
   * @param draftScope the scope the assembly names, when it can name one
   * @returns the chat, its sender double and the draft store double
   */
  function chatWithScope(
    draftScope?: (target: { agentId: string; conversationId: string }) => {
      home: string;
      agentId: string;
    } | null,
  ) {
    const sender = senderDouble();
    const drafts = {
      load: vi.fn(async () => "kept"),
      save: vi.fn(async () => undefined),
    };

    const chat = createPanelChat({
      sender,
      knownPair: () => ({ agentId: "agent-a", conversationId: "conversation-a" }),
      abort: vi.fn(async () => undefined),
      drafts,
      ...(draftScope === undefined ? {} : { draftScope }),
      log: vi.fn(),
    });

    return { chat, drafts };
  }

  it("reads and writes under the home and agent the assembly names", async () => {
    const { chat, drafts } = chatWithScope((target) => ({
      home: "home-a",
      agentId: target.agentId,
    }));

    await expect(chat.readDraft()).resolves.toBe("kept");
    await chat.writeDraft("half a sentence");

    // The fallback verbs file the text under the same key the draft mirror
    // writes, so a build without a mirror does not lose the sentence into
    // another home's conversation with the same id.
    expect(drafts.load).toHaveBeenCalledWith("conversation-a", {
      home: "home-a",
      agentId: "agent-a",
    });
    expect(drafts.save).toHaveBeenCalledWith("conversation-a", "half a sentence", {
      home: "home-a",
      agentId: "agent-a",
    });
  });

  it("keeps the legacy key when the assembly cannot name a home", async () => {
    const { chat, drafts } = chatWithScope();

    await chat.readDraft();
    await chat.writeDraft("half a sentence");

    // No scope is not an empty scope: the page gets the old key exactly, rather
    // than a guessed one that would strand the text.
    expect(drafts.load).toHaveBeenCalledWith("conversation-a", undefined);
    expect(drafts.save).toHaveBeenCalledWith("conversation-a", "half a sentence", undefined);
  });

  it("keeps the legacy key when the assembly names no scope for this pair", async () => {
    const { chat, drafts } = chatWithScope(() => null);

    await chat.writeDraft("half a sentence");

    expect(drafts.save).toHaveBeenCalledWith("conversation-a", "half a sentence", undefined);
  });
});
