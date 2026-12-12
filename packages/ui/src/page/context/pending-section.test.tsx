/**
 * The pending-changes section as a drawing.
 *
 * A reader must be able to tell five situations apart here, and each case asserts
 * the distinction rather than the markup:
 *
 * - **a waiting change** names the tool declarations that moved and, when the
 *   report attributes it, the memory half;
 * - **nothing waiting** says the comparison happened and found no difference;
 * - **no frozen prefix** says nothing was compared, and draws neither half;
 * - **an unsupported backend, a refusal and a dropped read** are three sentences,
 *   because each claims something different about the engine;
 * - **an uncommitted working tree** is stated beside the verdict, never as the
 *   verdict.
 *
 * The switch case is the one the page needs most: a tab that moves to another
 * conversation must not keep drawing the previous conversation's tool names.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { ContextPendingReport } from "../conversation-transport.js";

import type { ContextPageInjection, UsageState } from "./contract.js";
import type { ContextPendingState } from "./pending.js";
import { PendingSection } from "./pending-section.js";
import { ContextPageProvider } from "./provider.js";

import { LocaleProvider } from "../../i18n/index.js";

/* ------------------------------------------------------------------------- */
/* Fixtures                                                                  */
/* ------------------------------------------------------------------------- */

/**
 * One report.
 *
 * @param overrides members to replace
 * @returns the report
 */
function report(overrides: Partial<ContextPendingReport> = {}): ContextPendingReport {
  return {
    hasSnapshot: true,
    hasPending: false,
    memoryReachable: true,
    dirty: false,
    tools: { changed: false, added: [], removed: [] },
    ...overrides,
  };
}

/** The injection the section needs above it; the rest is the page's own. */
const INJECTION: ContextPageInjection = {
  reading: { status: "empty" },
  usage: { status: "hidden" } satisfies UsageState,
  compaction: null,
};

/**
 * Render the section inside the page's injection boundary.
 *
 * @param pending the state to draw
 * @param overrides injection fields to replace
 * @returns the render result
 */
function renderSection(
  pending: ContextPendingState,
  overrides: Partial<ContextPageInjection> = {},
) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={{ ...INJECTION, ...overrides }}>
        <PendingSection pending={pending} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

/* ------------------------------------------------------------------------- */
/* The report arms                                                           */
/* ------------------------------------------------------------------------- */

describe("the pending section's report", () => {
  it("names the tool declarations that moved", () => {
    renderSection({
      status: "report",
      report: report({
        hasPending: true,
        tools: { changed: true, added: ["shell", "web"], removed: ["fetch"] },
      }),
    });

    expect(screen.getByTestId("context-pending-ready").getAttribute("data-headline")).toBe(
      "waiting",
    );
    expect(screen.getByTestId("context-pending-waiting-tag")).toBeTruthy();
    expect(screen.getByTestId("context-pending-tools-state").textContent).toContain(
      "differ from the frozen ones",
    );

    const names = screen.getAllByTestId("context-pending-tool-names").map((row) => row.textContent);

    expect(names).toContain("Added: shell, web");
    expect(names).toContain("Removed: fetch");
  });

  it("attributes a waiting change to the memory half when nothing else changed", () => {
    renderSection({ status: "report", report: report({ hasPending: true }) });

    expect(screen.getByTestId("context-pending-memory-state").textContent).toContain(
      "A memory change is registered.",
    );
  });

  it("does not attribute a waiting change the report left unattributed", () => {
    renderSection({
      status: "report",
      report: report({
        hasPending: true,
        tools: { changed: true, added: [], removed: [] },
      }),
    });

    // The memory half was read; what is missing is the attribution, so this must
    // not claim the half could not be read.
    expect(screen.getByTestId("context-pending-memory-state").textContent).toContain(
      "does not say whether the waiting change is in the memory half",
    );
    expect(screen.getByTestId("context-pending-memory-state").textContent).not.toContain(
      "could not be read",
    );
  });

  it("says the comparison happened and found nothing when nothing is waiting", () => {
    renderSection({ status: "report", report: report() });

    expect(screen.getByTestId("context-pending-ready").getAttribute("data-headline")).toBe("clear");
    expect(screen.getByTestId("context-pending-title").textContent).toContain(
      "Nothing waiting to apply",
    );
    expect(screen.getByTestId("context-pending-tools-state").textContent).toContain(
      "match the frozen ones",
    );
    expect(screen.queryByTestId("context-pending-waiting-tag")).toBeNull();
  });

  it("states an uncommitted working tree beside the verdict", () => {
    renderSection({ status: "report", report: report({ dirty: true }) });

    expect(screen.getByTestId("context-pending-ready").getAttribute("data-headline")).toBe("clear");
    expect(screen.getByTestId("context-pending-dirty").textContent).toContain(
      "not counted as pending",
    );
  });

  it("reports an unreadable memory half as unknown and an absent one as off", () => {
    const { unmount } = renderSection({
      status: "report",
      report: report({ memoryReachable: false }),
    });

    expect(screen.getByTestId("context-pending-memory-state").textContent).toContain("unknown");
    unmount();

    const absent = { ...report() };
    delete (absent as { memoryReachable?: boolean }).memoryReachable;
    renderSection({ status: "report", report: absent });

    expect(screen.getByTestId("context-pending-memory-state").textContent).toContain(
      "Memory is off for this agent",
    );
  });

  it("draws neither half when there is no frozen prefix to compare", () => {
    renderSection({ status: "report", report: report({ hasSnapshot: false }) });

    expect(screen.getByTestId("context-pending-ready").getAttribute("data-headline")).toBe(
      "no-snapshot",
    );
    expect(screen.getByTestId("context-pending-title").textContent).toContain(
      "No frozen context prefix yet",
    );
    expect(screen.queryByTestId("context-pending-tools")).toBeNull();
    expect(screen.queryByTestId("context-pending-memory")).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The no-report arms                                                        */
/* ------------------------------------------------------------------------- */

describe("the pending section's no-report arms", () => {
  it("draws nothing at all when the host has no route", () => {
    const { container } = renderSection({ status: "hidden" });

    expect(container.firstChild).toBeNull();
  });

  it("says it is checking without claiming an answer", () => {
    renderSection({ status: "loading" });

    expect(screen.getByTestId("context-pending-loading")).toBeTruthy();
    expect(screen.queryByTestId("context-pending-ready")).toBeNull();
  });

  it("keeps a refusal, an unsupported backend and a dropped read apart", () => {
    const cases: ReadonlyArray<{ state: ContextPendingState; title: string }> = [
      {
        state: { status: "refused", detail: "No memory store." },
        title: "refused the pending read",
      },
      {
        state: { status: "unsupported", detail: "No prefix support." },
        title: "cannot report pending changes",
      },
      {
        state: { status: "unanswered", detail: "The frame was dropped." },
        title: "Nobody answered",
      },
    ];

    for (const { state, title } of cases) {
      const { unmount } = renderSection(state);

      expect(screen.getByTestId("context-pending-unavailable-title").textContent).toContain(title);
      unmount();
    }
  });

  it("prints the answer's own sentence under the state", () => {
    renderSection({ status: "unanswered", detail: "The frame was dropped." });

    expect(screen.getByTestId("context-pending-unavailable-detail").textContent).toContain(
      "The frame was dropped.",
    );
  });
});

/* ------------------------------------------------------------------------- */
/* A conversation switch                                                     */
/* ------------------------------------------------------------------------- */

describe("the pending section across a conversation switch", () => {
  it("does not keep the previous conversation's tool names", () => {
    const { rerender } = renderSection({
      status: "report",
      report: report({ tools: { changed: true, added: ["shell"], removed: [] } }),
    });

    expect(screen.getAllByTestId("context-pending-tool-names")[0]?.textContent).toContain("shell");

    rerender(
      <LocaleProvider locale="en">
        <ContextPageProvider value={INJECTION}>
          <PendingSection
            pending={{
              status: "report",
              report: report({ tools: { changed: true, added: ["http"], removed: [] } }),
            }}
          />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getAllByTestId("context-pending-tool-names")[0]?.textContent).toContain("http");
    expect(screen.queryByText(/shell/)).toBeNull();
  });
});

/* ------------------------------------------------------------------------- */
/* The copy                                                                  */
/* ------------------------------------------------------------------------- */

describe("the pending section's copy", () => {
  it("uses the injected sentences rather than the English defaults", () => {
    renderSection({ status: "loading" }, { copy: { "page.context.pending.heading": "Wartend" } });

    expect(screen.getByText("Wartend")).toBeTruthy();
    expect(screen.queryByText("Pending context changes")).toBeNull();
  });

  it("renders Chinese copy under LocaleProvider zh-CN", () => {
    render(
      <LocaleProvider locale="zh-CN">
        <ContextPageProvider value={INJECTION}>
          <PendingSection
            pending={{
              status: "report",
              report: report({
                hasPending: true,
                tools: { changed: true, added: ["shell"], removed: [] },
              }),
            }}
          />
        </ContextPageProvider>
      </LocaleProvider>,
    );

    expect(screen.getByText("待应用的上下文变更")).toBeTruthy();
    expect(screen.getByTestId("context-pending-title").textContent).toBe("有变更等待应用");
    expect(screen.getByText("新增：shell")).toBeTruthy();
    expect(screen.queryByText("Pending context changes")).toBeNull();
  });
});
