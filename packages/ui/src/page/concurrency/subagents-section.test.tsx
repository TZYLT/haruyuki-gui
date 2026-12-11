// @vitest-environment jsdom
/**
 * The subagent-run section, state by state.
 *
 * The assertions are about the two things a picture of the list cannot prove:
 *
 * - a figure the engine did not report is named, never drawn as zero, and a
 *   status is one of the four engine words rather than a guessed fifth;
 * - the transcript entry exists only when the host can read one, and it hands the
 *   host the whole run so the host does not have to look the id up again.
 *
 * The order of the rows is asserted as the order the host read them: the section
 * does not sort, group or re-nest, which is what lets a host decide whether the
 * list is engine order or `view.subagentTree` order.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { concurrencyTranslator } from "./copy.js";
import type { SubagentReading, SubagentRunView } from "./contract.js";
import { SubagentsSection } from "./subagents-section.js";

const copy = concurrencyTranslator();

/** One run, with the fields a test asked for. */
function run(overrides: Partial<SubagentRunView> = {}): SubagentRunView {
  return {
    subagentId: "subagent-1",
    label: "subagent-1",
    status: "running",
    depth: 0,
    totalTokens: 9_200,
    durationMs: 2_467,
    error: null,
    ...overrides,
  };
}

/**
 * Mount the section with one reading.
 *
 * @param reading the runs to draw
 * @param onReadTranscript the transcript verb, when the case has one
 * @returns the render result
 */
function draw(reading: SubagentReading, onReadTranscript?: (run: SubagentRunView) => void) {
  return render(
    <SubagentsSection
      reading={reading}
      copy={copy}
      {...(onReadTranscript === undefined ? {} : { onReadTranscript })}
    />,
  );
}

describe("the run section draws one state at a time", () => {
  it("names the wait while the runs are being read", () => {
    draw({ kind: "loading" });

    expect(screen.getByTestId("subagents-loading").textContent).toBe(
      copy("page.concurrency.subagents.loading"),
    );
    expect(screen.queryByTestId("subagents-list")).toBeNull();
  });

  it("draws a failed read with the engine's sentence and the host's retry", () => {
    const onRefresh = vi.fn();

    render(
      <SubagentsSection
        reading={{
          kind: "error",
          failure: { kind: "engine", message: "no", engineText: "scope expired" },
        }}
        copy={copy}
        onRefresh={onRefresh}
      />,
    );

    expect(screen.getByTestId("subagents-error").textContent).toContain("scope expired");
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it("draws a measured empty list as the empty state", () => {
    draw({ kind: "ready", runs: [] });

    expect(screen.getByTestId("subagents-empty").textContent).toContain(
      copy("page.concurrency.subagents.emptyTitle"),
    );
  });
});

describe("a run row carries its status and its real figures", () => {
  it("keeps the host's order and draws each status word", () => {
    draw({
      kind: "ready",
      runs: [
        run({ subagentId: "sub-1", label: "first", status: "pending", depth: 0 }),
        run({ subagentId: "sub-2", label: "second", status: "completed", depth: 1 }),
      ],
    });

    const rows = screen.getAllByTestId("subagent-row");

    expect(rows.map((row) => row.getAttribute("data-subagent-id"))).toEqual(["sub-1", "sub-2"]);
    expect(rows.map((row) => row.getAttribute("data-depth"))).toEqual(["0", "1"]);
    expect(rows[0]?.textContent).toContain(copy("page.concurrency.subagents.status.pending"));
    expect(rows[1]?.textContent).toContain(copy("page.concurrency.subagents.status.completed"));
    expect(screen.getAllByTestId("subagent-status")[0]?.getAttribute("data-tone")).toBe("neutral");
    expect(screen.getAllByTestId("subagent-status")[1]?.getAttribute("data-tone")).toBe("success");
  });

  it("names a token count and a duration the engine reported", () => {
    draw({ kind: "ready", runs: [run({ totalTokens: 9_200, durationMs: 2_467 })] });

    expect(screen.getByTestId("subagent-tokens").textContent).toBe(
      copy("page.concurrency.subagents.tokens", { count: 9_200 }),
    );
    expect(screen.getByTestId("subagent-duration").textContent).toBe(
      copy("page.concurrency.subagents.duration", { seconds: 2.5 }),
    );
  });

  it("says a figure was not reported rather than drawing zero", () => {
    draw({
      kind: "ready",
      runs: [run({ totalTokens: null, durationMs: null })],
    });

    expect(screen.getByTestId("subagent-tokens").textContent).toBe(
      copy("page.concurrency.subagents.tokensUnknown"),
    );
    expect(screen.getByTestId("subagent-duration").textContent).toBe(
      copy("page.concurrency.subagents.durationUnknown"),
    );
    expect(screen.getByTestId("subagents-list").textContent).not.toContain("0 tokens");
  });

  it("draws the failed run's own error sentence unchanged", () => {
    const engineText = 'the child said "no"\nand stopped';

    draw({ kind: "ready", runs: [run({ status: "error", error: engineText })] });

    expect(screen.getByTestId("subagent-error").textContent).toBe(engineText);
  });

  it("marks a nested run without turning the list into a tree control", () => {
    draw({ kind: "ready", runs: [run({ depth: 2 })] });

    expect(screen.getByText(copy("page.concurrency.subagents.nested"))).toBeTruthy();
    // The rows stay one flat list: no nested list element is introduced.
    expect(screen.getByTestId("subagents-list").querySelectorAll("ul")).toHaveLength(0);
  });
});

describe("the transcript entry belongs to the host", () => {
  it("hands the whole run to the host's verb", () => {
    const onReadTranscript = vi.fn();
    const read = run({ subagentId: "sub-9", label: "reviewer" });

    draw({ kind: "ready", runs: [read] }, onReadTranscript);

    fireEvent.click(screen.getByTestId("subagent-transcript-entry"));

    expect(onReadTranscript).toHaveBeenCalledTimes(1);
    expect(onReadTranscript).toHaveBeenCalledWith(read);
  });

  it("draws no entry and says why when the host has no verb", () => {
    draw({ kind: "ready", runs: [run()] });

    expect(screen.queryByTestId("subagent-transcript-entry")).toBeNull();
    expect(screen.getByText(copy("page.concurrency.subagents.transcriptUnavailable"))).toBeTruthy();
  });
});
