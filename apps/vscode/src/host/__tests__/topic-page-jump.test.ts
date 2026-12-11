/**
 * The topic page's jump, as the extension host runs it.
 *
 * The cases pin the ladder the feature rests on: the user's anchor is tried
 * first, the engine's boundary is the fallback when the conversation no longer
 * holds the anchor, and a conversation that holds neither is reported with a
 * reason instead of opened. The boundary ids in the fixtures look unlike anchors
 * and unlike each other on purpose: a host that derived a cut from a page index
 * would pass no case here.
 */

import { describe, expect, it, vi } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";

import type { ConversationRevealPointer } from "../conversation-reveal.js";
import type { SearchHitOpenPorts, SearchHitPage } from "../search-hit-open.js";
import {
  createTopicPageJump,
  readTopicPageJumpFrame,
  runTopicJump,
  topicJumpCandidatesOf,
  type TopicPageJumpFrame,
} from "../topic-page-jump.js";

/** The panel's confirmed pair. */
const BINDING = { agentId: "agent-a", conversationId: "conversation-1" };

/** One jump the document asks for: the anchor is the message a person marked. */
const FRAME: TopicPageJumpFrame = {
  kind: "topic.page.jump",
  requestId: "topic-jump-1",
  conversationId: "conversation-1",
  anchorMessageId: "message-anchor",
  boundaryMessageId: "engine-cut-7",
};

/** One text block, with the fields the content model declares. */
function textBlock(messageId: string): TextBlock {
  return {
    id: `${messageId}:text`,
    messageId,
    runId: null,
    role: "user",
    type: "text",
    text: `body of ${messageId}`,
    flavor: "markdown",
    status: "complete",
  };
}

/** One message page, oldest first, with the paging facts a case cares about. */
function pageOf(
  messageIds: readonly string[],
  options: {
    readonly hasMore?: boolean;
    readonly cursor?: string | null;
    readonly error?: string;
  } = {},
): SearchHitPage {
  return {
    blocks: messageIds.map(textBlock) as readonly Block[],
    hasMore: options.hasMore ?? false,
    cursor: options.cursor ?? null,
    error: options.error ?? null,
  };
}

/** What one case varies about the window's ports. */
interface PortsOverrides {
  /** The page the reader answers for a given `before` cursor; the key `null` is the first. */
  readonly pages?: ReadonlyMap<string | null, SearchHitPage>;
  /** Move the generation after the first read, to simulate a late answer. */
  readonly generationAfterRead?: number;
}

/** One harness: the ports and the recordings a case asserts through. */
interface Harness {
  readonly ports: Omit<SearchHitOpenPorts, "binding">;
  readonly opened: { readonly agentId: string; readonly conversationId: string }[];
  readonly pointers: ConversationRevealPointer[];
  readonly reads: (string | null)[];
}

/**
 * Build the jump's ports over scripted pages.
 *
 * @param overrides the facts one case varies
 * @returns the ports and their recordings
 */
function harness(overrides: PortsOverrides = {}): Harness {
  const opened: { readonly agentId: string; readonly conversationId: string }[] = [];
  const pointers: ConversationRevealPointer[] = [];
  const reads: (string | null)[] = [];
  let generation = 5;

  const pages = overrides.pages ?? new Map([[null, pageOf(["message-anchor"])]]);

  const ports: Omit<SearchHitOpenPorts, "binding"> = {
    generation: () => generation,
    verify: async () => ({ ok: true }),
    confirm: async () => true,
    readPage: async (_target, before) => {
      reads.push(before);

      return pages.get(before) ?? pageOf([]);
    },
    openConversation: (target) => {
      opened.push(target);
    },
    holdPointer: (pointer) => {
      pointers.push(pointer);
    },
  };

  if (overrides.generationAfterRead !== undefined) {
    const readPage = ports.readPage;

    return {
      ports: {
        ...ports,
        readPage: async (target, before) => {
          const page = await readPage(target, before);

          generation = overrides.generationAfterRead ?? generation;

          return page;
        },
      },
      opened,
      pointers,
      reads,
    };
  }

  return { ports, opened, pointers, reads };
}

describe("reading one jump frame", () => {
  it("accepts a frame with an id and at least one candidate", () => {
    expect(readTopicPageJumpFrame(FRAME)).toEqual(FRAME);
  });

  it("refuses a frame of another family", () => {
    expect(readTopicPageJumpFrame({ kind: "topic.page.list", requestId: "r1" })).toBeNull();
  });

  it("refuses a frame with no request id or with no candidate at all", () => {
    expect(readTopicPageJumpFrame({ ...FRAME, requestId: "" })).toBeNull();
    expect(
      readTopicPageJumpFrame({ ...FRAME, anchorMessageId: null, boundaryMessageId: null }),
    ).toBeNull();
  });
});

describe("the jump ladder", () => {
  it("tries the anchor first and the engine's boundary second", () => {
    expect(topicJumpCandidatesOf(FRAME)).toEqual([
      { messageId: "message-anchor", landing: "anchor" },
      { messageId: "engine-cut-7", landing: "boundary" },
    ]);
  });

  it("deduplicates a boundary the reading already gave as the anchor", () => {
    expect(topicJumpCandidatesOf({ ...FRAME, boundaryMessageId: FRAME.anchorMessageId })).toEqual([
      { messageId: "message-anchor", landing: "anchor" },
    ]);
  });

  it("offers the boundary alone when the reading no longer held the anchor", () => {
    expect(topicJumpCandidatesOf({ ...FRAME, anchorMessageId: null })).toEqual([
      { messageId: "engine-cut-7", landing: "boundary" },
    ]);
  });
});

describe("running one jump", () => {
  it("opens the conversation at the anchor and points at the same message", async () => {
    const rig = harness();

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    expect(outcome).toEqual({ kind: "landed", messageId: "message-anchor", landing: "anchor" });
    expect(rig.opened).toEqual([BINDING]);
    expect(rig.pointers).toEqual([
      {
        agentId: BINDING.agentId,
        conversationId: BINDING.conversationId,
        messageId: "message-anchor",
        generation: 5,
      },
    ]);
  });

  it("pages backwards to reach an anchor that is not on the newest page", async () => {
    const rig = harness({
      pages: new Map<string | null, SearchHitPage>([
        [null, pageOf(["message-newest"], { hasMore: true, cursor: "cursor-1" })],
        ["cursor-1", pageOf(["message-anchor"])],
      ]),
    });

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    expect(outcome).toEqual({ kind: "landed", messageId: "message-anchor", landing: "anchor" });
    expect(rig.pointers[0]?.messageId).toBe("message-anchor");
  });

  it("falls back to the engine's boundary when the conversation no longer holds the anchor", async () => {
    const rig = harness({
      pages: new Map<string | null, SearchHitPage>([
        [null, pageOf(["message-other"], { hasMore: true, cursor: "cursor-1" })],
        ["cursor-1", pageOf(["engine-cut-7"])],
      ]),
    });

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    // The anchor's walk reads both pages and finds nothing; the boundary's walk
    // asks again from the newest page, because each candidate is its own proof.
    expect(rig.reads).toEqual([null, "cursor-1", null, "cursor-1"]);
    expect(outcome).toEqual({ kind: "landed", messageId: "engine-cut-7", landing: "boundary" });
    expect(rig.pointers[0]).toMatchObject({ messageId: "engine-cut-7", generation: 5 });
  });

  it("opens nothing and names the reason when the conversation holds neither id", async () => {
    const rig = harness({ pages: new Map([[null, pageOf([])]]) });

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    expect(outcome).toEqual({
      kind: "unavailable",
      reason: "The message this topic points at is no longer in the conversation.",
    });
    expect(rig.opened).toEqual([]);
    expect(rig.pointers).toEqual([]);
  });

  it("fails with the read's own sentence rather than claiming the target is gone", async () => {
    const rig = harness({
      pages: new Map([[null, pageOf([], { error: "the transcript could not be read" })]]),
    });

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    expect(outcome).toEqual({ kind: "failed", reason: "the transcript could not be read" });
    expect(rig.opened).toEqual([]);
  });

  it("opens nothing when the binding is unconfirmed", async () => {
    const rig = harness();

    const outcome = await runTopicJump(FRAME, { binding: () => null, ports: rig.ports });

    expect(outcome.kind).toBe("failed");
    expect(rig.reads).toEqual([]);
    expect(rig.opened).toEqual([]);
  });

  it("opens nothing when the generation moved while the pages were read", async () => {
    const rig = harness({ generationAfterRead: 9 });

    const outcome = await runTopicJump(FRAME, { binding: () => BINDING, ports: rig.ports });

    expect(outcome).toEqual({
      kind: "failed",
      reason: "The conversation changed while its topic was being located.",
    });
    expect(rig.opened).toEqual([]);
    expect(rig.pointers).toEqual([]);
  });
});

describe("the host half the link drives", () => {
  it("answers a jump frame with what it came to, and ignores other families", async () => {
    const posted: unknown[] = [];
    const rig = harness();
    const jump = createTopicPageJump({
      post: (message) => {
        posted.push(message);
      },
      binding: () => BINDING,
      ports: rig.ports,
      log: vi.fn(),
    });

    expect(jump.receive({ kind: "topic.page.list", requestId: "r1" })).toBe(false);
    expect(jump.receive(FRAME)).toBe(true);

    await vi.waitFor(() => {
      expect(posted).toEqual([
        {
          kind: "topic.page.jumped",
          requestId: FRAME.requestId,
          outcome: { kind: "landed", messageId: "message-anchor", landing: "anchor" },
        },
      ]);
    });
  });
});
