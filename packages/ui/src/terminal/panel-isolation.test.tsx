// @vitest-environment jsdom
/**
 * The panel's isolation and process lifecycle.
 *
 * The cases here are the ones the shared feed and the engine's own coalescing rule make
 * necessary: one feed carries every open terminal, so a phase change has to be
 * addressed; the engine drops a kill for a session it spawned less than two
 * seconds ago, so a close inside that window needs a second ask; and a kill is
 * owed by an unmount, which a re-mount must be able to withdraw without
 * withdrawing another engine's.
 *
 * What is under test is the wiring between the harness' bus and the real
 * reducer, and between a close and the command seam -- not the panel's markup,
 * which its own file covers.
 */

import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TerminalSignal } from "./state.js";
import type { TerminalFeed, TerminalFrameSource } from "./feed.js";
import { connectTerminalFeed } from "./feed.js";
import type { TerminalLifecycleEvent } from "./frames.js";
import { killRetryDelayMs } from "./panel-lifecycle.js";
import {
  installPanelTestEnvironment,
  kills,
  phaseIn,
  renderPanel,
  resetPanelTestEnvironment,
  settle,
  startOnFeed,
  type Harness,
} from "./panel-test-harness.js";

beforeEach(installPanelTestEnvironment);

afterEach(() => {
  cleanup();
  resetPanelTestEnvironment();
});

describe("TerminalPanel: closing the tab recycles the process", () => {
  it("kills the shell when the panel is removed by its tab closing", async () => {
    const harness = renderPanel();

    harness.run();
    harness.unmount();
    await settle();

    expect(kills(harness.commands)).toHaveLength(1);
    expect(kills(harness.commands)[0]?.args).toEqual({ terminalId: "t-1" });
  });

  it("withdraws the kill when the same panel mounts again in the same commit", async () => {
    // This is the development double-mount, and a dock re-parenting a panel: the
    // component unmounts and mounts again with the same terminal id, and ending
    // the session there would end the one the user had just asked for.
    const first = renderPanel();

    first.unmount();
    const second = renderPanel();
    await settle();

    expect(document.querySelector(".ui-terminal")).not.toBeNull();
    expect(kills(first.commands)).toHaveLength(0);
    expect(kills(second.commands)).toHaveLength(0);
  });

  it("keeps one engine's owed kill when a panel of another engine re-mounts with the same terminal id", async () => {
    // Two homes can carry the same tab id. Keying the owed kill by the id alone
    // would let the second engine's mount withdraw the first engine's kill, and
    // the first engine's shell would keep running with no tab able to reach it.
    const bus: ((signal: TerminalSignal) => void)[] = [];
    const first = renderPanel({ engineScope: () => "engine-a" }, bus);

    first.unmount();

    const second = renderPanel({ engineScope: () => "engine-b" }, bus);

    await settle();

    expect(kills(first.commands)).toHaveLength(1);
    expect(kills(second.commands)).toHaveLength(0);
  });

  it("runs both owed kills when two engines' panels with the same terminal id unmount", async () => {
    // The other half of the composite key: a single-entry map would overwrite the
    // first engine's entry with the second's, and one of the two shells would be
    // left running.
    const bus: ((signal: TerminalSignal) => void)[] = [];
    const first = renderPanel({ engineScope: () => "engine-a" }, bus);
    const second = renderPanel({ engineScope: () => "engine-b" }, bus);

    first.unmount();
    second.unmount();
    await settle();

    expect(kills(first.commands)).toHaveLength(1);
    expect(kills(second.commands)).toHaveLength(1);
  });

  it("keeps every session alive when a layout rebuild replaces the whole grid in one turn", async () => {
    // The frame applies a layout document by calling `fromJSON`, which drops every
    // panel and mounts its replacement synchronously. Each discarded panel owes a
    // kill, and each replacement withdraws the one for its own terminal id+engine;
    // without that, reopening a window would end every shell it shows. The withdraw
    // is keyed, so the two terminals must not withdraw each other's kill either.
    const bus: ((signal: TerminalSignal) => void)[] = [];
    const first = renderPanel({ terminalId: "t-a" }, bus);
    const second = renderPanel({ terminalId: "t-b" }, bus);

    startOnFeed(first, bus, "t-a", 111);
    startOnFeed(second, bus, "t-b", 222);

    // `fromJSON` in one turn: both old panels go, both new panels arrive.
    first.unmount();
    second.unmount();
    const rebuiltA = renderPanel({ terminalId: "t-a" }, bus);
    const rebuiltB = renderPanel({ terminalId: "t-b" }, bus);

    await settle();

    expect(kills(first.commands)).toHaveLength(0);
    expect(kills(second.commands)).toHaveLength(0);
    expect(kills(rebuiltA.commands)).toHaveLength(0);
    expect(kills(rebuiltB.commands)).toHaveLength(0);
    expect(phaseIn(rebuiltA.container)).toBe("idle");
    expect(phaseIn(rebuiltB.container)).toBe("idle");
  });

  it("asks again after the engine's spawn window when the tab closes right after it opened", async () => {
    // The engine drops a kill for a session it spawned less than two seconds ago,
    // so one ask is not enough: a tab closed immediately would leak its shell.
    const harness = renderPanel();

    harness.run();

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });

    try {
      harness.unmount();

      await act(async () => {
        vi.advanceTimersByTime(100);
      });

      expect(kills(harness.commands)).toHaveLength(1);

      await act(async () => {
        vi.advanceTimersByTime(3000);
      });

      expect(kills(harness.commands)).toHaveLength(2);
      expect(kills(harness.commands)[1]?.args).toEqual({ terminalId: "t-1" });
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("the engine's spawn window", () => {
  it("asks once, immediately, for a session older than the window: the first kill is accepted", () => {
    expect(killRetryDelayMs(4000)).toBeNull();
  });

  it("asks again after the window ends, for a session spawned inside it", () => {
    // 2000 ms of guard plus the margin, measured from the session's age.
    expect(killRetryDelayMs(0)).toBe(2250);
    expect(killRetryDelayMs(1500)).toBe(750);
  });

  it("treats the exact end of the window as old, because the engine's test is strictly less than two seconds", () => {
    expect(killRetryDelayMs(2000)).toBeNull();
  });

  it("does not retry when this panel never saw the session start, because a restored panel's session is not the young one", () => {
    expect(killRetryDelayMs(null)).toBeNull();
  });
});

describe("TerminalPanel: two terminals on one feed", () => {
  it("does not move one terminal's phase when a sibling exits, and does not borrow its code", () => {
    // The feed delivers every panel's frames to every panel. Before the id was
    // carried, B's exit put A into `exited` with B's code; a reader then saw a
    // live session reported as finished, and A's next open would start a second
    // shell for a terminal that was still running.
    const bus: ((signal: TerminalSignal) => void)[] = [];
    const a = renderPanel({ terminalId: "t-a" }, bus);
    const b = renderPanel({ terminalId: "t-b" }, bus);

    startOnFeed(a, bus, "t-a", 111);
    startOnFeed(b, bus, "t-b", 222);

    act(() => {
      for (const listener of [...bus]) {
        listener({ kind: "exited", terminalId: "t-b", exitCode: 7, error: null });
      }
    });

    expect(phaseIn(a.container)).toBe("running");
    expect(phaseIn(b.container)).toBe("exited");
    expect(within(b.container).getByText(/exited with code 7/i)).toBeDefined();
    expect(a.container.textContent).not.toMatch(/exited with code/i);

    // A ends on its own, later and with its own code: neither B's end nor B's
    // code may follow it. The reopen that A's exit offers must name A's terminal,
    // or it would ask the engine for B's session.
    act(() => {
      for (const listener of [...bus]) {
        listener({ kind: "exited", terminalId: "t-a", exitCode: 0, error: null });
      }
    });

    expect(phaseIn(a.container)).toBe("exited");
    expect(within(a.container).getByText(/exited with code 0/i)).toBeDefined();

    fireEvent.click(within(a.container).getByRole("button", { name: /reopen|start/i }));

    expect(a.commands.find((command) => command.name === "terminal.spawn")?.args).toMatchObject({
      terminalId: "t-a",
    });
  });

  it("does not kill A's live shell when A's tab is reopened after B exited", () => {
    // A never ended, so closing and reopening A's tab must not send a kill for a
    // process that is still alive: the deferred close is withdrawn by the
    // re-mount, and the sibling's exit did not make A think its own session ended.
    const bus: ((signal: TerminalSignal) => void)[] = [];
    const a = renderPanel({ terminalId: "t-a" }, bus);
    const b = renderPanel({ terminalId: "t-b" }, bus);

    startOnFeed(a, bus, "t-a", 111);
    startOnFeed(b, bus, "t-b", 222);

    act(() => {
      for (const listener of [...bus]) {
        listener({ kind: "exited", terminalId: "t-b", exitCode: 7, error: null });
      }
    });

    a.unmount();
    const reopened = renderPanel({ terminalId: "t-a" }, bus);

    return settle().then(() => {
      expect(kills(a.commands)).toHaveLength(0);
      expect(kills(reopened.commands)).toHaveLength(0);
    });
  });
});

describe("TerminalPanel: the engine leaving and coming back", () => {
  /**
   * A panel wired to the real feed over a source whose lifecycle the test drives.
   *
   * This is the shipped shape: the desktop adapter reads the engine-ready store
   * and reports it as a lifecycle event, and `connectTerminalFeed` turns that into
   * the same `engine` signal a frame becomes.
   *
   * @returns the panel, its feed, and a reporter for the bridge's lifecycle
   */
  function lifecyclePanel(): {
    readonly harness: Harness;
    readonly feed: () => TerminalFeed;
    readonly report: (event: TerminalLifecycleEvent) => void;
  } {
    let feed: TerminalFeed | null = null;
    let lifecycle: ((event: TerminalLifecycleEvent) => void) | null = null;

    const source: TerminalFrameSource = {
      subscribe: () => () => undefined,
      subscribeLifecycle: (listener) => {
        lifecycle = listener;

        return () => {
          lifecycle = null;
        };
      },
    };

    const harness = renderPanel({
      subscribe: (receive) => {
        const connected = connectTerminalFeed(source, { receive });
        feed = connected.feed;

        return connected.dispose;
      },
    });

    return {
      harness,
      feed(): TerminalFeed {
        if (feed === null) throw new Error("the panel never subscribed to the feed");

        return feed;
      },
      report(event: TerminalLifecycleEvent): void {
        act(() => {
          lifecycle?.(event);
        });
      },
    };
  }

  it("shows the disconnected phase and its sentence when the connection goes, and offers a reopen when it returns", () => {
    const { harness, feed, report } = lifecyclePanel();

    fireEvent.click(within(harness.container).getByRole("button", { name: /reopen|start/i }));
    act(() => {
      feed().accept({ t: "terminal_spawned", body: { terminal_id: "t-1", pid: 4242 } });
    });

    expect(phaseIn(harness.container)).toBe("running");

    harness.setEngineReady(false);
    report({ kind: "unavailable" });

    expect(phaseIn(harness.container)).toBe("disconnected");
    expect(
      within(harness.container).getByText(/the engine disconnected and ended this shell/i),
    ).toBeDefined();

    harness.setEngineReady(true);
    report({ kind: "ready" });

    expect(phaseIn(harness.container)).toBe("idle");
    expect(
      within(harness.container).getByText(/connection restored; reopen to start a new session/i),
    ).toBeDefined();

    fireEvent.click(within(harness.container).getByRole("button", { name: /reopen|start/i }));

    expect(harness.commands.find((command) => command.name === "terminal.spawn")?.args).toEqual({
      terminalId: "t-1",
      cols: 80,
      rows: 24,
    });
  });
});
