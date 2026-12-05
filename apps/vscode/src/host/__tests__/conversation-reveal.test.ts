/**
 * The channel that carries a proven pointer to the conversation document it names.
 *
 * The cases pin what a pointer's lifetime means:
 *
 * - a pointer held before the document is listening waits, and is delivered when the
 *   document says it is ready;
 * - it is delivered once: a second ready statement does not replay a pointer the
 *   reader has already been moved by;
 * - a pointer held under a generation that has since moved is dropped rather than
 *   delivered into another engine's panel;
 * - a document only ever hears pointers for its own pair;
 * - disposal leaves nothing behind to deliver.
 *
 * The "delivered once" case is the mutation check for the consumption rule: keeping
 * the waiting slot after a delivery makes it red.
 */

import { describe, expect, it, vi } from "vitest";

import {
  conversationRevealReadyMessage,
  type ConversationRevealMessage,
} from "../../shared/conversation-reveal-messages.js";
import { createConversationRevealChannel } from "../conversation-reveal.js";

/** The pair every case publishes for. */
const TARGET = { agentId: "agent-a", conversationId: "conversation-1" } as const;

/** Another pair, for the cases that check a document is not handed a stranger's pointer. */
const OTHER = { agentId: "agent-a", conversationId: "conversation-2" } as const;

/** One pointer, captured at the generation the cases run under. */
function pointer(overrides: { readonly generation?: number; readonly messageId?: string } = {}) {
  return {
    ...TARGET,
    messageId: overrides.messageId ?? "message-1",
    generation: overrides.generation ?? 4,
  };
}

/** One channel plus the recordings a case asserts through. */
interface Harness {
  readonly channel: ReturnType<typeof createConversationRevealChannel>;
  readonly log: ReturnType<typeof vi.fn>;
  /** Register a document for a pair. */
  readonly listen: (
    target: { readonly agentId: string; readonly conversationId: string },
    post?: (message: ConversationRevealMessage) => void,
  ) => ReturnType<ReturnType<typeof createConversationRevealChannel>["connect"]>;
  readonly posts: ConversationRevealMessage[];
  /** Move the generation the channel fences pointers with. */
  setGeneration(value: number): void;
}

/**
 * Build one channel over a mutable generation.
 *
 * @param generation the generation the channel starts under
 * @returns the channel and its recordings
 */
function harness(generation = 4): Harness {
  const posts: ConversationRevealMessage[] = [];
  const log = vi.fn();
  let current = generation;

  const channel = createConversationRevealChannel({ generation: () => current, log });

  return {
    channel,
    log,
    posts,
    setGeneration(value: number): void {
      current = value;
    },
    listen(target, post) {
      return channel.connect(
        target,
        post ??
          ((message) => {
            posts.push(message);
          }),
      );
    },
  };
}

describe("the pointer's lifetime", () => {
  it("waits for a document that is not listening, then lands once", () => {
    const test = harness();
    const document = test.listen(TARGET);

    test.channel.hold(pointer());

    // Nothing posted yet: the document was created but its script has not run.
    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(1);

    expect(document.receive(conversationRevealReadyMessage())).toBe(true);

    expect(test.posts).toEqual([
      {
        kind: "conversation.reveal.message",
        requestId: "reveal-1",
        agentId: TARGET.agentId,
        conversationId: TARGET.conversationId,
        messageId: "message-1",
      },
    ]);
    expect(test.channel.pendingCount()).toBe(0);

    // A ready statement after delivery replays nothing: the reader has already been
    // moved, and a reload must not move them again.
    document.receive(conversationRevealReadyMessage());

    expect(test.posts).toHaveLength(1);
  });

  it("delivers at once to a document that already announced itself", () => {
    const test = harness();
    const document = test.listen(TARGET);

    document.receive(conversationRevealReadyMessage());
    test.channel.hold(pointer());

    expect(test.posts).toHaveLength(1);
    expect(test.channel.pendingCount()).toBe(0);
  });

  it("replaces a waiting pointer for the same pair with the newer one", () => {
    const test = harness();
    const document = test.listen(TARGET);

    test.channel.hold(pointer({ messageId: "message-old" }));
    test.channel.hold(pointer({ messageId: "message-new" }));

    document.receive(conversationRevealReadyMessage());

    expect(test.posts).toHaveLength(1);
    expect(test.posts[0]?.messageId).toBe("message-new");
  });
});

describe("a pointer that outlived its engine state", () => {
  it("drops a pointer held under a generation that already moved", () => {
    const test = harness();
    const document = test.listen(TARGET);

    test.setGeneration(9);
    test.channel.hold(pointer({ generation: 4 }));

    document.receive(conversationRevealReadyMessage());

    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(0);
    expect(test.log).toHaveBeenCalledWith("CONVERSATION_REVEAL_STALE", {
      conversationId: TARGET.conversationId,
    });
  });

  it("drops a waiting pointer when the generation moves before the document is ready", () => {
    const test = harness();
    const document = test.listen(TARGET);

    test.channel.hold(pointer());
    test.setGeneration(9);

    document.receive(conversationRevealReadyMessage());

    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(0);
    expect(test.log).toHaveBeenCalledWith("CONVERSATION_REVEAL_STALE", {
      conversationId: TARGET.conversationId,
    });
  });
});

describe("which document hears a pointer", () => {
  it("never hands a pointer to another pair's document", () => {
    const test = harness();
    const otherDocument = test.listen(OTHER);

    otherDocument.receive(conversationRevealReadyMessage());
    test.channel.hold(pointer());

    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(1);

    const document = test.listen(TARGET);

    document.receive(conversationRevealReadyMessage());

    expect(test.posts).toHaveLength(1);
    expect(test.posts[0]?.conversationId).toBe(TARGET.conversationId);
  });

  it("ignores messages from any other family", () => {
    const test = harness();
    const document = test.listen(TARGET);

    expect(document.receive({ kind: "search.page.open" })).toBe(false);
    expect(document.receive("conversation.reveal.ready")).toBe(false);
  });

  it("stops delivering to a disposed document", () => {
    const test = harness();
    const document = test.listen(TARGET);

    document.dispose();
    test.channel.hold(pointer());

    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(1);
  });
});

describe("the channel's own lifetime", () => {
  it("drops what it was holding when the window goes away", () => {
    const test = harness();

    test.listen(TARGET);
    test.channel.hold(pointer());
    test.channel.dispose();

    expect(test.channel.pendingCount()).toBe(0);

    test.channel.hold(pointer());

    expect(test.posts).toEqual([]);
    expect(test.channel.pendingCount()).toBe(0);
  });
});
