// @vitest-environment jsdom
/**
 * The memory page's version panel, as a reader meets it.
 *
 * The tests drive the page the way a reader does: a history row is selected, the
 * two capability readers are called with the selected path and sha, and what
 * they answer is drawn. The failure and empty arms are asserted separately
 * because they are separate sentences, and each retry is asserted to re-read
 * only its own half of the answer.
 *
 * The diff text is a real git-shaped answer so the drawing runs through the
 * parser and the shared content renderer rather than a hand-built mock of
 * their output.
 */

import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { MemoryPage } from "./memory-page.js";
import {
  memoryCommitFixture,
  memoryInjectionFixture,
  memoryReadingsFixture,
  memoryScopeFixture,
} from "./test-fixtures.js";
import type {
  MemoryDiffRead,
  MemoryDiffResult,
  MemoryVersionRead,
  MemoryVersionReader,
  MemoryVersionResult,
} from "./versions.js";

/** The commit every test selects. */
const COMMIT = memoryCommitFixture();

/** One commit that changed the selected file and another one beside it. */
const DIFF_TEXT = [
  "diff --git a/notes/today.md b/notes/today.md",
  "index 1111111..2222222 100644",
  "--- a/notes/today.md",
  "+++ b/notes/today.md",
  "@@ -1,2 +1,2 @@",
  " # Today",
  "-A note kept by the agent.",
  "+A note kept at this commit.",
  "diff --git a/notes/plan.md b/notes/plan.md",
  "--- a/notes/plan.md",
  "+++ b/notes/plan.md",
  "@@ -1 +1 @@",
  "-old plan",
  "+new plan",
].join("\n");

/** A successful version read. */
function versionAnswer(read: MemoryVersionRead, content: string | null): MemoryVersionResult {
  return { ok: true, path: read.path, ref: read.ref, content };
}

/** A successful diff read. */
function diffAnswer(read: MemoryDiffRead, diff: string): MemoryDiffResult {
  return { ok: true, sha: read.sha, diff };
}

/** The spies behind a reader, with the answers a test wants. */
interface ReaderSpies {
  readonly reader: MemoryVersionReader;
  readonly fileAtRef: ReturnType<typeof vi.fn>;
  readonly commitDiff: ReturnType<typeof vi.fn>;
}

/**
 * Build the two readers.
 *
 * @param answers what each reader answers, in call order
 * @returns the reader and its spies
 */
function readerFixture(answers: {
  readonly version?: (read: MemoryVersionRead) => Promise<MemoryVersionResult>;
  readonly diff?: (read: MemoryDiffRead) => Promise<MemoryDiffResult>;
}): ReaderSpies {
  const fileAtRef = vi.fn(
    answers.version ??
      ((read: MemoryVersionRead): Promise<MemoryVersionResult> =>
        Promise.resolve(versionAnswer(read, "The file at this commit.\n"))),
  );
  const commitDiff = vi.fn(
    answers.diff ??
      ((read: MemoryDiffRead): Promise<MemoryDiffResult> =>
        Promise.resolve(diffAnswer(read, DIFF_TEXT))),
  );

  return { reader: { fileAtRef, commitDiff }, fileAtRef, commitDiff };
}

/** The readings a page with one history row draws. */
function readingsWithHistory() {
  return memoryReadingsFixture({
    history: {
      kind: "ready",
      path: "notes/today.md",
      commits: [COMMIT],
      truncated: false,
    },
  });
}

/**
 * Render the page with the readers injected.
 *
 * @param spies the readers
 * @returns the render result
 */
function draw(spies: ReaderSpies) {
  return render(
    <MemoryPage
      injection={memoryInjectionFixture({
        versions: spies.reader,
        readings: readingsWithHistory(),
      })}
    />,
  );
}

/**
 * Select the single history row.
 *
 * @returns the selection
 */
async function selectCommit(): Promise<void> {
  await userEvent.click(screen.getByRole("button", { name: /Read this version/ }));
}

describe("memory version panel", () => {
  it("opens no version before a history row is selected", () => {
    draw(readerFixture({}));

    expect(screen.getByTestId("memory-history-list")).toBeTruthy();
    expect(screen.queryByTestId("memory-version")).toBeNull();
  });

  it("reads the selected version and the selected commit's diff", async () => {
    const spies = readerFixture({});

    draw(spies);
    await selectCommit();

    expect(spies.fileAtRef).toHaveBeenCalledWith({ path: "notes/today.md", ref: COMMIT.sha });
    expect(spies.commitDiff).toHaveBeenCalledWith({ sha: COMMIT.sha });

    await waitFor(() => {
      expect(screen.getByTestId("memory-version-content").textContent).toContain(
        "The file at this commit.",
      );
    });
    expect(screen.getByTestId("memory-version-ref").textContent).toBe(COMMIT.sha.slice(0, 8));
    expect(
      screen.getByRole("button", { name: /Read this version/ }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("draws the selected file's part of the diff, and the whole commit on request", async () => {
    draw(readerFixture({}));
    await selectCommit();

    const unified = await screen.findByTestId("memory-diff-unified");

    expect(unified.textContent).toContain("+A note kept at this commit.");
    expect(unified.textContent).not.toContain("new plan");

    await userEvent.click(screen.getByTestId("memory-diff-range-commit"));

    await waitFor(() => {
      expect(screen.getByTestId("memory-diff-unified").textContent).toContain("new plan");
    });
  });

  it("draws the same change side by side with both columns aligned", async () => {
    draw(readerFixture({}));
    await selectCommit();
    await screen.findByTestId("memory-diff-unified");

    await userEvent.click(screen.getByTestId("memory-diff-layout-split"));

    const before = await screen.findByTestId("memory-diff-before");
    const after = screen.getByTestId("memory-diff-after");

    expect(before.textContent).toContain("-A note kept by the agent.");
    expect(after.textContent).toContain("+A note kept at this commit.");
    expect(before.textContent).not.toContain("new plan");
    expect(before.textContent?.split("\n")).toHaveLength(
      after.textContent?.split("\n").length ?? 0,
    );
    expect(screen.getAllByTestId("memory-diff-split-file")).toHaveLength(1);
  });

  it("draws every changed file side by side for the whole commit", async () => {
    draw(readerFixture({}));
    await selectCommit();
    await screen.findByTestId("memory-diff-unified");

    await userEvent.click(screen.getByTestId("memory-diff-layout-split"));
    await userEvent.click(screen.getByTestId("memory-diff-range-commit"));

    await waitFor(() => {
      expect(screen.getAllByTestId("memory-diff-split-file")).toHaveLength(2);
    });
  });

  it("re-reads a failed version read when the reader retries", async () => {
    let attempts = 0;
    const spies = readerFixture({
      version: (read) => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("engine vanished"))
          : Promise.resolve(versionAnswer(read, "Recovered body.\n"));
      },
    });

    draw(spies);
    await selectCommit();

    const failure = await screen.findByTestId("memory-version-error");

    expect(failure.textContent).toContain("engine vanished");

    await userEvent.click(within(failure).getByRole("button"));

    await waitFor(() => {
      expect(screen.getByTestId("memory-version-content").textContent).toContain("Recovered body.");
    });
    expect(spies.fileAtRef).toHaveBeenCalledTimes(2);
    // Retrying the content does not re-read the diff.
    expect(spies.commitDiff).toHaveBeenCalledTimes(1);
  });

  it("re-reads a failed diff read without re-reading the version", async () => {
    let attempts = 0;
    const spies = readerFixture({
      diff: (read) => {
        attempts += 1;
        return attempts === 1
          ? Promise.reject(new Error("diff unavailable"))
          : Promise.resolve(diffAnswer(read, DIFF_TEXT));
      },
    });

    draw(spies);
    await selectCommit();

    const failure = await screen.findByTestId("memory-diff-error");

    expect(failure.textContent).toContain("diff unavailable");

    await userEvent.click(within(failure).getByRole("button"));

    await waitFor(() => {
      expect(screen.getByTestId("memory-diff-unified").textContent).toContain(
        "+A note kept at this commit.",
      );
    });
    expect(spies.commitDiff).toHaveBeenCalledTimes(2);
    expect(spies.fileAtRef).toHaveBeenCalledTimes(1);
  });

  it("says a commit left this file alone, rather than drawing an empty diff", async () => {
    draw(readerFixture({ diff: (read) => Promise.resolve(diffAnswer(read, "")) }));
    await selectCommit();

    const empty = await screen.findByTestId("memory-diff-empty");

    expect(empty.textContent).toContain("no diff for this file");
  });

  it("says a commit's whole diff is empty when the whole-commit range asked", async () => {
    draw(readerFixture({ diff: (read) => Promise.resolve(diffAnswer(read, "\n")) }));
    await selectCommit();
    await screen.findByTestId("memory-diff-empty");

    await userEvent.click(screen.getByTestId("memory-diff-range-commit"));

    await waitFor(() => {
      expect(screen.getByTestId("memory-diff-empty").textContent).toContain(
        "This commit's diff is empty",
      );
    });
  });

  it("draws a version that has no content as missing, not as an empty file", async () => {
    draw(readerFixture({ version: (read) => Promise.resolve(versionAnswer(read, null)) }));
    await selectCommit();

    await waitFor(() => {
      expect(screen.getByTestId("memory-version-missing")).toBeTruthy();
    });
    expect(screen.queryByTestId("memory-version-empty")).toBeNull();
  });

  it("draws an empty version as an empty file", async () => {
    draw(readerFixture({ version: (read) => Promise.resolve(versionAnswer(read, "")) }));
    await selectCommit();

    await waitFor(() => {
      expect(screen.getByTestId("memory-version-empty")).toBeTruthy();
    });
  });

  it("forgets the selection when the scope moves to another agent", async () => {
    const spies = readerFixture({});
    const { rerender } = draw(spies);

    await selectCommit();
    await screen.findByTestId("memory-diff-unified");

    const otherScope = memoryScopeFixture({ agentId: "agent-b" });

    rerender(
      <MemoryPage
        injection={memoryInjectionFixture({
          scope: otherScope,
          versions: spies.reader,
          readings: memoryReadingsFixture({
            scope: otherScope,
            history: readingsWithHistory().history,
          }),
        })}
      />,
    );

    expect(screen.queryByTestId("memory-version")).toBeNull();
  });

  it("draws the history as a plain list when the shell injected no readers", () => {
    render(<MemoryPage injection={memoryInjectionFixture({ readings: readingsWithHistory() })} />);

    expect(screen.getByTestId("memory-history-list").textContent).toContain(COMMIT.sha.slice(0, 8));
    expect(screen.queryByTestId("memory-history-commit")).toBeNull();
  });

  it("draws the sentences a host resolved, keeping the defaults for the rest", async () => {
    const spies = readerFixture({});

    render(
      <MemoryPage
        injection={memoryInjectionFixture({
          versions: spies.reader,
          versionCopy: { versionTitle: "Revision", diffTitle: "Change" },
          readings: readingsWithHistory(),
        })}
      />,
    );

    await selectCommit();

    expect(screen.getByTestId("memory-version").getAttribute("aria-label")).toBe("Revision");
    expect(screen.getByTestId("memory-diff").getAttribute("aria-label")).toBe("Change");
    // A sentence no caller replaced still comes from the module's default.
    expect(screen.getByTestId("memory-diff-layout-split").textContent).toBe("Side by side");
  });
});
