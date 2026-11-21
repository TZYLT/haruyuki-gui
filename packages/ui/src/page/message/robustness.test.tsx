// @vitest-environment jsdom
/**
 * Thin blocks.
 *
 * The parser is allowed to hand a renderer an object with its nullable fields
 * absent. That is not a hypothetical shape to defend against with types alone:
 * history pages and streamed updates are assembled from more than one source,
 * and a missing `title` or `detail` must cost a line of detail, not the page.
 * Each case below omits every field the renderer does not need, including the
 * identity fields it does not read.
 */

import type { Block } from "@haruyuki/protocol";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { MessageBlock } from "./dispatcher.js";

/** One block per kind, carrying only the fields that kind cannot do without. */
const THIN_BLOCKS: readonly Block[] = [
  { type: "text" },
  { type: "code", text: "const value = 1;" },
  { type: "image", source: { kind: "url", url: "https://example.test/a.png" } },
  { type: "tool_call", argumentsText: '{"path":"src/a.ts"}' },
  { type: "reasoning", text: "Still thinking about it." },
  { type: "notice", text: "Context compacted" },
  { type: "error", message: "Engine refused the request" },
  { type: "unknown", raw: { shape: "cube" } },
] as unknown as readonly Block[];

describe("message blocks with missing optional fields", () => {
  it("renders every kind without throwing", () => {
    for (const block of THIN_BLOCKS) {
      const { container, unmount } = render(<MessageBlock block={block} />);
      const wrapper = container.querySelector("[data-block-type]");

      expect(wrapper?.getAttribute("data-block-type")).toBe(block.type);
      expect(container.querySelector('[data-testid^="message-block-"]')).not.toBeNull();

      unmount();
    }
  });
});
