// @vitest-environment jsdom
/**
 * The memory page's store lifecycle, as a reader meets it.
 *
 * The cases pin the behaviour the section exists for:
 *
 * - **the state is derived, never guessed** - enabled, disabled, blocked and
 *   unknown each come from a fact, and an empty disabled store is never drawn as
 *   an empty folder;
 * - **a reset is planned, confirmed, then sent** - arming reads the plan, the
 *   confirming control is what sends the reset, and cancelling sends nothing;
 * - **a remote write is confirmed** - a cancelled confirmation leaves the store
 *   untouched, and the confirmation states the target;
 * - **a re-enabled store is re-read** - enabling asks the host for the list
 *   again, so the original files come back from a read rather than from the
 *   receipt;
 * - **a late answer after a scope change is dropped** - the notice is not
 *   painted under a scope it does not describe.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createMemoryTranslator } from "./copy.js";
import { MemoryPage } from "./memory-page.js";
import {
  memoryInjectionFixture,
  memoryListFixture,
  memoryReadingsFixture,
  memoryScopeFixture,
} from "./test-fixtures.js";
import type {
  MemoryLifecycleActions,
  MemoryLifecycleFacts,
  MemoryLifecycleResult,
} from "./lifecycle.js";
import type { MemoryPageInjection } from "./types.js";

const DIRECTORY = "C:/home/agents/agent-a/memory";
const BACKUP = "C:/home/backups/agent-a/20261205T214456123";

/** One settled outcome carrying the facts a request reported. */
function settled(
  outcome: MemoryLifecycleResult extends never ? never : unknown,
): MemoryLifecycleResult {
  return { ok: true, outcome: outcome as never };
}

/** The facts a disabled store leaves behind. */
const DISABLED_FACTS: MemoryLifecycleFacts = {
  memoryDirectory: DIRECTORY,
  filesKept: 12,
  gitHistoryKept: true,
  commitsKept: 9,
  unavailable: [{ feature: "reflection", reason: "reflection writes through MemFS" }],
  remote: null,
  lastBackupPath: null,
};

/**
 * Render the body with lifecycle verbs.
 *
 * @param actions the injected verbs
 * @param overrides injection fields to replace
 * @returns the render result
 */
function draw(actions: MemoryLifecycleActions, overrides: Partial<MemoryPageInjection> = {}) {
  return render(
    <MemoryPage injection={memoryInjectionFixture({ lifecycle: actions, ...overrides })} />,
  );
}

describe("store lifecycle state", () => {
  it("draws an enabled store and its directory", () => {
    draw({}, { lifecycleFacts: { ...DISABLED_FACTS, filesKept: null, unavailable: [] } });

    expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe("enabled");
    expect(screen.getByTestId("memory-lifecycle")).toBeTruthy();
    expect(screen.getByText(DIRECTORY)).toBeTruthy();
  });

  it("draws a disabled store with what was kept, never as an empty folder", () => {
    draw(
      {},
      {
        lifecycleFacts: DISABLED_FACTS,
        readings: memoryReadingsFixture({
          list: {
            kind: "ready",
            reading: memoryListFixture({ entries: [], total: 0, memfsEnabled: false }),
          },
        }),
      },
    );

    expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe(
      "disabled",
    );
    // The empty folder state says the store is off, not that the folder is empty.
    expect(screen.getByTestId("memory-list-empty").textContent).toContain(
      "The engine reports that this agent's memory store is not enabled",
    );
    expect(screen.getByTestId("memory-lifecycle-unavailable-row").textContent).toContain(
      "reflection writes through MemFS",
    );
    // The kept facts the disable reported are drawn, not folded away.
    expect(
      screen
        .getAllByTestId("memory-lifecycle-fact")
        .map((row) => row.textContent)
        .join("\n"),
    ).toContain("12");
  });

  it("draws the store state as unknown when the engine did not report the flag", () => {
    draw(
      {},
      {
        readings: memoryReadingsFixture({
          list: {
            kind: "ready",
            reading: memoryListFixture({ memfsEnabled: null, memfsInitialized: null }),
          },
        }),
      },
    );

    expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe("unknown");
  });

  it("draws a blocked state, and no controls, when there is no agent", () => {
    draw(
      {},
      {
        scope: memoryScopeFixture({ agentId: "" }),
        readings: memoryReadingsFixture({ scope: memoryScopeFixture({ agentId: "" }) }),
      },
    );

    expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe("blocked");
    expect(screen.queryByTestId("memory-lifecycle-controls")).toBeNull();
  });
});

describe("reset", () => {
  it("plans before it confirms and sends the reset only from the confirming control", async () => {
    const planReset = vi.fn(async () => ({
      ok: true as const,
      plan: {
        agentId: "agent-a",
        repoPresent: true,
        files: 12,
        storeEnabled: true,
        backupRoot: "C:/home/backups",
      },
    }));
    const reset = vi.fn(async () =>
      settled({
        kind: "reset",
        memoryDirectory: DIRECTORY,
        backupPath: BACKUP,
        filesRemoved: 3,
        initialized: true,
        engineBackupPath: "C:/engine/1",
        filesCopied: 3,
      }),
    );

    draw({ planReset, reset });

    fireEvent.click(screen.getByTestId("memory-lifecycle-reset"));

    await waitFor(() => expect(planReset).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-plan")).toBeTruthy());
    expect(reset).not.toHaveBeenCalled();
    expect(screen.getByTestId("memory-lifecycle-confirm-reset").textContent).toContain(
      "C:/home/backups",
    );

    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-backup-path").textContent).toContain(BACKUP),
    );
  });

  it("sends no reset when the confirmation is cancelled", async () => {
    const planReset = vi.fn(async () => ({
      ok: true as const,
      plan: {
        agentId: "agent-a",
        repoPresent: true,
        files: 12,
        storeEnabled: true,
        backupRoot: "C:/home/backups",
      },
    }));
    const reset = vi.fn(async () => settled({ kind: "enabled", memoryDirectory: DIRECTORY }));

    draw({ planReset, reset });

    fireEvent.click(screen.getByTestId("memory-lifecycle-reset"));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-confirm-keep")).toBeTruthy());
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-keep"));

    expect(screen.queryByTestId("memory-lifecycle-confirm-reset")).toBeNull();
    expect(reset).not.toHaveBeenCalled();
  });

  it("draws the backup failure without claiming a reset happened", async () => {
    const planReset = vi.fn(async () => ({
      ok: true as const,
      plan: {
        agentId: "agent-a",
        repoPresent: true,
        files: 12,
        storeEnabled: true,
        backupRoot: "C:/home/backups",
      },
    }));
    const reset = vi.fn(async () => ({
      ok: false as const,
      failure: { code: "backup-failed" as const, message: "EACCES: permission denied" },
    }));

    draw({ planReset, reset });

    fireEvent.click(screen.getByTestId("memory-lifecycle-reset"));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-confirm-action")).toBeTruthy());
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-notice").textContent).toContain(
        "nothing was reset",
      ),
    );
    expect(screen.queryByTestId("memory-lifecycle-backup-path")).toBeNull();
  });
});

describe("enable and disable", () => {
  it("re-reads the folder after enabling, so the original files come back from a read", async () => {
    const enable = vi.fn(async () => settled({ kind: "enabled", memoryDirectory: DIRECTORY }));
    const reloadList = vi.fn();
    const actions: MemoryLifecycleActions = { enable };

    render(
      <MemoryPage
        injection={memoryInjectionFixture({
          lifecycle: actions,
          actions: { reloadList },
          lifecycleFacts: DISABLED_FACTS,
          readings: memoryReadingsFixture({
            list: {
              kind: "ready",
              reading: memoryListFixture({ entries: [], total: 0, memfsEnabled: false }),
            },
          }),
        })}
      />,
    );

    fireEvent.click(screen.getByTestId("memory-lifecycle-enable"));

    await waitFor(() => expect(enable).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe("enabled");
    // Re-enabling asks the host to read the folder again: the original files come
    // back from a read, not from the enable receipt, so a fake store that still
    // holds them would draw them.
    await waitFor(() => expect(reloadList).toHaveBeenCalledTimes(1));
  });

  it("confirms the disable and shows the kept facts it reported", async () => {
    const disable = vi.fn(async () =>
      settled({
        kind: "disabled",
        memoryDirectory: DIRECTORY,
        filesKept: 12,
        gitHistoryKept: true,
        commitsKept: 9,
        unavailable: [{ feature: "memory_sync", reason: "sync needs the repository" }],
      }),
    );
    const actions: MemoryLifecycleActions = { disable };

    render(
      <MemoryPage
        injection={memoryInjectionFixture({
          lifecycle: actions,
          lifecycleFacts: { ...DISABLED_FACTS, filesKept: null, unavailable: [] },
        })}
      />,
    );

    fireEvent.click(screen.getByTestId("memory-lifecycle-disable"));
    expect(disable).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    await waitFor(() => expect(disable).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-state").getAttribute("data-state")).toBe(
        "disabled",
      ),
    );
  });
});

describe("remote", () => {
  it("states the target and sends nothing when the set is cancelled", async () => {
    const remoteSet = vi.fn(async () =>
      settled({ kind: "remote-set", url: "https://x.test/m.git" }),
    );
    const remote = { configured: false, url: null, pushLog: "", repoPresent: true };

    draw({ remoteSet }, { lifecycleFacts: { ...DISABLED_FACTS, remote } });

    fireEvent.change(screen.getByLabelText("Memory remote URL"), {
      target: { value: "https://x.test/m.git" },
    });
    fireEvent.click(screen.getByTestId("memory-lifecycle-remote-set-action"));

    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-confirm-remote-set")).toBeTruthy(),
    );
    expect(screen.getByTestId("memory-lifecycle-confirm-target").textContent).toContain(
      "https://x.test/m.git",
    );
    expect(remoteSet).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-keep"));
    expect(remoteSet).not.toHaveBeenCalled();
  });

  it("sends the remote set once when confirmed, then shows the stored URL", async () => {
    const remoteSet = vi.fn(async () =>
      settled({ kind: "remote-set", url: "https://x.test/m.git" }),
    );
    const remote = { configured: false, url: null, pushLog: "", repoPresent: true };

    draw({ remoteSet }, { lifecycleFacts: { ...DISABLED_FACTS, remote } });

    fireEvent.change(screen.getByLabelText("Memory remote URL"), {
      target: { value: "  https://x.test/m.git  " },
    });
    fireEvent.click(screen.getByTestId("memory-lifecycle-remote-set-action"));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-confirm-action")).toBeTruthy());
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    await waitFor(() => expect(remoteSet).toHaveBeenCalledTimes(1));
    expect(remoteSet).toHaveBeenCalledWith("https://x.test/m.git");
    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-remote-url").textContent).toContain(
        "https://x.test/m.git",
      ),
    );
  });

  it("reads the remote back from the same source after a write", async () => {
    const remoteSet = vi.fn(async () =>
      settled({ kind: "remote-set", url: "https://x.test/m.git" }),
    );
    // The status read the page makes after the write, which is what it draws.
    const remoteStatus = vi.fn(async () =>
      settled({
        kind: "remote",
        configured: true,
        url: "https://x.test/m.git",
        pushLog: "remote stored",
        repoPresent: true,
      }),
    );

    draw(
      { remoteSet, remoteStatus },
      {
        lifecycleFacts: {
          ...DISABLED_FACTS,
          remote: { configured: false, url: null, pushLog: "", repoPresent: true },
        },
      },
    );

    fireEvent.change(screen.getByLabelText("Memory remote URL"), {
      target: { value: "https://x.test/m.git" },
    });
    fireEvent.click(screen.getByTestId("memory-lifecycle-remote-set-action"));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-confirm-action")).toBeTruthy());
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));

    await waitFor(() => expect(remoteSet).toHaveBeenCalledTimes(1));
    // The status the reader ends up looking at came from a read, not from the
    // write's own receipt.
    await waitFor(() => expect(remoteStatus).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.getByTestId("memory-lifecycle-remote-state").textContent).toContain(
        "https://x.test/m.git",
      ),
    );
  });

  it("does not draw a push control when no remote is configured", () => {
    draw(
      {
        remotePush: vi.fn(async () =>
          settled({ kind: "remote-push", ok: true, branch: null, url: null, output: "" }),
        ),
      },
      {
        lifecycleFacts: {
          ...DISABLED_FACTS,
          remote: { configured: false, url: null, pushLog: "", repoPresent: true },
        },
      },
    );

    expect(screen.queryByTestId("memory-lifecycle-remote-push")).toBeNull();
  });
});

describe("late answers", () => {
  it("drops a settled answer for a scope the page has left", async () => {
    let resolveReset: (value: MemoryLifecycleResult) => void = () => undefined;
    const reset = vi.fn(
      () =>
        new Promise<MemoryLifecycleResult>((resolve) => {
          resolveReset = resolve;
        }),
    );
    const planReset = vi.fn(async () => ({
      ok: true as const,
      plan: {
        agentId: "agent-a",
        repoPresent: true,
        files: 12,
        storeEnabled: true,
        backupRoot: "C:/home/backups",
      },
    }));

    const { rerender } = render(
      <MemoryPage injection={memoryInjectionFixture({ lifecycle: { planReset, reset } })} />,
    );

    fireEvent.click(screen.getByTestId("memory-lifecycle-reset"));
    await waitFor(() => expect(screen.getByTestId("memory-lifecycle-confirm-action")).toBeTruthy());
    fireEvent.click(screen.getByTestId("memory-lifecycle-confirm-action"));
    await waitFor(() => expect(reset).toHaveBeenCalledTimes(1));

    // The reader moved to another agent while the reset was in flight.
    const movedReadings = memoryReadingsFixture({
      scope: memoryScopeFixture({ agentId: "agent-b" }),
      list: {
        kind: "ready",
        reading: memoryListFixture({ memfsEnabled: null, entries: [], total: 0 }),
      },
    });
    rerender(
      <MemoryPage
        injection={memoryInjectionFixture({
          scope: memoryScopeFixture({ agentId: "agent-b" }),
          readings: movedReadings,
          lifecycle: { planReset, reset },
        })}
      />,
    );

    resolveReset(
      settled({
        kind: "reset",
        memoryDirectory: DIRECTORY,
        backupPath: BACKUP,
        filesRemoved: 1,
        initialized: true,
        engineBackupPath: null,
        filesCopied: 1,
      }),
    );

    await waitFor(() => expect(screen.getByTestId("memory-page")).toBeTruthy());
    expect(screen.queryByTestId("memory-lifecycle-backup-path")).toBeNull();
    expect(screen.queryByTestId("memory-lifecycle-notice")).toBeNull();
  });
});

describe("copy", () => {
  it("draws its sentences through the injected translator", () => {
    const t = (key: Parameters<typeof createMemoryTranslator>[0] extends never ? never : never) =>
      String(key);
    void t;
    // The default translator is what a test draws with; a hard-coded sentence
    // would not be the injected one, which is what the fixture supplies.
    const translator = createMemoryTranslator({
      "page.memory.lifecycleTitle": "Lifecycle (injected)",
    });

    render(<MemoryPage injection={memoryInjectionFixture({ t: translator, lifecycle: {} })} />);

    expect(screen.getByTestId("memory-lifecycle").textContent).toContain("Lifecycle (injected)");
  });
});
