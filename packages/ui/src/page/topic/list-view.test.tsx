// @vitest-environment jsdom
/**
 * The three list shapes, as the reader meets them.
 *
 * Two properties carry most of the weight here. First, the two numbering series
 * stay distinguishable: a block is labelled `Block n` and a marker carries a `#n`
 * chip, and a test that only looked for "a number" would accept either where the
 * other belongs. Second, an agent-wide reading cannot be drawn as if it were one
 * engine answer: the notice is present even when the host's reason list is empty,
 * and a conversation the reading could not open is named with the sentence the
 * read produced rather than dropped.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { TopicTranslator } from "./copy.js";
import { TopicListView } from "./list-view.js";
import {
  allMarker,
  allReading,
  block,
  blocksReading,
  contextReading,
  marker,
  translator,
} from "./test-fixtures.js";

describe("the blocks shape", () => {
  it("labels a block by its compaction index and its marker by write order", () => {
    render(
      <TopicListView
        reading={blocksReading({
          blocks: [block({ index: 4, title: "Planning", markerNumber: 2 })],
        })}
        t={translator}
      />,
    );

    expect(screen.getByText("Block 4")).toBeTruthy();
    expect(screen.getByText("#2")).toBeTruthy();
    expect(screen.queryByText("Block 2")).toBeNull();
  });

  it("draws the title, counts, anchor, absorbed titles and sparse mark", () => {
    render(
      <TopicListView
        reading={blocksReading({
          blocks: [
            block({
              title: "Planning",
              messageCount: 4,
              tokens: 120,
              anchorMessageId: "msg-1",
              absorbedTitles: ["Old", "Older"],
              sparse: true,
            }),
          ],
        })}
        t={translator}
      />,
    );

    expect(screen.getByText("Planning")).toBeTruthy();
    expect(screen.getByText("4 messages")).toBeTruthy();
    expect(screen.getByText("120 tokens")).toBeTruthy();
    expect(screen.getByText("Anchor msg-1")).toBeTruthy();
    expect(screen.getByText("Absorbed: Old, Older")).toBeTruthy();
    expect(screen.getByText("Sparse")).toBeTruthy();
  });

  it("calls a block with no title what it is rather than leaving a gap", () => {
    render(
      <TopicListView
        reading={blocksReading({ blocks: [block({ title: null, markerNumber: null })] })}
        t={translator}
      />,
    );

    expect(screen.getByText("Untitled block")).toBeTruthy();
  });

  it("offers no preview for a block whose marker number the host did not resolve", () => {
    render(
      <TopicListView
        reading={blocksReading({ blocks: [block({ markerNumber: null })] })}
        t={translator}
        onPreview={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /Preview/ })).toBeNull();
  });

  it("asks for the marker's #n, not the block index, when a preview is opened", async () => {
    const user = userEvent.setup();
    const open = vi.fn();

    render(
      <TopicListView
        reading={blocksReading({ blocks: [block({ index: 4, markerNumber: 2 })] })}
        t={translator}
        onPreview={open}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Preview #2" }));

    expect(open).toHaveBeenCalledWith({ conversationId: "conv-1", selector: "#2" });
  });

  it("says the context is empty in the blocks shape's own words", () => {
    render(<TopicListView reading={blocksReading({ blocks: [] })} t={translator} />);

    expect(screen.getByTestId("topic-empty")).toBeTruthy();
    expect(screen.getByText("No topic blocks yet")).toBeTruthy();
  });
});

describe("the context shape", () => {
  it("keeps context order while drawing each marker's write-order number", () => {
    render(
      <TopicListView
        reading={contextReading({
          markers: [marker({ number: 2, title: "Second" }), marker({ number: 1, title: "First" })],
        })}
        t={translator}
      />,
    );

    const rows = screen.getAllByTestId("topic-marker-row");

    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("#2"),
      expect.stringContaining("#1"),
    ]);
    expect(screen.queryByText(/^Block /)).toBeNull();
  });

  it("draws the author sentence and the creation time", () => {
    render(
      <TopicListView
        reading={contextReading({
          markers: [marker({ number: 3, author: "user", createdAt: "2026-02-03T00:00:00.000Z" })],
        })}
        t={translator}
      />,
    );

    expect(screen.getByText("Written by the user")).toBeTruthy();
    expect(screen.getByText("2026-02-03T00:00:00.000Z")).toBeTruthy();
  });

  it("offers a preview named after the marker it belongs to", async () => {
    const user = userEvent.setup();
    const open = vi.fn();

    render(<TopicListView reading={contextReading()} t={translator} onPreview={open} />);

    await user.click(screen.getByRole("button", { name: "Preview #1" }));

    expect(open).toHaveBeenCalledWith({ conversationId: "conv-1", selector: "#1" });
  });

  it("says the conversation has no markers in its own words", () => {
    render(<TopicListView reading={contextReading({ markers: [] })} t={translator} />);

    expect(screen.getByText("No topics recorded")).toBeTruthy();
  });
});

describe("the agent-wide shape", () => {
  it("names the conversation each #n belongs to", () => {
    render(
      <TopicListView
        reading={allReading({
          markers: [
            allMarker({ number: 3, conversationId: "conv-b", title: "Later" }),
            allMarker({ number: 1, conversationId: "conv-a", title: "Earlier" }),
          ],
        })}
        t={translator}
      />,
    );

    const rows = screen.getAllByTestId("topic-all-row");

    expect(rows[0]?.textContent).toContain("Conversation conv-b");
    expect(rows[0]?.textContent).toContain("#3");
    expect(rows[1]?.textContent).toContain("Conversation conv-a");
  });

  it("states that the reading is assembled rather than one engine snapshot", () => {
    render(<TopicListView reading={allReading()} t={translator} />);

    const notice = screen.getByTestId("topic-all-degradation");

    expect(within(notice).getByText(/not one engine snapshot/)).toBeTruthy();
    expect(within(notice).getByText(/no agent-wide list wire/)).toBeTruthy();
    expect(within(notice).getByText(/hidden conversations are not enumerated/)).toBeTruthy();
  });

  it("keeps the assembled-reading notice even when the host names no reason", () => {
    render(
      <TopicListView
        reading={allReading({
          degradation: { reasons: [], unreadableConversations: [], capped: false },
        })}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-all-degradation")).toBeTruthy();
    expect(screen.getByText(/not one engine snapshot/)).toBeTruthy();
  });

  it("names a conversation the reading could not open with the read's own sentence", () => {
    render(
      <TopicListView
        reading={allReading({
          degradation: {
            reasons: ["no-agent-wide-wire"],
            unreadableConversations: [
              { conversationId: "conv-9", message: "The engine timed out." },
            ],
            capped: false,
          },
        })}
        t={translator}
      />,
    );

    expect(screen.getByText("Conversations that could not be read (1)")).toBeTruthy();
    expect(screen.getByText("conv-9: The engine timed out.")).toBeTruthy();
  });

  it("says the fan-out was capped even when the host named no truncated reason", () => {
    render(
      <TopicListView
        reading={allReading({
          degradation: { reasons: [], unreadableConversations: [], capped: true },
        })}
        t={translator}
      />,
    );

    expect(screen.getByText(/The conversation list was truncated/)).toBeTruthy();
  });

  it("keeps two conversations' #1 distinct rows instead of renumbering them", () => {
    render(
      <TopicListView
        reading={allReading({
          markers: [
            allMarker({ number: 1, conversationId: "conv-b", title: "Beta" }),
            allMarker({ number: 1, conversationId: "conv-a", title: "Alpha" }),
          ],
        })}
        t={translator}
      />,
    );

    const rows = screen.getAllByTestId("topic-all-row");

    expect(rows[0]?.textContent).toContain("#1");
    expect(rows[0]?.textContent).toContain("Conversation conv-b");
    expect(rows[1]?.textContent).toContain("#1");
    expect(rows[1]?.textContent).toContain("Conversation conv-a");
  });

  it("keeps the limitations beside an empty marker list", () => {
    render(<TopicListView reading={allReading({ markers: [] })} t={translator} />);

    expect(screen.getByText("No topics for this agent")).toBeTruthy();
    expect(screen.getByTestId("topic-all-degradation")).toBeTruthy();
  });
});

describe("the preview action", () => {
  it("is absent when the host has no preview path", () => {
    render(<TopicListView reading={contextReading()} t={translator} />);

    expect(screen.queryByRole("button", { name: /Preview/ })).toBeNull();
  });
});

describe("copy injection", () => {
  it("draws every sentence through the supplied translator", () => {
    const fake: TopicTranslator = (key) => `K:${key}`;

    render(<TopicListView reading={blocksReading({ blocks: [] })} t={fake} />);

    expect(screen.getByText("K:page.topic.blocks.summary")).toBeTruthy();
    expect(screen.getByText("K:page.topic.blocks.emptyTitle")).toBeTruthy();
  });
});
