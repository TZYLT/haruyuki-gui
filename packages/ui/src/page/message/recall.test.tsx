// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import type { RecallBlock } from "@haruyuki/protocol";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import { MessageBlock } from "./dispatcher.js";
import { RecallBlockView } from "./recall.js";

function recallBlock(overrides: Partial<RecallBlock> = {}): RecallBlock {
  return {
    id: "m1:recall:0" as RecallBlock["id"],
    messageId: "m1",
    runId: "r1",
    role: "user",
    type: "recall",
    items: 3,
    transcript: 2,
    memory: 1,
    text: "Automatic recall body\nLine 2",
    ...overrides,
  };
}

describe("RecallBlockView", () => {
  it("renders collapsed by default and toggles body on click", () => {
    render(
      <LocaleProvider locale="en">
        <RecallBlockView block={recallBlock()} />
      </LocaleProvider>,
    );

    const card = screen.getByTestId("message-block-recall");
    const toggle = screen.getByRole("button");

    expect(card.getAttribute("data-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.textContent).toContain("Recalled 3 passages");
    expect(toggle.textContent).toContain("2 earlier conversations");
    expect(toggle.textContent).toContain("1 memory passage");
    expect(screen.queryByText(/Automatic recall body/)).toBeNull();

    fireEvent.click(toggle);

    expect(card.getAttribute("data-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/Automatic recall body/)).toBeTruthy();
  });

  it("omits zero-count segments from the summary and dispatches through MessageBlock", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <MessageBlock block={recallBlock({ items: 2, transcript: 0, memory: 2 })} />
      </LocaleProvider>,
    );

    const toggle = screen.getByRole("button");
    expect(toggle.textContent).toContain("已召回 2 条记忆片段");
    expect(toggle.textContent).toContain("2 条记忆文件");
    expect(toggle.textContent).not.toContain("历史对话");
  });
});
