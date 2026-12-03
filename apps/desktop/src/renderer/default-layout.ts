/**
 * The renderer's first-run document.
 *
 * The main process owns the authoritative copy and sends it through
 * `layout.snapshot`/`layout.state`; this value only fills the first paint, so the
 * frame has something to draw before the bridge answers.
 *
 * It is not written here. `../shared/workspace-default-layout.ts` is the one place
 * that says what a new workspace looks like, and both processes read it: a second
 * literal would be a second answer, and the difference would only surface as a
 * window that redraws into another arrangement once the real document arrives.
 * The alias below keeps the name the renderer already imports.
 *
 * The document is one empty main panel, so a window with no conversation shows
 * the frame's own empty state; it is not a placeholder tab.
 */

import type { LayoutDoc } from "@haruyuki/protocol";

import { WORKSPACE_DEFAULT_LAYOUT } from "../shared/workspace-default-layout.js";

/** The document the frame draws before the main process answers. */
export const DEFAULT_LAYOUT: LayoutDoc = WORKSPACE_DEFAULT_LAYOUT;
