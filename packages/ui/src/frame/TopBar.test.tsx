// @vitest-environment jsdom
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { LocaleProvider } from "../i18n/index.js";
import { TopBar, WorkspaceTopBar } from "./TopBar.js";
import type { WorkspaceTopBarLabels, WorkspaceTopBarProps } from "./TopBar.js";

/** @param overrides props to merge @returns the rendered top bar */
function view(overrides: Partial<React.ComponentProps<typeof TopBar>> = {}) {
  return render(
    <LocaleProvider locale="en">
      <TopBar hasSettings={false} hasUpdates={false} {...overrides} />
    </LocaleProvider>,
  );
}

/**
 * The wording the workspace bar is tested with.
 *
 * The component takes its copy as props, so the test supplies it: what is under
 * test is where the entry appears and what it does, not the catalogue.
 */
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

/** @param overrides props to merge @returns the rendered workspace bar */
function bar(overrides: Partial<WorkspaceTopBarProps> = {}) {
  return render(
    <LocaleProvider locale="en">
      <WorkspaceTopBar
        labels={LABELS}
        railsVisible={{ left: true, right: true }}
        onToggleRail={vi.fn()}
        {...overrides}
      />
    </LocaleProvider>,
  );
}

/** @returns every visible entry's accessible name, in document order */
function buttonNames(): string[] {
  return screen.getAllByRole("button").map((button) => button.textContent ?? "");
}

describe("TopBar", () => {
  it("hides settings and updates when their targets are absent", () => {
    view();

    expect(screen.queryByRole("button", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Check for updates" })).toBeNull();
  });

  it("shows the software actions that have a target", () => {
    view({
      hasSettings: true,
      hasUpdates: true,
      onOpenSettings: vi.fn(),
      onCheckUpdates: vi.fn(),
      onExportDiagnostics: vi.fn(),
    });

    expect(screen.getByRole("button", { name: "Settings" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Check for updates" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Export diagnostics" })).toBeTruthy();
  });

  it("offers no about entry of its own", async () => {
    // The requirement names one way into the about window, and it is the Help
    // menu's item that opens the real, read-only window. This bar also had one -
    // a dialog showing a version and nothing else - so two entries led to two
    // different answers under the same name. A user found the thin one first and
    // reported the build as broken, which from where they stood it was.
    view({ onResetLayout: () => undefined });

    await userEvent.click(screen.getByRole("button", { name: "Help" }));

    expect(screen.queryByRole("menuitem", { name: "About" })).toBeNull();
  });

  it("routes edit actions and closes the menu", async () => {
    const onEditAction = vi.fn();
    view({ onEditAction });

    await userEvent.click(screen.getByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "Undo" }));

    expect(onEditAction).toHaveBeenCalledWith("undo");
    expect(screen.queryByRole("menuitem", { name: "Undo" })).toBeNull();
  });
});

describe("WorkspaceTopBar", () => {
  it("puts the two rail toggles first, left before right", () => {
    bar();

    expect(screen.getAllByRole("button").map((button) => button.getAttribute("data-rail"))).toEqual(
      ["left", "right"],
    );
  });

  it("draws a host-supplied leading control before the entries it owns", () => {
    // The desktop workspace puts its agent switcher here. The slot is the
    // host's; the bar keeps no opinion about what goes in it.
    bar({ leading: <span data-testid="leading">Current agent</span>, onSearch: vi.fn() });

    const leading = screen.getByTestId("leading");
    expect(leading).toBeTruthy();
    expect(leading.parentElement?.className).toBe("hz-workspace-topbar__leading");
    expect(buttonNames()).toEqual([LABELS.leftRail, LABELS.rightRail, LABELS.search]);
  });

  it("draws no rail toggles when the host's rails carry their own strips", () => {
    // A host that hides rails from the rail itself passes neither prop, and the
    // bar must then show nothing where the toggles used to be.
    bar({ railsVisible: undefined, onToggleRail: undefined, onSearch: vi.fn() });

    expect(
      screen.queryAllByRole("button").map((button) => button.getAttribute("data-rail")),
    ).toEqual([null]);
    expect(buttonNames()).toEqual([LABELS.search]);
  });

  it("reports which rail was pressed, once per press", async () => {
    const user = userEvent.setup();
    const onToggleRail = vi.fn();

    bar({ onToggleRail });

    await user.click(screen.getByRole("button", { name: LABELS.leftRail }));
    await user.click(screen.getByRole("button", { name: LABELS.rightRail }));

    // The exact call list, not just the count: one press per toggle, named by
    // side, is what lets the caller move the one value the shortcut also moves.
    expect(onToggleRail.mock.calls).toEqual([["left"], ["right"]]);
  });

  it("keeps both toggles visible when a rail is hidden, and says which is showing", () => {
    // The recovery path: hiding a rail must not remove the control that brings
    // it back. Pressed means showing, so the hidden one reads as not pressed.
    bar({ railsVisible: { left: false, right: true } });

    expect(screen.getByRole("button", { name: LABELS.leftRail }).getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(
      screen.getByRole("button", { name: LABELS.rightRail }).getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("renders only the rail toggles when nothing else is wired", () => {
    bar();

    // No placeholder search, no placeholder diagnostics, no placeholder
    // settings: an entry that cannot do its job is not drawn at all.
    expect(buttonNames()).toEqual([LABELS.leftRail, LABELS.rightRail]);
  });

  it("shows search and diagnostics only once they have a target", async () => {
    const user = userEvent.setup();
    const onSearch = vi.fn();
    const onExportDiagnostics = vi.fn();

    const first = bar();

    expect(screen.queryByRole("button", { name: LABELS.search })).toBeNull();
    expect(screen.queryByRole("button", { name: LABELS.diagnostics })).toBeNull();

    first.unmount();
    bar({ onSearch, onExportDiagnostics });

    await user.click(screen.getByRole("button", { name: LABELS.search }));
    await user.click(screen.getByRole("button", { name: LABELS.diagnostics }));

    expect(onSearch).toHaveBeenCalledTimes(1);
    expect(onExportDiagnostics).toHaveBeenCalledTimes(1);
  });

  it("is wired to settings only when the host has a settings page", async () => {
    const user = userEvent.setup();
    const onOpenSettings = vi.fn();

    const first = bar();
    expect(screen.queryByRole("button", { name: LABELS.settings })).toBeNull();
    first.unmount();

    bar({ onOpenSettings });
    await user.click(screen.getByRole("button", { name: LABELS.settings }));

    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("does not repeat the native Edit and Help menus", () => {
    // Both exist in the application menu. A second copy here was the reported
    // duplicate, and the exact button list is what keeps a third entry from
    // appearing without a test failing.
    bar({
      onSearch: vi.fn(),
      onExportDiagnostics: vi.fn(),
      onOpenSettings: vi.fn(),
      onResetLayout: vi.fn(),
    });

    expect(buttonNames()).toEqual([
      LABELS.leftRail,
      LABELS.rightRail,
      LABELS.search,
      LABELS.diagnostics,
      LABELS.settings,
      LABELS.more,
    ]);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Help" })).toBeNull();
  });

  it("keeps reset layout reachable behind the overflow entry and forwards it once", async () => {
    const user = userEvent.setup();
    const onResetLayout = vi.fn();

    bar({ onResetLayout });

    await user.click(screen.getByRole("button", { name: LABELS.more }));
    await user.click(screen.getByRole("menuitem", { name: LABELS.resetLayout }));

    expect(await screen.findByRole("dialog", { name: LABELS.resetLayoutTitle })).toBeDefined();

    await user.click(screen.getByRole("button", { name: LABELS.resetLayoutConfirm }));

    expect(onResetLayout).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("resets nothing until the confirmation is accepted", async () => {
    // The entry used to sit in the Help menu behind the same dialog; moving it
    // must not turn one stray click into a lost arrangement.
    const user = userEvent.setup();
    const onResetLayout = vi.fn();

    bar({ onResetLayout });

    await user.click(screen.getByRole("button", { name: LABELS.more }));
    await user.click(screen.getByRole("menuitem", { name: LABELS.resetLayout }));
    await user.click(await screen.findByRole("button", { name: LABELS.cancel }));

    expect(onResetLayout).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("drops the overflow entry and the dialog when no reset handler exists", () => {
    bar({ onSearch: vi.fn() });

    expect(screen.queryByRole("button", { name: LABELS.more })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
