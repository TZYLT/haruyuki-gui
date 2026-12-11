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
import { HIDDEN_PAGE_STALLED, HIDDEN_SCOPE_MISMATCH } from "./hidden-records-state.js";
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
    nextCursor: null,
    loadingMore: false,
    loadMoreFailure: null,
    originFilter: "all",
    target: { kind: "none" },
    refresh: vi.fn(),
    select: vi.fn(),
    retryTranscript: vi.fn(),
    loadMore: vi.fn(),
    setOriginFilter: vi.fn(),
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

describe("provenance and paging", () => {
  it("draws each record's origin, run and status", () => {
    draw(
      "agent-a",
      controller({
        list: {
          kind: "ready",
          conversations: [
            hiddenSummary({
              id: "conv-reflect",
              origin: "reflection",
              runId: "run-reflection-1",
              runStatus: "timeout",
            }),
          ],
        },
      }),
    );

    expect(screen.getByTestId("hidden-record-origin").textContent).toBe("Reflection");
    expect(screen.getByTestId("hidden-record-run").textContent).toContain("run-reflection-1");
    expect(screen.getByText("Timed out")).toBeTruthy();
  });

  it("shows only the origin group the filter names", () => {
    const conversations = [
      hiddenSummary({ id: "conv-dream", origin: "dream" }),
      hiddenSummary({ id: "conv-reflect", origin: "reflection" }),
    ];

    draw(
      "agent-a",
      controller({ list: { kind: "ready", conversations }, originFilter: "reflection" }),
    );

    const drawn = screen.getAllByTestId("hidden-record-item");
    expect(drawn).toHaveLength(1);
    expect(drawn[0]?.getAttribute("data-conversation-id")).toBe("conv-reflect");
  });

  it("passes the chosen filter to the controller", async () => {
    const setOriginFilter = vi.fn();

    draw(
      "agent-a",
      controller({
        list: { kind: "ready", conversations: [hiddenSummary({ origin: "reflection" })] },
        setOriginFilter,
      }),
    );

    await userEvent.click(screen.getByTestId("hidden-filter-reflection"));

    expect(setOriginFilter).toHaveBeenCalledWith("reflection");
  });

  it("asks the controller for another page when the list reported a cursor", async () => {
    const loadMore = vi.fn();

    draw(
      "agent-a",
      controller({
        list: { kind: "ready", conversations: [hiddenSummary()] },
        nextCursor: "cursor-1",
        loadMore,
      }),
    );
    await userEvent.click(screen.getByTestId("hidden-load-more"));

    expect(loadMore).toHaveBeenCalledTimes(1);
  });

  it("draws no paging control when the list ended", () => {
    draw("agent-a", controller({ list: { kind: "ready", conversations: [hiddenSummary()] } }));

    expect(screen.queryByTestId("hidden-load-more")).toBeNull();
  });

  it("says why the list could not grow when the host returned the same page", () => {
    draw(
      "agent-a",
      controller({
        list: { kind: "ready", conversations: [hiddenSummary()] },
        loadMoreFailure: { code: HIDDEN_PAGE_STALLED, message: "" },
      }),
    );

    expect(screen.getByTestId("hidden-load-more-error").textContent).toContain(
      "returned no further records",
    );
  });

  it("says which identifier failed to match a requested record", () => {
    draw("agent-a", controller({ target: { kind: "missing", miss: "no-run" } }));

    expect(screen.getByTestId("hidden-target-missing").textContent).toContain(
      "No hidden record matches that run",
    );
  });
});
