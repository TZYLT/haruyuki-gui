/**
 * The rail widths inside the layout document.
 *
 * The model stores no typed width field, but the rails' widths live in the
 * model's `extras` bag under `<side>Width` and are written and read back through
 * this module. These cases are the round trip the contract now states: a width
 * handed to the writer is present in the layout value stored in the document's
 * `extras`, and the reader hands the same width back so the rails are the width
 * the reader left them.
 */

import { describe, expect, it } from "vitest";

import {
  WORKSPACE_RAIL_EXTRAS_KEY,
  defaultWorkspaceRailLayout,
  readWorkspaceRailLayout,
  writeWorkspaceRailLayout,
} from "../workspace-rail-layout.js";

/**
 * The plain value stored under this module's extras key.
 *
 * @param bag the layout document's extras bag
 * @returns the stored rail value
 */
function storedValue(bag: Record<string, unknown>): Record<string, unknown> {
  return bag[WORKSPACE_RAIL_EXTRAS_KEY] as Record<string, unknown>;
}

describe("rail widths in the layout document", () => {
  it("writes both widths and reads them back", () => {
    const layout = {
      ...defaultWorkspaceRailLayout(),
      extras: { leftWidth: 244, rightWidth: 208 },
    };

    const write = writeWorkspaceRailLayout(undefined, layout);
    expect(write.status).toBe("written");
    if (write.status !== "written") return;

    const stored = storedValue(write.extras);
    expect(stored["leftWidth"]).toBe(244);
    expect(stored["rightWidth"]).toBe(208);

    const read = readWorkspaceRailLayout(write.extras);
    expect(read.status).toBe("ok");
    if (read.status !== "ok") return;

    expect(read.layout.extras["leftWidth"]).toBe(244);
    expect(read.layout.extras["rightWidth"]).toBe(208);
  });

  it("reads back a resized width while keeping the other side's width", () => {
    const first = writeWorkspaceRailLayout(undefined, {
      ...defaultWorkspaceRailLayout(),
      extras: { leftWidth: 244, rightWidth: 208 },
    });
    expect(first.status).toBe("written");
    if (first.status !== "written") return;

    const before = readWorkspaceRailLayout(first.extras);
    expect(before.status).toBe("ok");
    if (before.status !== "ok") return;

    // A resize changes one side's width and writes the same bag back.
    const resized = {
      ...before.layout,
      extras: { ...before.layout.extras, leftWidth: 260 },
    };
    const second = writeWorkspaceRailLayout(first.extras, resized);
    expect(second.status).toBe("written");
    if (second.status !== "written") return;

    const after = readWorkspaceRailLayout(second.extras);
    expect(after.status).toBe("ok");
    if (after.status !== "ok") return;

    expect(after.layout.extras["leftWidth"]).toBe(260);
    expect(after.layout.extras["rightWidth"]).toBe(208);
  });
});
