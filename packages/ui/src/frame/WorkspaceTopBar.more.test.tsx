// @vitest-environment jsdom
/**
 * The workspace top bar's overflow menu as a keyboard surface.
 *
 * The entry opens a real menu, so it must behave like one: a keyboard reader can
 * open it, reach its item, choose it, and leave it with Escape, which gives focus
 * back to the button that opened it. These cases pin the focus hand-off and the
 * Escape route without changing what the entry does when chosen.
 */

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";
import { WorkspaceTopBar } from "./TopBar.js";
import type { WorkspaceTopBarLabels, WorkspaceTopBarProps } from "./TopBar.js";

const LABELS: WorkspaceTopBarLabels = {
  rails: "Side rails",
  leftRail: "Left rail",
  rightRail: "Right rail",
  search: "Search",
  diagnostics: "Export diagnostics",
  settings: "Settings",
  more: "More",
  resetLayout: "Reset layout",
  resetLayoutTitle: "Reset layout?",
  resetLayoutBody: "Every page returns to its default place.",
  resetLayoutConfirm: "Reset",
  cancel: "Cancel",
};

/**
 * Mount the workspace bar.
 *
 * @param overrides props to merge
 * @returns the rendered bar
 */
function bar(overrides: Partial<WorkspaceTopBarProps> = {}) {
  return render(
    <LocaleProvider locale="en">
      <WorkspaceTopBar labels={LABELS} onResetLayout={vi.fn()} {...overrides} />
    </LocaleProvider>,
  );
}

/** @returns the overflow entry */
function more(): HTMLElement {
  return screen.getByRole("button", { name: LABELS.more });
}

describe("WorkspaceTopBar overflow menu", () => {
  it("moves focus into the menu when it opens and gives it back on Escape", async () => {
    const user = userEvent.setup();
    bar();

    await user.click(more());

    const menu = screen.getByRole("menu");
    const item = within(menu).getByRole("menuitem", { name: LABELS.resetLayout });
    expect(document.activeElement).toBe(item);

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(more());
  });

  it("opens, chooses its item and starts the reset from the keyboard alone", async () => {
    const user = userEvent.setup();
    const onResetLayout = vi.fn();
    bar({ onResetLayout });

    const entry = more();
    entry.focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("menu")).not.toBeNull();

    // Opening put focus on the item, so a second Enter chooses it without a pointer.
    await user.keyboard("{Enter}");

    expect(await screen.findByRole("dialog", { name: LABELS.resetLayoutTitle })).toBeDefined();
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(screen.getByRole("button", { name: LABELS.resetLayoutConfirm }));

    expect(onResetLayout).toHaveBeenCalledTimes(1);
  });
});
