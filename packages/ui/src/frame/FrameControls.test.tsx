// @vitest-environment jsdom
/**
 * The frame's own controls.
 *
 * The compact bar's side-rail entry is the only way to reach a side page from a
 * maximised main area. When the registry has no side page the entry would open a
 * menu of nothing, so it is not rendered at all; with a side page the control is
 * unchanged and still reports the click to the caller that owns the state.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";

import { FrameControls } from "./FrameControls.js";
import type { DockPageDefinition } from "./types.js";

/** @returns a minimal side-zone definition */
function sidePage(): DockPageDefinition {
  return {
    id: "side-demo",
    titleKey: "page.frame.sideRail.left",
    icon: "file",
    zone: "side",
    defaultSide: "left",
    minWidth: 240,
    component: () => null,
  };
}

/** @param pages the side pages the fake frame reports @param menuOpen the menu state */
function controls(
  pages: readonly DockPageDefinition[],
  menuOpen = false,
): {
  readonly ui: ReactElement;
  readonly toggleMenu: ReturnType<typeof vi.fn>;
  readonly returnToLayout: ReturnType<typeof vi.fn>;
  readonly openFromCompact: ReturnType<typeof vi.fn>;
} {
  const toggleMenu = vi.fn();
  const returnToLayout = vi.fn();
  const openFromCompact = vi.fn();

  return {
    toggleMenu,
    returnToLayout,
    openFromCompact,
    ui: (
      <LocaleProvider locale="en">
        <FrameControls
          compact
          pickerOpen={false}
          menuOpen={menuOpen}
          togglePicker={vi.fn()}
          toggleMenu={toggleMenu}
          returnToLayout={returnToLayout}
          sidePages={(side) => (side === "left" ? pages : [])}
          openFromCompact={openFromCompact}
        />
      </LocaleProvider>
    ),
  };
}

describe("FrameControls", () => {
  it("hides the side-rail entry when no side page is registered", () => {
    const { ui, returnToLayout } = controls([]);
    render(ui);

    expect(screen.queryByRole("button", { name: "Side rail" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Back to the layout" }));
    expect(returnToLayout).toHaveBeenCalledTimes(1);
  });

  it("keeps the side-rail entry and its menu when a side page exists", () => {
    const initial = controls([sidePage()]);
    const { rerender } = render(initial.ui);

    const entry = screen.getByRole("button", { name: "Side rail" });
    expect(entry.getAttribute("aria-expanded")).toBe("false");

    fireEvent.click(entry);
    expect(initial.toggleMenu).toHaveBeenCalledTimes(1);

    const opened = controls([sidePage()], true);
    rerender(opened.ui);

    expect(screen.getByRole("button", { name: "Left rail" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Left rail" }));
    expect(opened.openFromCompact).toHaveBeenCalledWith("side-demo");
  });
});
