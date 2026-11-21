// @vitest-environment jsdom
/**
 * The dispatcher.
 *
 * Three contracts live here: the wrapper records the block type the block
 * arrived with, every renderer is reachable by a test id derived from that kind,
 * and a block this version cannot draw still appears. The last one is the reason
 * the family exists -- an unrecognised type must not make the page look complete
 * while hiding content.
 */

import type { Block } from "@haruyuki/protocol";
import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MessageBlock, MessageBlockList } from "./dispatcher.js";
import { imageBlock, mixedBlocks } from "./test-fixtures.js";

describe("MessageBlock dispatcher", () => {
  it("records the raw block type on the wrapper and renders the matching kind", () => {
    for (const block of mixedBlocks()) {
      const { container, unmount } = render(<MessageBlock block={block} />);
      const wrapper = container.querySelector("[data-block-type]");

      expect(wrapper?.getAttribute("data-block-type")).toBe(block.type);
      expect(within(container).getByTestId(`message-block-${block.type}`)).toBeDefined();

      unmount();
    }
  });

  it("falls back to the unknown placeholder for a type this version does not know", () => {
    // A runtime object from a newer engine: the discriminator is not in the
    // compile-time union, which is exactly the case an exhaustive switch cannot
    // express.
    const future = {
      id: "block-future",
      messageId: "message-1",
      runId: null,
      role: "system",
      type: "hologram",
      payload: { shape: "cube" },
    } as unknown as Block;

    const { container } = render(<MessageBlock block={future} />);

    expect(container.querySelector("[data-block-type]")?.getAttribute("data-block-type")).toBe(
      "hologram",
    );
    expect(screen.getByTestId("message-block-unknown")).toBeDefined();
    expect(container.querySelector(".hz-message-unknown__payload")?.textContent).toContain(
      '"type": "hologram"',
    );
  });

  it("shows an image block through the placeholder instead of dropping it", () => {
    // Images have no renderer in this increment. Routing them to the placeholder
    // is the dispatcher's decision; a real image card belongs to the increment
    // that owns image decoding.
    const { container } = render(<MessageBlock block={imageBlock()} />);

    expect(container.querySelector("[data-block-type]")?.getAttribute("data-block-type")).toBe(
      "image",
    );
    expect(screen.getByTestId("message-block-unknown")).toBeDefined();
    expect(container.querySelector(".hz-message-unknown__payload")?.textContent).toContain(
      '"kind": "url"',
    );
  });
});

describe("MessageBlockList", () => {
  it("keeps a mixed page in document order", () => {
    const blocks = mixedBlocks();
    const { container } = render(<MessageBlockList blocks={blocks} />);
    const wrappers = Array.from(container.querySelectorAll<HTMLElement>("[data-block-type]"));

    expect(wrappers.map((wrapper) => wrapper.getAttribute("data-block-type"))).toEqual(
      blocks.map((block) => block.type),
    );
    expect(screen.getByTestId("message-block-list")).toBeDefined();
  });
});
