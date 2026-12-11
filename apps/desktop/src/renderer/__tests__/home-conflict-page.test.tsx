/**
 * The conflict screen: the sentence the user reads, the holder facts, the
 * directory in use, and the answers the product promises -- including the second
 * confirmation a takeover requires and the refusal when no engine can be stopped.
 *
 * The screen is asserted on its own rather than through the runtime page because
 * the point of it is that it is *not* that page: no retry, no engine folder
 * picker, no bundled-engine fallback. Those would all be answers to a different
 * question.
 *
 * The taken-over state is covered here too: it is the other end of a takeover and
 * must read as a lost connection, not as a crash, with reconnect and a directory
 * change as its answers.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

import { LocaleProvider } from "@haruyuki/ui";

import { HomeConflictPage, type HomeConflictHolder } from "../home-conflict-page.js";

const STARTED_AT = Date.UTC(2026, 0, 2, 3, 4, 5);
const HEARTBEAT_AT = STARTED_AT + 30_000;

function withProvider(node: ReactElement): ReactElement {
  return <LocaleProvider locale="en">{node}</LocaleProvider>;
}

/** The holder facts under test; every field can be replaced per case. */
function holderOf(overrides: Partial<HomeConflictHolder> = {}): HomeConflictHolder {
  return {
    shell: "vscode",
    hostPid: 1200,
    enginePid: 4300,
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    stale: true,
    ...overrides,
  };
}

/** The same facts with the engine pid absent rather than named. */
function holderWithoutEngine(): HomeConflictHolder {
  return {
    shell: "vscode",
    hostPid: 1200,
    startedAt: STARTED_AT,
    heartbeatAt: HEARTBEAT_AT,
    stale: false,
  };
}

describe("HomeConflictPage", () => {
  it("names the cause and the directory another process owns", () => {
    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/Users/x/AppData/Roaming/Haruyuki/engine-home"
          onChoose={vi.fn()}
          onQuit={vi.fn()}
        />,
      ),
    );

    expect(screen.getByText("This directory is already in use by another Haruyuki.")).toBeTruthy();
    expect(screen.getByText(/engine-home/)).toBeTruthy();
  });

  it("offers choosing another directory and quitting when no holder was read", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const onQuit = vi.fn();

    render(
      withProvider(<HomeConflictPage homeDir="C:/home" onChoose={onChoose} onQuit={onQuit} />),
    );

    const buttons = screen.getAllByRole("button").map((button) => button.textContent);

    expect(buttons).toEqual(["Choose another directory", "Quit"]);

    await user.click(screen.getByRole("button", { name: "Choose another directory" }));
    await user.click(screen.getByRole("button", { name: "Quit" }));

    expect(onChoose).toHaveBeenCalledOnce();
    expect(onQuit).toHaveBeenCalledOnce();
  });

  it("still renders without a directory, rather than showing a blank field", () => {
    render(withProvider(<HomeConflictPage onChoose={vi.fn()} onQuit={vi.fn()} />));

    expect(screen.getByText("This directory is already in use by another Haruyuki.")).toBeTruthy();
    expect(screen.getAllByRole("button")).toHaveLength(2);
  });
});

describe("HomeConflictPage holder facts", () => {
  it("shows the shell, both processes, the start time and the last beat", () => {
    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf()}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={vi.fn()}
        />,
      ),
    );

    expect(screen.getByText("Haruyuki for VS Code")).toBeTruthy();
    expect(screen.getByText("1200")).toBeTruthy();
    expect(screen.getByText("4300")).toBeTruthy();
    expect(screen.getByText(new Date(STARTED_AT).toISOString())).toBeTruthy();
    expect(screen.getByText(new Date(HEARTBEAT_AT).toISOString())).toBeTruthy();
    expect(screen.getByTestId("home-conflict-stale").textContent).toContain("stopped responding");
  });

  it("explains what a takeover would interrupt", () => {
    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf()}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={vi.fn()}
        />,
      ),
    );

    const impact = screen.getByTestId("home-conflict-impact").textContent ?? "";

    expect(impact).toContain("loses its connection to the engine");
    expect(impact).toContain("Unsaved input");
    expect(impact).toContain("interrupted");
  });

  it("requires a second confirmation before reporting the takeover", async () => {
    const user = userEvent.setup();
    const onTakeOver = vi.fn();

    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf()}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={onTakeOver}
        />,
      ),
    );

    await user.click(screen.getByRole("button", { name: "Take over" }));

    expect(screen.getByTestId("home-conflict-confirm")).toBeTruthy();
    expect(screen.getByText("This stops engine process 4300.")).toBeTruthy();
    expect(onTakeOver).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Stop the engine and take over" }));

    expect(onTakeOver).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("home-conflict-confirm")).toBeNull();
  });

  it("backs out of the confirmation without taking over", async () => {
    const user = userEvent.setup();
    const onTakeOver = vi.fn();

    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf()}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={onTakeOver}
        />,
      ),
    );

    await user.click(screen.getByRole("button", { name: "Take over" }));
    await user.click(screen.getByRole("button", { name: "Back" }));

    expect(screen.queryByTestId("home-conflict-confirm")).toBeNull();
    expect(screen.getByRole("button", { name: "Take over" })).toBeTruthy();
    expect(onTakeOver).not.toHaveBeenCalled();
  });

  it("disables the takeover when the claim records no engine process", () => {
    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderWithoutEngine()}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={vi.fn()}
        />,
      ),
    );

    const button = screen.getByRole("button", { name: "Take over" }) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("home-conflict-takeover-blocked").textContent).toContain(
      "records no engine process",
    );
  });

  it("disables the takeover when the recorded engine is the host process", () => {
    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf({ enginePid: 1200 })}
          onChoose={vi.fn()}
          onQuit={vi.fn()}
          onTakeOver={vi.fn()}
        />,
      ),
    );

    const button = screen.getByRole("button", { name: "Take over" }) as HTMLButtonElement;

    expect(button.disabled).toBe(true);
    expect(screen.getByTestId("home-conflict-takeover-blocked").textContent).toContain(
      "host process as the engine",
    );
  });
});

describe("HomeConflictPage taken-over state", () => {
  it("reads as a lost connection and offers reconnecting or another directory", async () => {
    const user = userEvent.setup();
    const onReconnect = vi.fn();
    const onChoose = vi.fn();

    render(
      withProvider(
        <HomeConflictPage
          homeDir="C:/home"
          holder={holderOf({ shell: "desktop", stale: false })}
          state="taken-over"
          onChoose={onChoose}
          onQuit={vi.fn()}
          onReconnect={onReconnect}
        />,
      ),
    );

    expect(screen.getByText("Another Haruyuki took over this directory")).toBeTruthy();
    expect(
      screen.getByText(
        /This window's engine stopped because another window took the directory over/,
      ),
    ).toBeTruthy();
    // Not the refusal sentence: this window is not asking to take anything over.
    expect(screen.queryByText("This directory is already in use by another Haruyuki.")).toBeNull();

    const buttons = screen.getAllByRole("button").map((button) => button.textContent);

    expect(buttons).toEqual(["Reconnect", "Choose another directory"]);

    await user.click(screen.getByRole("button", { name: "Reconnect" }));
    await user.click(screen.getByRole("button", { name: "Choose another directory" }));

    expect(onReconnect).toHaveBeenCalledOnce();
    expect(onChoose).toHaveBeenCalledOnce();
  });
});
