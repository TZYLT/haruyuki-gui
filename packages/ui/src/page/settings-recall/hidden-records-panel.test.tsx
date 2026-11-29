// @vitest-environment jsdom
/**
 * The hidden-record reader, as the reader meets it.
 *
 * Besides the four states, this file pins the read-only claim: there is no text
 * box, no composer, no send control, no approval control and no unhide control
 * in the tree. A disabled control would still be a promise, so the assertion is
 * absence rather than disabledness.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { HiddenRecordsPanel } from "./hidden-records-panel.js";
import { HIDDEN_SCOPE_MISMATCH } from "./hidden-records-state.js";
import type { HiddenRecordsController } from "./use-hidden-records.js";
import { hiddenRecord, hiddenSummary } from "./test-fixtures.js";

/**
 * Build a controller with spies.
 *
 * @param overrides fields to replace
 * @returns the controller
 */
function controller(overrides: Partial<HiddenRecordsController> = {}): HiddenRecordsController {
  return {
    list: { kind: "empty" },
    transcript: { kind: "idle" },
    selectedId: null,
    listBusy: false,
    readBusy: false,
    refresh: vi.fn(),
    select: vi.fn(),
    retryTranscript: vi.fn(),
    ...overrides,
  };
}

/**
 * Draw the panel.
 *
 * @param agentId the selected agent
 * @param control the controller
 * @param copy copy overrides
 * @returns the render result
 */
function draw(agentId: string, control: HiddenRecordsController, copy?: Record<string, string>) {
  return render(<HiddenRecordsPanel agentId={agentId} controller={control} copy={copy} />);
}

describe("hidden records panel", () => {
  it("asks for an agent instead of listing without a scope", () => {
    draw("", controller());

    expect(screen.getByTestId("hidden-no-agent")).toBeTruthy();
    expect(screen.queryByTestId("hidden-list")).toBeNull();
    expect(screen.getByTestId("hidden-refresh").hasAttribute("disabled")).toBe(true);
  });

  it("draws the list loading state", () => {
    draw("agent-a", controller({ list: { kind: "loading" }, listBusy: true }));

    expect(screen.getByTestId("hidden-list-loading")).toBeTruthy();
  });

  it("draws an empty list as empty", () => {
    draw("agent-a", controller({ list: { kind: "empty" } }));

    expect(screen.getByTestId("hidden-list-empty")).toBeTruthy();
  });

  it("draws the engine's list failure and retries", async () => {
    const control = controller({
      list: {
        kind: "error",
        error: { code: "NOT_CONNECTED", message: "the engine is not connected" },
      },
    });
    draw("agent-a", control);

    expect(screen.getByTestId("hidden-list-error").textContent).toContain(
      "the engine is not connected",
    );

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(control.refresh).toHaveBeenCalledTimes(1);
  });

  it("names a cross-agent answer as a scope refusal, not a transport failure", () => {
    draw(
      "agent-a",
      controller({
        list: { kind: "error", error: { code: HIDDEN_SCOPE_MISMATCH, message: "" } },
      }),
    );

    expect(screen.getByTestId("hidden-list-error").textContent).toContain(
      "outside the requested scope",
    );
  });

  it("lists the agent's records and selects one", async () => {
    const control = controller({
      list: {
        kind: "ready",
        conversations: [
          hiddenSummary({ id: "one", title: "First hidden" }),
          hiddenSummary({ id: "two", title: "Second hidden" }),
        ],
      },
      selectedId: "two",
    });
    draw("agent-a", control);

    const items = screen.getAllByTestId("hidden-record-item");

    expect(items).toHaveLength(2);
    expect(items[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(items[1]?.getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(items[0] as HTMLElement);

    expect(control.select).toHaveBeenCalledWith("one");
  });

  it("draws the selection prompt before a record is chosen", () => {
    draw("agent-a", controller({ list: { kind: "ready", conversations: [hiddenSummary()] } }));

    expect(screen.getByTestId("hidden-transcript-prompt")).toBeTruthy();
  });

  it("draws a record's blocks with the shared message renderer", () => {
    draw(
      "agent-a",
      controller({
        list: { kind: "ready", conversations: [hiddenSummary()] },
        selectedId: "conversation-hidden-1",
        transcript: { kind: "ready", conversation: hiddenRecord() },
      }),
    );

    expect(screen.getByTestId("message-block-list")).toBeTruthy();
    expect(screen.getByText("A hidden record, read-only.")).toBeTruthy();
  });

  it("draws an empty record as empty rather than as a blank transcript", () => {
    draw(
      "agent-a",
      controller({
        transcript: { kind: "ready", conversation: hiddenRecord({ blocks: [] }) },
      }),
    );

    expect(screen.getByTestId("hidden-transcript-empty")).toBeTruthy();
  });

  it("draws a record failure and retries the same selection", async () => {
    const control = controller({
      selectedId: "conversation-hidden-1",
      transcript: { kind: "error", error: { code: "READ_FAILED", message: "no such record" } },
    });
    draw("agent-a", control);

    expect(screen.getByTestId("hidden-transcript-error").textContent).toContain("no such record");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(control.retryTranscript).toHaveBeenCalledTimes(1);
  });

  it("is read-only: no text box, composer, send, approval or unhide control", () => {
    draw(
      "agent-a",
      controller({
        list: { kind: "ready", conversations: [hiddenSummary()] },
        selectedId: "conversation-hidden-1",
        transcript: { kind: "ready", conversation: hiddenRecord() },
      }),
    );

    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("composer-input")).toBeNull();
    expect(screen.queryByTestId("composer-send")).toBeNull();
    expect(screen.queryByRole("button", { name: /send/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /approve/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /unhide/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /rename/i })).toBeNull();
  });

  it("uses the copy package's overrides", () => {
    draw("agent-a", controller(), { "page.hidden.title": "Archived records" });

    expect(screen.getByRole("heading", { name: "Archived records" })).toBeTruthy();
  });
});
