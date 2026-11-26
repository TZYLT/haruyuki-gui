// @vitest-environment jsdom
/**
 * The approval bars, in the place a reader can answer them.
 *
 * Every case here mounts the real conversation page and reads the real footer.
 * That is deliberate: the rule these bars exist to keep is about the page, not
 * about the bar component -- the bar was already correct, and the defect was that
 * nothing drew it. A test that mounted `ApprovalBar` directly would have passed
 * the whole time the page was showing "try again later" over a blocked turn.
 *
 * The three facts that cannot be faked by a plausible-looking page:
 *
 * - **one bar per request**, because two waiting requests are two questions and a
 *   strip that shows one of them leaves the other unanswerable;
 * - **the context sentence follows the feed**, driven by putting a real tool-call
 *   block in the history for the visible case and leaving it out for the missing
 *   one -- not by stubbing the predicate. If the page ever answered from anything
 *   other than the list it draws, one of these two cases would go red;
 * - **the old sentence is gone**, because "try again in a moment" invites a resend
 *   the engine is refusing on purpose.
 *
 * The copy is asserted only where the copy *is* the decision: the two context
 * sentences and the absence of the retry sentence. Everything else is asserted
 * structurally, by the bar's own test ids.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ApprovalEntity, Block, TextBlock, ToolCallBlock } from "@haruyuki/protocol";

import { LocaleProvider } from "../../i18n/index.js";
import { ConversationFeedProvider, type ConversationFeedValue } from "../conversation-feed.js";
import type { PageProps } from "../types.js";

import { conversationPage, type ConversationPageProps } from "./conversation.js";

/** The props every page needs; none of these cases drive a host verb. */
const PAGE_PROPS: PageProps = {
  instanceId: "instance-1",
  params: {},
  active: true,
  visible: true,
  setTitle: () => undefined,
  setBadge: () => undefined,
  openPage: () => "next",
  close: () => undefined,
};

/** The page as the host mounts it, with the approval pair this page now takes. */
const Page = conversationPage.component as unknown as (
  props: ConversationPageProps,
) => React.ReactElement;

/**
 * Build one approval request.
 *
 * Written out field by field for the reason the block fixtures are: a builder
 * that forwarded half of itself would make "what does this case's entity actually
 * contain" unanswerable at the call site.
 *
 * @param overrides fields to replace
 * @returns the entity
 */
function approval(overrides: Partial<ApprovalEntity> = {}): ApprovalEntity {
  const entity: ApprovalEntity = {
    requestId: "request-1",
    agentId: "agent-1",
    conversationId: "conversation-1",
    toolName: "Bash",
    input: { command: "rm -rf build" },
    toolCallId: "call-1",
    suggestions: [{ id: "allow-once", text: "Allow once" }],
    blockedPath: null,
    state: "pending",
    requestedAt: 1_700_000_000_000,
  };

  return Object.assign(entity, overrides);
}

/** One text block, so the page has a conversation to render. */
function textBlock(id: string, text: string): TextBlock {
  return {
    id,
    messageId: `message-${id}`,
    runId: null,
    role: "assistant",
    type: "text",
    text,
    flavor: "markdown",
    status: "complete",
  };
}

/** One tool-call card, which is the thing a bar may point at. */
function toolCallBlock(toolCallId: string): ToolCallBlock {
  return {
    id: `block-${toolCallId}`,
    messageId: "message-1",
    runId: null,
    role: "tool",
    type: "tool_call",
    toolCallId,
    name: "Bash",
    argumentsText: '{"command":"rm -rf build"}',
    result: null,
    status: "awaiting_approval",
    orphan: false,
  };
}

/**
 * Mount the page with one feed value and the given approval props.
 *
 * @param options the feed blocks and what the host hands the page
 * @returns the render result
 */
function draw(
  options: {
    readonly blocks?: readonly Block[];
    readonly pendingApprovals?: readonly ApprovalEntity[];
    readonly onAnswerApproval?: ConversationPageProps["onAnswerApproval"];
  } = {},
) {
  const feed: ConversationFeedValue = {
    status: "ready",
    blocks: options.blocks ?? [textBlock("block-1", "Here is what I would run.")],
    hasMore: false,
    loadOlder: async () => undefined,
    reload: async () => undefined,
    error: null,
  };

  return render(
    <LocaleProvider locale="en">
      <ConversationFeedProvider value={feed}>
        <Page
          {...PAGE_PROPS}
          {...(options.pendingApprovals === undefined
            ? {}
            : { pendingApprovals: options.pendingApprovals })}
          {...(options.onAnswerApproval === undefined
            ? {}
            : { onAnswerApproval: options.onAnswerApproval })}
        />
      </ConversationFeedProvider>
    </LocaleProvider>,
  );
}

/** The bars on screen, in document order. */
function bars(): HTMLElement[] {
  return screen.queryAllByTestId("approval-bar");
}

describe("a conversation waiting on approvals", () => {
  it("draws one bar per waiting request", () => {
    draw({
      pendingApprovals: [
        approval({ requestId: "request-1", toolCallId: "call-1" }),
        approval({ requestId: "request-2", toolCallId: "call-2", toolName: "WriteFile" }),
      ],
      onAnswerApproval: () => undefined,
    });

    expect(bars()).toHaveLength(2);
    expect(bars().map((bar) => bar.getAttribute("data-request-id"))).toEqual([
      "request-1",
      "request-2",
    ]);
  });

  it("draws nothing for a request that was already decided", () => {
    draw({
      pendingApprovals: [approval({ state: "decided" })],
      onAnswerApproval: () => undefined,
    });

    expect(bars()).toHaveLength(0);
  });

  it("draws nothing for an expired request", () => {
    draw({
      pendingApprovals: [approval({ state: "expired" })],
      onAnswerApproval: () => undefined,
    });

    expect(bars()).toHaveLength(0);
  });

  it("draws one bar and no second strip for a decided request beside a waiting one", () => {
    draw({
      pendingApprovals: [
        approval({ requestId: "request-1", state: "decided" }),
        approval({ requestId: "request-2" }),
      ],
      onAnswerApproval: () => undefined,
    });

    expect(bars().map((bar) => bar.getAttribute("data-request-id"))).toEqual(["request-2"]);
  });

  it("draws nothing when the host supplied no way to answer", () => {
    // A bar whose answers go nowhere offers a control that lies. Until the host
    // hands over the verb, the page draws none of them.
    draw({ pendingApprovals: [approval()] });

    expect(bars()).toHaveLength(0);
  });

  it("keeps the composer in the footer under the bars", () => {
    const { container } = draw({
      pendingApprovals: [approval({ toolCallId: "call-1" })],
      blocks: [toolCallBlock("call-1")],
      onAnswerApproval: () => undefined,
    });

    const footer = container.querySelector("footer");

    expect(footer).not.toBeNull();
    expect(footer?.querySelector('[data-testid="approval-bar"]')).not.toBeNull();
    expect(footer?.querySelector('[data-testid="composer-input"]')).not.toBeNull();

    // The box stays last: the reader types in the thing a bar is asking about.
    const last = footer?.lastElementChild?.lastElementChild?.lastElementChild ?? null;

    expect(last?.querySelector('[data-testid="composer-input"]')).not.toBeNull();
  });
});

describe("the context sentence the bar prints", () => {
  it("says the request belongs to the call above when the page draws that card", () => {
    draw({
      blocks: [textBlock("block-1", "Here is what I would run."), toolCallBlock("call-1")],
      pendingApprovals: [approval({ toolCallId: "call-1" })],
      onAnswerApproval: () => undefined,
    });

    expect(screen.getByTestId("approval-bar-context").textContent).toBe(
      "This request belongs to the tool call shown above.",
    );
  });

  it("says the named call is not on screen when the page draws no card for it", () => {
    // The card for `call-9` is nowhere in the list -- it belongs to another page,
    // or its history has not arrived. Claiming it is "shown above" would point the
    // reader at an empty stretch of the conversation.
    draw({
      blocks: [textBlock("block-1", "Here is what I would run.")],
      pendingApprovals: [approval({ toolCallId: "call-9" })],
      onAnswerApproval: () => undefined,
    });

    expect(screen.getByTestId("approval-bar-context").textContent).toBe(
      "This request names tool call call-9, which is not on screen.",
    );
  });

  it("says the engine named no call when the request carries no id", () => {
    draw({
      blocks: [textBlock("block-1", "Here is what I would run.")],
      pendingApprovals: [approval({ toolCallId: null })],
      onAnswerApproval: () => undefined,
    });

    expect(screen.getByTestId("approval-bar-context").textContent).toBe(
      "The engine did not name the tool call this request belongs to.",
    );
  });

  it("answers each bar from the feed separately", () => {
    // One card drawn, two requests: the one it belongs to says so, the other must
    // not borrow that answer just because it is on screen at the same time.
    draw({
      blocks: [toolCallBlock("call-1")],
      pendingApprovals: [
        approval({ requestId: "request-1", toolCallId: "call-1" }),
        approval({ requestId: "request-2", toolCallId: "call-2" }),
      ],
      onAnswerApproval: () => undefined,
    });

    expect(screen.getAllByTestId("approval-bar-context").map((node) => node.textContent)).toEqual([
      "This request belongs to the tool call shown above.",
      "This request names tool call call-2, which is not on screen.",
    ]);
  });
});

describe("what a waiting turn tells the reader", () => {
  it("does not offer to try again", () => {
    draw({
      pendingApprovals: [approval()],
      onAnswerApproval: () => undefined,
    });

    // Nothing failed and nothing can be retried: the engine is holding the turn
    // until the request is answered.
    expect(screen.queryByText("Try again in a moment")).toBeNull();
  });

  it("does not offer to try again when the host cannot draw a bar", () => {
    draw({ pendingApprovals: [approval()] });

    expect(screen.queryByText("Try again in a moment")).toBeNull();
  });

  it("says the turn is waiting for approval", () => {
    // Beside a bar the sentence still holds: the turn is waiting, and the reader
    // can see what for.
    draw({
      pendingApprovals: [approval({ toolCallId: "call-1" })],
      blocks: [toolCallBlock("call-1")],
      onAnswerApproval: () => undefined,
    });

    const hint = screen.getByTestId("composer-hint");

    expect(hint.textContent).toBe("Waiting for approval");
    expect(hint.getAttribute("data-tone")).toBe("warning");
  });

  it("makes no claim about a control when there is no bar to answer with", () => {
    // The host supplied the requests but no verb, so the page draws no bar. The
    // hint may report the wait; it may not invite the reader to answer, because
    // there is nothing on screen to answer with.
    draw({ pendingApprovals: [approval()] });

    const hint = screen.queryByTestId("composer-hint");

    expect(hint?.textContent).toBe("Waiting for approval");
    expect(hint?.textContent).not.toMatch(/answer|click|below|above/i);
  });

  it("does not repeat the question in the box when the bar is already asking it", () => {
    // The bar sits directly above the box and carries the controls, so the box
    // does not need to restate the wait. What it must not do is invent a control
    // reference; what it may do is stay quiet.
    draw({
      pendingApprovals: [approval({ toolCallId: "call-1" })],
      blocks: [toolCallBlock("call-1")],
      onAnswerApproval: () => undefined,
    });

    expect(screen.getByTestId("approval-bar")).toBeTruthy();

    const hint = screen.queryByTestId("composer-hint");

    expect(hint?.textContent ?? "").not.toMatch(/answer|click|below|above/i);
  });

  it("says nothing about approvals when none are waiting", () => {
    draw({ onAnswerApproval: () => undefined });

    expect(screen.queryByTestId("approval-bar")).toBeNull();
    expect(screen.queryByTestId("composer-hint")).toBeNull();
  });
});
