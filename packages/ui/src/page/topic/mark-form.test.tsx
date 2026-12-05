// @vitest-environment jsdom
/**
 * The marker form as the reader meets it.
 *
 * The assertions are about what the form does before and after a host answers:
 * a title the engine would refuse never leaves the form, a title that would be
 * written leaves with its whitespace collapsed, and a refusal keeps the text so
 * the reader can fix it instead of retyping it. The outcome itself is always the
 * host's state; the form is checked to draw it rather than to invent it.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TOPIC_COPY_DEFAULTS } from "./copy.js";
import { TopicMarkForm } from "./mark-form.js";
import { translator } from "./test-fixtures.js";
import type { TopicMarkState } from "./types.js";
import { TOPIC_MARK_TITLE_MAX } from "./types.js";

/** The field, for tests that need its value rather than its label. */
function field(): HTMLInputElement {
  return screen.getByLabelText(
    TOPIC_COPY_DEFAULTS["page.topic.mark.titleLabel"],
  ) as HTMLInputElement;
}

describe("title checks", () => {
  it("refuses an empty title without asking the host", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();

    render(<TopicMarkForm state={{ kind: "idle" }} submit={submit} t={translator} />);
    await user.click(screen.getByRole("button", { name: "Write marker" }));

    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByTestId("topic-mark-error").textContent).toBe("A topic title is required.");
  });

  it("refuses a title over the marker limit and keeps what was typed", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const long = "x".repeat(TOPIC_MARK_TITLE_MAX + 1);

    render(<TopicMarkForm state={{ kind: "idle" }} submit={submit} t={translator} />);
    await user.type(field(), long);
    await user.click(screen.getByRole("button", { name: "Write marker" }));

    expect(submit).not.toHaveBeenCalled();
    expect(screen.getByTestId("topic-mark-error").textContent).toBe(
      `The title is ${TOPIC_MARK_TITLE_MAX + 1} characters; the limit is ${TOPIC_MARK_TITLE_MAX}.`,
    );
    expect(field().value).toBe(long);
  });

  it("accepts a title exactly at the limit", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();
    const atLimit = "y".repeat(TOPIC_MARK_TITLE_MAX);

    render(<TopicMarkForm state={{ kind: "idle" }} submit={submit} t={translator} />);
    await user.type(field(), atLimit);
    await user.click(screen.getByRole("button", { name: "Write marker" }));

    expect(submit).toHaveBeenCalledWith({ title: atLimit });
    expect(screen.queryByTestId("topic-mark-error")).toBeNull();
  });

  it("sends the title with its whitespace collapsed", async () => {
    const user = userEvent.setup();
    const submit = vi.fn();

    render(<TopicMarkForm state={{ kind: "idle" }} submit={submit} t={translator} />);
    await user.type(field(), "  Plan   the   work  ");
    await user.click(screen.getByRole("button", { name: "Write marker" }));

    expect(submit).toHaveBeenCalledWith({ title: "Plan the work" });
  });

  it("counts the collapsed title beside the field", async () => {
    const user = userEvent.setup();

    render(<TopicMarkForm state={{ kind: "idle" }} submit={vi.fn()} t={translator} />);

    expect(screen.getByText(`0/${TOPIC_MARK_TITLE_MAX} characters`)).toBeTruthy();
    await user.type(field(), "abc");
    expect(screen.getByText(`3/${TOPIC_MARK_TITLE_MAX} characters`)).toBeTruthy();
  });
});

describe("a write in flight", () => {
  it("refuses another submission while the host is writing", () => {
    render(<TopicMarkForm state={{ kind: "saving" }} submit={vi.fn()} t={translator} />);

    expect(
      screen
        .getByRole("button", { name: /Write marker|Writing the marker/ })
        .hasAttribute("disabled"),
    ).toBe(true);
    expect(field().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("Writing the marker…")).toBeTruthy();
  });
});

describe("the host's outcome", () => {
  it("clears the field when the engine confirmed the write", async () => {
    const user = userEvent.setup();
    const state: TopicMarkState = { kind: "idle" };
    const { rerender } = render(<TopicMarkForm state={state} submit={vi.fn()} t={translator} />);

    await user.type(field(), "Scope");
    expect(field().value).toBe("Scope");

    rerender(
      <TopicMarkForm
        state={{ kind: "written", markerId: "mk-9", turnsSincePrevious: null }}
        submit={vi.fn()}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-mark-written")).toBeTruthy();
    expect(
      screen.getByText("Marker mk-9; this is the first marker of the conversation."),
    ).toBeTruthy();
    await waitFor(() => expect(field().value).toBe(""));
  });

  it("reports turns since the previous marker when the engine gave one", () => {
    render(
      <TopicMarkForm
        state={{ kind: "written", markerId: "mk-10", turnsSincePrevious: 4 }}
        submit={vi.fn()}
        t={translator}
      />,
    );

    expect(screen.getByText("Marker mk-10.")).toBeTruthy();
  });

  it("keeps the typed title and quotes the engine when the write was refused", async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TopicMarkForm state={{ kind: "idle" }} submit={vi.fn()} t={translator} />,
    );

    await user.type(field(), "Hidden topic");
    rerender(
      <TopicMarkForm
        state={{ kind: "refused", message: "Hidden conversations do not accept topic markers." }}
        submit={vi.fn()}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-mark-refused")).toBeTruthy();
    expect(screen.getByText("Hidden conversations do not accept topic markers.")).toBeTruthy();
    expect(field().value).toBe("Hidden topic");
  });

  it("draws a transport failure as its own sentence, not as a refusal", () => {
    render(
      <TopicMarkForm
        state={{ kind: "failed", message: "The connection closed." }}
        submit={vi.fn()}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-mark-failed")).toBeTruthy();
    expect(screen.queryByTestId("topic-mark-refused")).toBeNull();
    expect(screen.getByText("The connection closed.")).toBeTruthy();
  });
});
