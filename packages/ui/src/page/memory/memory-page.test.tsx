// @vitest-environment jsdom
/**
 * The memory page body as a reader meets it.
 *
 * The four states, the read, the history, the truncation warning, both
 * dangerous actions behind their confirmation, and the three scope events that
 * must not leave another scope's files on screen. The copy assertions use the
 * injected translator, so a hard-coded sentence would fail rather than pass in
 * English.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { createMemoryTranslator } from "./copy.js";
import { MemoryPage } from "./memory-page.js";
import {
  memoryCommitFixture,
  memoryEntryFixture,
  memoryFileFixture,
  memoryGraphFixture,
  memoryInjectionFixture,
  memoryListFixture,
  memoryListWithGraphFixture,
  memoryReadingsFixture,
  memoryScopeFixture,
} from "./test-fixtures.js";
import type { MemoryAck, MemoryPageInjection, MemoryWriteActions } from "./types.js";

/** A successful write ack. */
const ACCEPTED: MemoryAck = {
  ok: true,
  committed: true,
  commitSha: "0123456789abcdef0123456789abcdef01234567",
};

/**
 * Render the body.
 *
 * @param injection the host injection
 * @returns the render result
 */
function draw(injection: MemoryPageInjection) {
  return render(<MemoryPage injection={injection} />);
}

/**
 * Two write verbs a test controls.
 *
 * @param ack what both verbs answer
 * @returns the verbs and their spies
 */
function writeSpies(ack: MemoryAck = ACCEPTED): {
  readonly writes: MemoryWriteActions;
  readonly saveFile: ReturnType<typeof vi.fn>;
  readonly deleteFile: ReturnType<typeof vi.fn>;
} {
  const saveFile = vi.fn(async (input: { readonly path: string; readonly content: string }) => {
    void input;
    return ack;
  });
  const deleteFile = vi.fn(async (input: { readonly path: string }) => {
    void input;
    return ack;
  });

  return { writes: { saveFile, deleteFile }, saveFile, deleteFile };
}

describe("memory page", () => {
  it("draws inside the surface that owns the single scroll axis", () => {
    const { container } = draw(memoryInjectionFixture());

    expect(container.querySelector(".hz-surface")?.getAttribute("data-scroll")).toBe("surface");
    expect(
      container.querySelector(".hz-surface__body")?.classList.contains("hz-surface__body--scroll"),
    ).toBe(true);
  });

  it("lists the folder and opens the row the reader chose", async () => {
    const openFile = vi.fn();
    const injection = memoryInjectionFixture({
      actions: { openFile },
      readings: memoryReadingsFixture({
        list: {
          kind: "ready",
          reading: memoryListFixture({
            entries: [
              memoryEntryFixture({ path: "notes/today.md" }),
              memoryEntryFixture({ path: "notes/other.md" }),
            ],
            total: 2,
          }),
        },
        file: { kind: "ready", file: memoryFileFixture({ path: "notes/other.md" }) },
      }),
    });

    draw(injection);

    const rows = screen.getAllByTestId("memory-file-row");

    expect(rows).toHaveLength(2);
    expect(rows[1]?.getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(rows[0] as HTMLElement);

    expect(openFile).toHaveBeenCalledWith("notes/today.md");
  });

  it("draws an empty folder as empty", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          list: { kind: "ready", reading: memoryListFixture({ entries: [], total: 0 }) },
        }),
      }),
    );

    expect(screen.getByTestId("memory-list-empty")).toBeTruthy();
    expect(screen.getByText("No memory files")).toBeTruthy();
  });

  it("draws the graph above the folder, naming the agent it belongs to", () => {
    const graph = memoryGraphFixture({ links: [{ from: "notes/today.md", to: "notes/plan.md" }] });

    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          list: { kind: "ready", reading: memoryListWithGraphFixture(graph) },
        }),
      }),
    );

    const section = screen.getByTestId("memory-graph");

    expect(section.getAttribute("data-agent")).toBe(memoryScopeFixture().agentId);
    expect(screen.getByTestId("memory-graph-drawing").getAttribute("data-links")).toBe("1");
    // Above the folder: a reader who opened the page for the graph does not have
    // to scroll past a full-height file column to find it.
    const layout = screen.getByTestId("memory-layout");
    expect(section.compareDocumentPosition(layout) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws no graph for a pane with no agent, and none for a dropped link", () => {
    draw(memoryInjectionFixture({ scope: memoryScopeFixture({ agentId: "" }) }));
    expect(screen.queryByTestId("memory-graph")).toBeNull();

    draw(memoryInjectionFixture({ link: { status: "disconnected", reason: "the link is gone" } }));
    expect(screen.queryByTestId("memory-graph")).toBeNull();
  });

  it("names a memory store the engine reports as off rather than as empty", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          list: {
            kind: "ready",
            reading: memoryListFixture({
              entries: [],
              memfsEnabled: false,
              memfsInitialized: null,
            }),
          },
        }),
      }),
    );

    expect(screen.getByTestId("memory-list-empty").textContent).toContain("memory store is off");
  });

  it("draws the engine's list failure and retries it", async () => {
    const reloadList = vi.fn();

    draw(
      memoryInjectionFixture({
        actions: { reloadList },
        readings: memoryReadingsFixture({
          list: {
            kind: "error",
            failure: { kind: "transport", message: "the engine is not connected" },
          },
        }),
      }),
    );

    expect(screen.getByTestId("memory-list-error").textContent).toContain(
      "the engine is not connected",
    );

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(reloadList).toHaveBeenCalledTimes(1);
  });

  it("marks a streamed list that has not finished as partial", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          list: {
            kind: "ready",
            reading: memoryListFixture({ done: false, total: 3, entries: [memoryEntryFixture()] }),
          },
        }),
      }),
    );

    expect(screen.getByTestId("memory-list-partial")).toBeTruthy();
    expect(screen.getByTestId("memory-list-total").textContent).toContain("3");
  });

  it("asks for an agent instead of reading without a scope", () => {
    const scope = memoryScopeFixture({ agentId: "" });

    draw(
      memoryInjectionFixture({
        scope,
        readings: memoryReadingsFixture({ scope }),
      }),
    );

    expect(screen.getByTestId("memory-no-agent")).toBeTruthy();
    expect(screen.queryByTestId("memory-layout")).toBeNull();
  });

  it("prompts before a file is chosen and shows a loading read", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: { kind: "idle" },
          history: { kind: "idle" },
        }),
      }),
    );

    expect(screen.getByTestId("memory-file-prompt")).toBeTruthy();
    expect(screen.queryByTestId("memory-history")).toBeNull();
  });

  it("shows a read that is still in flight", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: { kind: "loading", path: "notes/today.md" },
          history: { kind: "idle" },
        }),
      }),
    );

    expect(screen.getByTestId("memory-file-loading")).toBeTruthy();
    // The history belongs to a file that is not open yet, so no history section
    // is drawn while the read runs.
    expect(screen.queryByTestId("memory-history")).toBeNull();
  });

  it("shows a history read in flight once the file is open", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: { kind: "loading", path: "notes/today.md" },
        }),
      }),
    );

    expect(screen.getByTestId("memory-history-loading")).toBeTruthy();
  });

  it("draws a read that returned no content as missing, not as empty", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: { kind: "missing", path: "notes/gone.md" },
          history: { kind: "empty", path: "notes/gone.md", truncated: false },
        }),
      }),
    );

    const missing = screen.getByTestId("memory-file-missing");

    expect(missing.textContent).toContain("no content");
    expect(missing.textContent).toContain("notes/gone.md");
    expect(screen.queryByTestId("memory-file-empty")).toBeNull();
  });

  it("relays a permission refusal with the engine's own sentence", async () => {
    const reloadFile = vi.fn();

    draw(
      memoryInjectionFixture({
        actions: { reloadFile },
        readings: memoryReadingsFixture({
          file: {
            kind: "error",
            failure: { kind: "permission-denied", message: "policy denied this path" },
          },
        }),
      }),
    );

    const error = screen.getByTestId("memory-file-error");

    expect(error.textContent).toContain("refused access");
    expect(error.textContent).toContain("policy denied this path");

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(reloadFile).toHaveBeenCalledTimes(1);
  });

  it("draws the file's history with the engine's short sha", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: {
            kind: "ready",
            path: "notes/today.md",
            commits: [memoryCommitFixture()],
            truncated: false,
          },
        }),
      }),
    );

    expect(screen.getByTestId("memory-file-content").textContent).toContain("A note kept");
    expect(screen.getByTestId("memory-history-list").textContent).toContain("01234567");
    expect(screen.getByTestId("memory-history-list").textContent).toContain("agent-a");
  });

  it("marks a file history the engine cut short before its oldest commit", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: {
            kind: "ready",
            path: "notes/today.md",
            commits: [memoryCommitFixture()],
            truncated: true,
          },
        }),
      }),
    );

    const notice = screen.getByTestId("memory-history-truncated");

    expect(notice.textContent).toContain("Only part of the file history is shown");
    expect(notice.textContent).toContain("older commits");
    // The rows the notice describes are still drawn, unchanged.
    expect(screen.getByTestId("memory-history-list").textContent).toContain("01234567");
  });

  it("marks a truncated history that returned no commit at all", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: { kind: "empty", path: "notes/today.md", truncated: true },
        }),
      }),
    );

    expect(screen.getByTestId("memory-history-truncated")).toBeTruthy();
    expect(screen.getByTestId("memory-history-empty")).toBeTruthy();
  });

  it("draws no history notice when the answered read reported no truncation", () => {
    draw(memoryInjectionFixture());

    expect(screen.getByTestId("memory-history-empty")).toBeTruthy();
    expect(screen.queryByTestId("memory-history-truncated")).toBeNull();
  });

  it("draws no history notice while the read is in flight or failed", () => {
    const loading = draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: { kind: "loading", path: "notes/today.md" },
        }),
      }),
    );

    expect(screen.getByTestId("memory-history-loading")).toBeTruthy();
    expect(screen.queryByTestId("memory-history-truncated")).toBeNull();

    loading.unmount();

    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          history: { kind: "error", failure: { kind: "transport", message: "" } },
        }),
      }),
    );

    expect(screen.getByTestId("memory-history-error")).toBeTruthy();
    expect(screen.queryByTestId("memory-history-truncated")).toBeNull();
  });

  it("marks a read the host capped before the end of the file", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: {
            kind: "ready",
            file: memoryFileFixture({
              content: "only the first part",
              truncated: true,
              returnedChars: 18,
              sizeBytes: 4096,
            }),
          },
        }),
      }),
    );

    const warning = screen.getByTestId("memory-file-truncated");

    expect(warning.textContent).toContain("Only part of this file is shown");
    expect(warning.textContent).toContain("Characters shown");
    expect(warning.textContent).toContain("18");
  });

  it("does not draw binary content as text", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: {
            kind: "ready",
            file: memoryFileFixture({ encoding: "base64", content: "aGVsbG8=" }),
          },
        }),
      }),
    );

    expect(screen.getByTestId("memory-file-binary")).toBeTruthy();
    expect(screen.queryByTestId("memory-file-content")).toBeNull();
  });

  it("draws an empty file as empty", () => {
    draw(
      memoryInjectionFixture({
        readings: memoryReadingsFixture({
          file: { kind: "ready", file: memoryFileFixture({ content: "", sizeBytes: 0 }) },
        }),
      }),
    );

    expect(screen.getByTestId("memory-file-empty")).toBeTruthy();
  });

  it("clears the previous home's readings and names the reason", () => {
    const first = memoryInjectionFixture();
    const { rerender } = draw(first);

    expect(screen.getByTestId("memory-file-content")).toBeTruthy();

    const movedScope = { ...first.scope, homeId: "home-b" };

    rerender(<MemoryPage injection={{ ...first, scope: movedScope }} />);

    expect(screen.getByTestId("memory-cleared").textContent).toContain("The home changed");
    expect(screen.queryByTestId("memory-file-content")).toBeNull();
    expect(screen.queryByTestId("memory-list")).toBeNull();

    // The host finishes the read for the new home; the page draws again.
    rerender(
      <MemoryPage
        injection={{
          ...first,
          scope: movedScope,
          readings: memoryReadingsFixture({ scope: movedScope }),
        }}
      />,
    );

    expect(screen.getByTestId("memory-file-content")).toBeTruthy();
    expect(screen.queryByTestId("memory-cleared")).toBeNull();
  });

  it("clears readings read over a connection the page no longer holds", () => {
    const first = memoryInjectionFixture();
    const { rerender } = draw(first);

    rerender(<MemoryPage injection={{ ...first, scope: { ...first.scope, generation: 2 } }} />);

    expect(screen.getByTestId("memory-cleared").textContent).toContain(
      "The connection was re-established",
    );
  });

  it("clears stale files when the link drops and relays the engine's reason", () => {
    const first = memoryInjectionFixture();
    const { rerender } = draw(first);

    rerender(
      <MemoryPage
        injection={{ ...first, link: { status: "disconnected", reason: "socket closed" } }}
      />,
    );

    const disconnected = screen.getByTestId("memory-disconnected");

    expect(disconnected.textContent).toContain("connection to the engine was lost");
    expect(disconnected.textContent).toContain("socket closed");
    expect(screen.queryByTestId("memory-file-content")).toBeNull();
  });

  it("is read-only when the host injected no write verbs", () => {
    draw(memoryInjectionFixture());

    expect(screen.getByTestId("memory-readonly")).toBeTruthy();
    expect(screen.getByTestId("memory-file-content")).toBeTruthy();
    expect(screen.queryByTestId("memory-file-editor")).toBeNull();
    expect(screen.queryByTestId("memory-write")).toBeNull();
  });

  it("edits a draft and confirms the write before it is sent", async () => {
    const { writes, saveFile } = writeSpies();
    const reloadFile = vi.fn();

    draw(memoryInjectionFixture({ writes, actions: { reloadFile } }));

    const editor = screen.getByTestId("memory-file-editor");

    expect((screen.getByTestId("memory-save") as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(editor, { target: { value: "edited by the reader" } });

    expect((screen.getByTestId("memory-save") as HTMLButtonElement).disabled).toBe(false);

    await userEvent.click(screen.getByTestId("memory-save"));

    expect(screen.getByTestId("memory-confirm-write")).toBeTruthy();
    expect(saveFile).not.toHaveBeenCalled();
    // The action's own control is gone while the confirmation is open, so it
    // cannot be armed a second time.
    expect(screen.queryByTestId("memory-save")).toBeNull();

    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await waitFor(() => {
      expect(saveFile).toHaveBeenCalledTimes(1);
    });

    expect(saveFile).toHaveBeenCalledWith({
      path: memoryFileFixture().path,
      content: "edited by the reader",
    });
    expect(reloadFile).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("memory-notice-success").textContent).toContain("accepted the write");
    expect(screen.getByTestId("memory-notice-success").textContent).toContain("01234567");
  });

  it("deletes only after the second confirmation and cannot be replayed", async () => {
    const { writes, deleteFile } = writeSpies();

    draw(memoryInjectionFixture({ writes }));

    await userEvent.click(screen.getByTestId("memory-delete"));

    const confirm = screen.getByTestId("memory-confirm-delete");

    expect(confirm.textContent).toContain("Delete this memory file?");
    expect(confirm.textContent).toContain("notes/today.md");
    expect(deleteFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId("memory-delete")).toBeNull();

    const action = screen.getByTestId("memory-confirm-action");

    // Two clicks in one tick: the synchronous guard is what makes the second
    // one not a second deletion.
    fireEvent.click(action);
    fireEvent.click(action);

    await waitFor(() => {
      expect(deleteFile).toHaveBeenCalledTimes(1);
    });

    expect(deleteFile).toHaveBeenCalledWith({ path: memoryFileFixture().path });
  });

  it("keeps the file and sends nothing when the confirmation is cancelled", async () => {
    const { writes, deleteFile } = writeSpies();

    draw(memoryInjectionFixture({ writes }));

    await userEvent.click(screen.getByTestId("memory-delete"));
    await userEvent.click(screen.getByTestId("memory-confirm-keep"));

    expect(screen.queryByTestId("memory-confirm-delete")).toBeNull();
    expect(screen.getByTestId("memory-delete")).toBeTruthy();
    expect(deleteFile).not.toHaveBeenCalled();
  });

  it("draws the engine's refusal after a write instead of a success", async () => {
    const { writes } = writeSpies({
      ok: false,
      failure: { kind: "permission-denied", message: "the memory store is locked" },
    });

    draw(memoryInjectionFixture({ writes }));

    await userEvent.click(screen.getByTestId("memory-delete"));
    await userEvent.click(screen.getByTestId("memory-confirm-action"));

    await waitFor(() => {
      expect(screen.getByTestId("memory-notice-error")).toBeTruthy();
    });

    expect(screen.getByTestId("memory-notice-error").textContent).toContain(
      "the memory store is locked",
    );
    expect(screen.queryByTestId("memory-notice-success")).toBeNull();
  });

  it("draws the copy the host injected", () => {
    draw(
      memoryInjectionFixture({
        t: createMemoryTranslator({ "page.memory.filesTitle": "Memoria" }),
      }),
    );

    expect(screen.getByRole("heading", { name: "Memoria" })).toBeTruthy();
  });

  it("disables the refresh control when nothing may be drawn", () => {
    const first = memoryInjectionFixture({ actions: { reloadList: vi.fn() } });
    draw({ ...first, link: { status: "disconnected", reason: null } });

    expect((screen.getByTestId("memory-refresh") as HTMLButtonElement).disabled).toBe(true);
  });
});
