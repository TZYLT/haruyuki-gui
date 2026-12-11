// @vitest-environment jsdom
/**
 * The topic page's two halves joined over one channel.
 *
 * The host suite and the document suite each pin their own side against a
 * recorder. This case drives the real pair: the document posts through the real
 * container, the real page link reads the answer through the shared data plane,
 * and the document draws what the link posted. It is the only place that proves
 * the two message vocabularies agree, so a renamed kind or a view field that one
 * side stopped sending fails here rather than in a window nobody launched.
 *
 * The extension host's page registration and the panel's real webview bridge are
 * not exercised: this case joins the two modules, not the editor around them.
 */

import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Block, TextBlock } from "@haruyuki/protocol";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import { TopicPageContainer, type TopicPagePort } from "../../webview/topic-page-container.js";
import { createTopicPageLink } from "../topic-page-link.js";
import type { TopicPageSaveFile } from "../topic-page-export.js";
import type { ConversationRevealPointer } from "../conversation-reveal.js";
import type { SearchHitWiring } from "../search-hit-wiring.js";
import { readTopicPageJumpFrame } from "../topic-page-jump.js";

/** The pair every case runs as, when the host has confirmed one. */
const PAIR = { agentId: "agent-a", conversationId: "conv-1" };

/** One successful command reply. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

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

/**
 * The window's open ports, over a conversation that holds one message.
 *
 * The jump action calls these exactly once when it lands: the panel is shown
 * through the shell's open verb, and the message travels over the reveal channel
 * the search page already uses.
 *
 * @returns the wiring and the recordings a case asserts through
 */
function openRig(): {
  readonly wiring: SearchHitWiring;
  readonly opened: { readonly agentId: string; readonly conversationId: string }[];
  readonly pointers: ConversationRevealPointer[];
} {
  const opened: { readonly agentId: string; readonly conversationId: string }[] = [];
  const pointers: ConversationRevealPointer[] = [];
  const wiring = {
    ports: {
      generation: () => 3,
      verify: async () => ({ ok: true }),
      confirm: async () => true,
      readPage: async (target: { readonly messageId: string }) => ({
        blocks: [textBlock(target.messageId)] as readonly Block[],
        hasMore: false,
        cursor: null,
        error: null,
      }),
      openConversation: (target: { readonly agentId: string; readonly conversationId: string }) => {
        opened.push(target);
      },
      holdPointer: (pointer: ConversationRevealPointer) => {
        pointers.push(pointer);
      },
    },
    reveal: {
      hold: vi.fn(),
      connect: () => ({ receive: () => false, dispose: vi.fn() }),
      pendingCount: () => 0,
      dispose: vi.fn(),
    },
    dispose: vi.fn(),
  } as unknown as SearchHitWiring;

  return { wiring, opened, pointers };
}

/** One readable topic list answer for the panel's conversation. */
function listAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    context_message_count: 10,
    markers: [
      {
        id: "marker-1",
        title: "Intro",
        created_by: "user",
        created_at: "2026-01-01T00:00:00.000Z",
        anchor_message_id: "message-1",
        anchor_index: 1,
      },
    ],
    blocks: [
      {
        index: 1,
        title: "Intro",
        marker_id: "marker-1",
        created_by: "user",
        anchor_message_id: null,
        tagged_at: null,
        absorbed_titles: [],
        boundary_message_id: "boundary-1",
        start_index: 1,
        end_index: 2,
        rewind_turns: 0,
        start_marker_anchor_message_id: null,
        message_count: 2,
        tokens: 9,
        starts_at: "2026-01-01T00:00:00.000Z",
        sparse: false,
        compaction: false,
        summary: null,
      },
    ],
  };
}

/** One readable marker write receipt. */
function markAnswer(): unknown {
  return {
    success: true,
    conversation_id: PAIR.conversationId,
    marker_id: "marker-9",
    anchor_message_id: "message-9",
    context_message_count: 12,
    turns_since_previous: null,
  };
}

/** One transcript answer: four messages, newest first. */
function transcriptAnswer(): unknown {
  return {
    messages: [
      {
        id: "message-4",
        message_type: "assistant_message",
        content: [{ type: "text", text: "four" }],
      },
      { id: "message-3", message_type: "user_message", content: [{ type: "text", text: "three" }] },
      {
        id: "message-2",
        message_type: "assistant_message",
        content: [{ type: "text", text: "two" }],
      },
      { id: "message-1", message_type: "user_message", content: [{ type: "text", text: "one" }] },
    ],
    has_more: false,
    next_before: null,
  };
}

/** The joined harness: one document, one link and the recording command route. */
interface Joint {
  /** Every frame the document posted into the link, in order. */
  readonly inbound: Array<Record<string, unknown>>;
  readonly invoke: ReturnType<typeof vi.fn>;
  readonly calls: CommandCall[];
  /** Every frame the link posted, in order, so an answer can be read back. */
  readonly posted: Array<Record<string, unknown>>;
  readonly bind: (pair: typeof PAIR | null) => void;
  /** Fire the conversation feed's settlement, as the host would. */
  readonly settle: () => void;
}

/**
 * Build one document over one real link.
 *
 * @param reply the command answer the fake child gives
 * @returns the harness and the rendered marker
 */
function join(
  reply: (call: CommandCall) => CommandReply,
  saveFile?: TopicPageSaveFile,
  searchHits?: SearchHitWiring,
): Joint & { readonly element: ReactElement } {
  // One document can subscribe more than once -- the container's own reader and
  // the jump half each install a listener -- so the harness fans out like the
  // real channel instead of remembering only the newest subscriber.
  const listeners = new Set<(message: unknown) => void>();
  let bindingListener: (() => void) | null = null;
  const calls: CommandCall[] = [];
  const posted: Array<Record<string, unknown>> = [];
  let pair: typeof PAIR | null = PAIR;

  const invoke = vi.fn(async (call: CommandCall): Promise<CommandReply> => {
    calls.push(call);

    return reply(call);
  });

  const link = createTopicPageLink({
    post: (message) => {
      posted.push(message as Record<string, unknown>);

      for (const listener of listeners) listener(message);
    },
    invoke,
    binding: () => pair,
    onBindingChange: (next) => {
      bindingListener = next;

      return () => {
        bindingListener = null;
      };
    },
    ...(saveFile === undefined ? {} : { saveFile }),
    ...(searchHits === undefined ? {} : { searchHits }),
    log: vi.fn(),
  });

  const inbound: Array<Record<string, unknown>> = [];

  const port: TopicPagePort = {
    post: (message) => {
      inbound.push(message as unknown as Record<string, unknown>);
      link.receive(message);
    },
    subscribe: (next) => {
      listeners.add(next);

      return () => {
        listeners.delete(next);
      };
    },
  };

  return {
    inbound,
    invoke,
    calls,
    posted,
    bind(next): void {
      pair = next;
    },
    settle(): void {
      bindingListener?.();
    },
    element: <TopicPageContainer port={port} />,
  };
}

describe("the topic page joined end to end", () => {
  it("draws the engine's reading that the real link answered with", async () => {
    const joint = join(() => answered(listAnswer()));

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    expect(joint.calls[0]).toEqual({
      capability: "topic.list",
      body: { conversation_id: PAIR.conversationId, agent_id: PAIR.agentId },
    });
    expect(screen.getByText("Intro")).toBeDefined();
  });

  it("draws the link's missing-binding sentence without asking the child", async () => {
    const joint = join(() => answered(listAnswer()));

    joint.bind(null);
    render(joint.element);

    await vi.waitFor(() => {
      expect(
        screen.getByText("The topic list has no confirmed conversation to read."),
      ).toBeDefined();
    });

    expect(joint.invoke).not.toHaveBeenCalled();
  });

  it("reads again when the host announces the conversation it confirmed", async () => {
    const joint = join(() => answered(listAnswer()));

    joint.bind(null);
    render(joint.element);

    await vi.waitFor(() => {
      expect(
        screen.getByText("The topic list has no confirmed conversation to read."),
      ).toBeDefined();
    });

    joint.bind(PAIR);

    act(() => {
      joint.settle();
    });

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    expect(screen.queryByText("The topic list has no confirmed conversation to read.")).toBeNull();
  });

  it("offers the export control when the link was handed a write, and writes through it", async () => {
    const user = userEvent.setup();
    const written: Array<{ path: string; text: string }> = [];
    const confirmed: Array<{ path: string; bytes: number; overwritten: boolean }> = [];
    const saveFile: TopicPageSaveFile = {
      choose: async () => "C:\\tmp\\topic-1-intro.md",
      exists: async () => false,
      confirm: async (request) => {
        confirmed.push(request);

        return true;
      },
      write: async (path, text) => {
        written.push({ path, text });

        return Buffer.byteLength(text, "utf8");
      },
    };
    // The list answer carries both arrays the decoder requires: `decodeTopicList`
    // refuses a payload without `markers` and `blocks`, whichever mode asked for
    // it. The mode is chosen from the decoded list, so the engine request carries
    // no mode of its own.
    const joint = join(
      (call) => answered(call.capability === "message.list" ? transcriptAnswer() : listAnswer()),
      saveFile,
    );

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    // The preview action lives on marker rows, so the pane is moved to that shape
    // first; the host answers the new read with the same marker as a row.
    await user.click(screen.getByTestId("topic-mode-context"));

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-marker-row")).toBeDefined();
    });

    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", { name: "Preview #1" }),
    );

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-show-preview")).toBeDefined();
    });

    // The host's answer carried `canExport: true`, so the panel offers the exit
    // and the press reaches the write the link was handed.
    expect(screen.getByTestId("topic-show-export")).toBeDefined();

    await user.click(screen.getByTestId("topic-show-export"));

    await vi.waitFor(() => {
      expect(written).toHaveLength(1);
    });

    const shown = joint.posted.find((frame) => frame["kind"] === "topic.page.show.result");
    const reading = shown?.["reading"] as Record<string, unknown> | undefined;
    const completeText = reading?.["completeText"] as string;
    const bytes = Buffer.byteLength(completeText, "utf8");

    // The bytes written are the returned reading's own, and the confirmation named
    // the same absolute target and count the receipt reports.
    expect(confirmed).toEqual([{ path: "C:\\tmp\\topic-1-intro.md", bytes, overwritten: false }]);
    expect(written).toEqual([{ path: "C:\\tmp\\topic-1-intro.md", text: completeText }]);
    expect(screen.getByTestId("topic-show-preview")).toBeDefined();
  });

  it("writes a marker through both halves and draws the receipt", async () => {
    const user = userEvent.setup();
    const joint = join((call) =>
      answered(call.capability === "topic.mark" ? markAnswer() : listAnswer()),
    );

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    await user.type(screen.getByRole("textbox", { name: "Topic title" }), "Intro");
    await user.click(screen.getByTestId("topic-mark-submit"));

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-mark-written")).toBeDefined();
    });

    expect(joint.calls.some((call) => call.capability === "topic.mark")).toBe(true);
    expect(
      screen.getByText("Marker marker-9; this is the first marker of the conversation."),
    ).toBeDefined();
  });

  it("jumps to the conversation at the marker's anchor and points the panel at it", async () => {
    const user = userEvent.setup();
    const rig = openRig();
    const joint = join(() => answered(listAnswer()), undefined, rig.wiring);

    render(joint.element);

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-block-row")).toBeDefined();
    });

    await user.click(screen.getByTestId("topic-mode-context"));

    await vi.waitFor(() => {
      expect(screen.getByTestId("topic-marker-row")).toBeDefined();
    });

    await user.click(
      within(screen.getByTestId("topic-marker-row")).getByRole("button", {
        name: "Open #1 in the conversation",
      }),
    );

    const sent = joint.inbound.find((frame) => frame["kind"] === "topic.page.jump");

    expect(sent).toEqual({
      kind: "topic.page.jump",
      requestId: "topic-jump-1",
      conversationId: PAIR.conversationId,
      anchorMessageId: "message-1",
      boundaryMessageId: "boundary-1",
    });
    expect(readTopicPageJumpFrame(sent)).not.toBeNull();

    // The host answered the frame it was sent; the answer is what the page draws.
    await vi.waitFor(() => {
      expect(joint.posted.some((frame) => frame["kind"] === "topic.page.jumped")).toBe(true);
    });

    const answer = joint.posted.find((frame) => frame["kind"] === "topic.page.jumped");
    expect(answer?.["outcome"]).toEqual({
      kind: "landed",
      messageId: "message-1",
      landing: "anchor",
    });

    expect(rig.pointers).toHaveLength(1);
    expect(rig.opened).toEqual([{ agentId: PAIR.agentId, conversationId: PAIR.conversationId }]);
    expect(rig.pointers[0]).toEqual({
      agentId: PAIR.agentId,
      conversationId: PAIR.conversationId,
      messageId: "message-1",
      generation: 3,
    });

    await vi.waitFor(() => {
      expect(screen.getByText("The conversation is open at this topic.")).toBeDefined();
    });

    expect(screen.getByTestId("topic-marker-row").getAttribute("data-topic-jump-landed")).toBe(
      "true",
    );
  });
});
