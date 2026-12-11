// @vitest-environment jsdom
/**
 * The memory-statistics section as a drawing, and the state it refuses to draw.
 *
 * The three values are one store's measurements, so each case asserts the figure
 * a reader would take away rather than the element that carries it: a size in
 * bytes, the commits inside the window, and the file the newest commit touched.
 * The absences are where the section earns its keep - no files, no commits, a
 * permission the host did not have, a failed read and a host with no route are
 * five different sentences, and none of them is a zero.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LocaleProvider } from "../../i18n/index.js";
import type { ContextPageInjection, UsageState } from "./contract.js";
import {
  CONTEXT_MEMFS_HIDDEN,
  memfsBytesText,
  readMemfsState,
  type ContextMemfsState,
} from "./memfs.js";
import { MemfsSection } from "./memfs-section.js";
import { ContextPageProvider } from "./provider.js";

/** The injection the section needs above it; the rest is the page's own. */
const INJECTION: ContextPageInjection = {
  reading: { status: "empty" },
  usage: { status: "hidden" } satisfies UsageState,
  compaction: null,
};

/**
 * Render the section inside the page's injection boundary.
 *
 * @param memfs the state to draw
 * @returns the render result
 */
function renderSection(memfs: ContextMemfsState) {
  return render(
    <LocaleProvider locale="en">
      <ContextPageProvider value={{ ...INJECTION, memfs }}>
        <MemfsSection memfs={memfs} />
      </ContextPageProvider>
    </LocaleProvider>,
  );
}

describe("the memory-statistics section's three values", () => {
  it("prints the size, the recent commits and the newest commit's file", () => {
    renderSection({
      status: "ready",
      reading: { totalBytes: 1536, recentCommits: 4, lastFilePath: "people/ada.md" },
    });

    expect(screen.getByTestId("context-memfs-size").textContent).toBe("1.5 KB");
    expect(screen.getByTestId("context-memfs-commits").textContent).toBe("4");
    expect(screen.getByTestId("context-memfs-last-file").textContent).toBe("people/ada.md");
  });

  it("keeps a measured empty size while stating that no commits exist", () => {
    renderSection({ status: "empty", reason: "no-commits" });

    expect(screen.getByTestId("context-memfs-empty").getAttribute("data-reason")).toBe(
      "no-commits",
    );
    expect(screen.getByTestId("context-memfs-empty-title").textContent).toContain("No commits");
    expect(screen.queryByTestId("context-memfs-size")).toBeNull();
  });

  it("says the folder has no files instead of drawing a zero size", () => {
    renderSection({ status: "empty", reason: "no-files" });

    expect(screen.getByTestId("context-memfs-empty-title").textContent).toContain(
      "No memory files",
    );
    expect(screen.queryByTestId("context-memfs-ready")).toBeNull();
  });

  it("states a permission the host did not have and a failed read differently", () => {
    const { unmount } = renderSection({
      status: "unavailable",
      reason: "permission",
      detail: "memfs is not enabled for this agent",
    });

    expect(screen.getByTestId("context-memfs-unavailable").getAttribute("data-reason")).toBe(
      "permission",
    );
    expect(screen.getByTestId("context-memfs-unavailable-detail").textContent).toContain(
      "memfs is not enabled",
    );

    unmount();

    renderSection({ status: "error", detail: "the child went away" });

    expect(screen.getByTestId("context-memfs-error").textContent).toContain("the child went away");
  });

  it("draws nothing when the host has no route", () => {
    const { container } = renderSection(CONTEXT_MEMFS_HIDDEN);

    expect(container.querySelector('[data-testid="context-memfs"]')).toBeNull();
  });
});

describe("readMemfsState", () => {
  it("keeps a reading that crossed the boundary", () => {
    expect(
      readMemfsState({
        status: "ready",
        reading: { totalBytes: 12, recentCommits: 0, lastFilePath: null },
      }),
    ).toEqual({
      status: "ready",
      reading: { totalBytes: 12, recentCommits: 0, lastFilePath: null },
    });
  });

  it("hides a reading this build cannot draw", () => {
    expect(readMemfsState({ status: "ready", reading: { totalBytes: -1 } })).toBeNull();
    expect(readMemfsState({ status: "ready", reading: { recentCommits: 1 } })).toBeNull();
    expect(readMemfsState({ status: "empty", reason: "whatever" })).toBeNull();
    expect(readMemfsState({ status: "unavailable", reason: "offline", detail: "" })).toBeNull();
    expect(readMemfsState("ready")).toBeNull();
  });
});

describe("memfsBytesText", () => {
  it("prints exact bytes below a kilobyte and one decimal above it", () => {
    expect(memfsBytesText(0)).toBe("0 B");
    expect(memfsBytesText(983)).toBe("983 B");
    expect(memfsBytesText(1536)).toBe("1.5 KB");
    expect(memfsBytesText(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});
