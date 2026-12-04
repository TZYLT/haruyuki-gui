// @vitest-environment jsdom
/**
 * The field anchor, as a host uses it.
 *
 * The anchor's whole job is to be findable and focusable without changing what
 * it wraps: the tests pin the id, the attribute a host searches by, the fact that
 * the wrapped markup is unchanged, and the focus call. A variant that wrapped the
 * row in a card, or dropped the row's own label, would still pass a "renders
 * children" test -- so the assertions check the row's own markup survives.
 */

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  focusSettingsField,
  isSettingsFieldAnchor,
  settingsFieldAnchorId,
  SettingsFieldAnchor,
} from "./settings-field-anchor.js";

describe("settings field anchor", () => {
  it("gives the wrapped field an id a command can address", () => {
    render(
      <SettingsFieldAnchor anchor="cwd">
        <input aria-label="Working directory" />
      </SettingsFieldAnchor>,
    );

    const anchor = screen.getByTestId("settings-field-cwd");

    expect(anchor.id).toBe(settingsFieldAnchorId("cwd"));
    expect(anchor.dataset.settingsField).toBe("cwd");
    expect(anchor.getAttribute("tabindex")).toBe("-1");
  });

  it("leaves the wrapped markup exactly as it was", () => {
    render(
      <SettingsFieldAnchor anchor="cwd">
        <label htmlFor="working-directory">Working directory</label>
        <input id="working-directory" defaultValue="/tmp/project" />
      </SettingsFieldAnchor>,
    );

    expect(screen.getByLabelText("Working directory")).toBeDefined();
    expect((screen.getByLabelText("Working directory") as HTMLInputElement).value).toBe(
      "/tmp/project",
    );
  });

  it("adds no second label unless the caller asks for one", () => {
    const { rerender } = render(
      <SettingsFieldAnchor anchor="secrets">
        <p>keys</p>
      </SettingsFieldAnchor>,
    );

    expect(screen.queryByRole("group")).toBeNull();

    rerender(
      <SettingsFieldAnchor anchor="secrets" label="Agent secrets">
        <p>keys</p>
      </SettingsFieldAnchor>,
    );

    expect(screen.getByRole("group", { name: "Agent secrets" })).toBeDefined();
  });

  it("focuses the anchored field and reports whether it found one", () => {
    render(
      <>
        <SettingsFieldAnchor anchor="cwd">
          <input aria-label="Working directory" />
        </SettingsFieldAnchor>
        <SettingsFieldAnchor anchor="experiments">
          <p>switches</p>
        </SettingsFieldAnchor>
      </>,
    );

    expect(focusSettingsField("experiments")).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("settings-field-experiments"));

    expect(focusSettingsField("cwd")).toBe(true);
    expect(document.activeElement).toBe(screen.getByTestId("settings-field-cwd"));
  });

  it("reports a missing field rather than throwing", () => {
    render(
      <SettingsFieldAnchor anchor="cwd">
        <input aria-label="Working directory" />
      </SettingsFieldAnchor>,
    );

    expect(focusSettingsField("experiments")).toBe(false);
  });

  it("searches the tree a host hands it", () => {
    render(
      <SettingsFieldAnchor anchor="cwd">
        <input aria-label="Working directory" />
      </SettingsFieldAnchor>,
    );

    const elsewhere = document.createElement("div");

    expect(focusSettingsField("cwd", elsewhere)).toBe(false);
    expect(focusSettingsField("cwd", document.body)).toBe(true);
  });

  it("guards a value that arrived from outside the type system", () => {
    expect(isSettingsFieldAnchor("cwd")).toBe(true);
    expect(isSettingsFieldAnchor("experiments")).toBe(true);
    expect(isSettingsFieldAnchor("providers")).toBe(false);
    expect(isSettingsFieldAnchor(undefined)).toBe(false);
  });
});
