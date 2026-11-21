/**
 * The refusal screen: the sentence the user reads, the directory in use, and
 * exactly the two answers the product promises.
 *
 * The screen is asserted on its own rather than through the runtime page because
 * the point of it is that it is *not* that page: no retry, no engine folder
 * picker, no bundled-engine fallback. Those would all be answers to a different
 * question.
 */

// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ReactElement } from "react";

import { LocaleProvider } from "@haruyuki/ui";

import { HomeConflictPage } from "../home-conflict-page.js";

function withProvider(node: ReactElement): ReactElement {
  return <LocaleProvider locale="en">{node}</LocaleProvider>;
}

describe("HomeConflictPage", () => {
  it("names the cause and the directory another process owns", () => {
    render(
      withProvider(
        <HomeConflictPage homeDir="C:/Users/x/AppData/Roaming/Haruyuki/engine-home" onChoose={vi.fn()} onQuit={vi.fn()} />,
      ),
    );

    expect(screen.getByText("This directory is already in use by another Haruyuki.")).toBeTruthy();
    expect(screen.getByText(/engine-home/)).toBeTruthy();
  });

  it("offers choosing another directory and quitting, and nothing else", async () => {
    const user = userEvent.setup();
    const onChoose = vi.fn();
    const onQuit = vi.fn();

    render(withProvider(<HomeConflictPage homeDir="C:/home" onChoose={onChoose} onQuit={onQuit} />));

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
