// @vitest-environment jsdom
/**
 * The preview panel: the text, its size, whether it is the whole text, and what
 * the export control hands over.
 *
 * The load-bearing assertion is that the export action receives the complete text
 * rather than the preview. A fixture where the two strings differ is what makes
 * that check meaningful -- the same fixture also proves the preview itself draws
 * the cut text, so a panel that swapped the two would fail one of the two tests.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { TopicShowPanel } from "./show-panel.js";
import { showReading, translator } from "./test-fixtures.js";

describe("the preview panel", () => {
  it("draws nothing until a marker has been asked for", () => {
    const { container } = render(<TopicShowPanel state={{ kind: "idle" }} t={translator} />);

    expect(container.innerHTML).toBe("");
  });

  it("announces the rebuild while it is running", () => {
    render(<TopicShowPanel state={{ kind: "loading" }} t={translator} />);

    expect(screen.getByText("Rebuilding the topic text…")).toBeTruthy();
  });

  it("draws the preview text verbatim, beside its size", () => {
    render(<TopicShowPanel state={{ kind: "ready", reading: showReading() }} t={translator} />);

    expect(screen.getByTestId("topic-show-preview").textContent).toBe(
      "PREVIEW: the first message of the span",
    );
    expect(screen.getByTestId("topic-show-bytes").textContent).toBe("40 of 8000 bytes");
    expect(screen.getByText("The complete text is 52 bytes.")).toBeTruthy();
    expect(screen.getByText("2 of 2 messages shown")).toBeTruthy();
    expect(screen.queryByTestId("topic-show-truncated")).toBeNull();
  });

  it("marks a preview that is shorter than the complete text", () => {
    render(
      <TopicShowPanel
        state={{ kind: "ready", reading: showReading({ truncated: true, shownMessageCount: 1 }) }}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-show-truncated")).toBeTruthy();
    expect(screen.getByText(/The preview is cut at the byte budget/)).toBeTruthy();
    expect(screen.getByText("1 of 2 messages shown")).toBeTruthy();
  });

  it("hands the complete text to the host's export action", async () => {
    const user = userEvent.setup();
    const exportText = vi.fn();

    render(
      <TopicShowPanel
        state={{ kind: "ready", reading: showReading() }}
        t={translator}
        exportText={exportText}
      />,
    );

    await user.click(screen.getByTestId("topic-show-export"));

    expect(exportText).toHaveBeenCalledWith("COMPLETE: the first message of the span and the rest");
    expect(screen.getByText("The host writes the complete text to a file.")).toBeTruthy();
  });

  it("offers no export control when the host has no export path", () => {
    render(<TopicShowPanel state={{ kind: "ready", reading: showReading() }} t={translator} />);

    expect(screen.queryByTestId("topic-show-export")).toBeNull();
  });

  it("offers a close control only when the host can dismiss the panel", async () => {
    const user = userEvent.setup();
    const close = vi.fn();

    render(
      <TopicShowPanel
        state={{ kind: "ready", reading: showReading() }}
        t={translator}
        close={close}
      />,
    );

    await user.click(screen.getByTestId("topic-show-close"));

    expect(close).toHaveBeenCalledTimes(1);
  });

  it("says when the marker's anchor left the context", () => {
    const reading = showReading();
    render(
      <TopicShowPanel
        state={{
          kind: "ready",
          reading: { ...reading, target: { ...reading.target, evicted: true } },
        }}
        t={translator}
      />,
    );

    expect(screen.getByText("The anchor message is no longer in the context.")).toBeTruthy();
  });

  it("names the marker and the topic it belongs to", () => {
    render(<TopicShowPanel state={{ kind: "ready", reading: showReading() }} t={translator} />);

    expect(screen.getByText("Marker #3")).toBeTruthy();
    expect(screen.getByText("Scope")).toBeTruthy();
  });
});

describe("a failed preview", () => {
  it("quotes the engine's refusal separately from a transport failure", () => {
    render(
      <TopicShowPanel
        state={{ kind: "failure", failure: { kind: "refused", message: "No such marker." } }}
        t={translator}
      />,
    );

    expect(screen.getByTestId("topic-show-error")).toBeTruthy();
    expect(screen.getByText("No such marker.")).toBeTruthy();
    expect(screen.getByText("The engine refused the topic preview")).toBeTruthy();
  });

  it("draws a transport failure under its own heading", () => {
    render(
      <TopicShowPanel
        state={{ kind: "failure", failure: { kind: "failed", message: "The read timed out." } }}
        t={translator}
      />,
    );

    expect(screen.getByText("The read timed out.")).toBeTruthy();
    expect(screen.getByText("The topic text could not be rebuilt")).toBeTruthy();
  });
});
