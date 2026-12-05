/**
 * The shell's page catalogue, and the first-run layout under the name the main
 * process imports.
 *
 * The renderer owns the page implementations; the main process needs only the
 * ids, because C4 has to tell "unknown page" from "invalid document" before a
 * renderer exists. Keeping the list here means a layout written by an older
 * build still resolves its ids on the next start; the values are frozen in
 * `@haruyuki/protocol`, so this is a copy of a contract, not a second source of
 * truth.
 *
 * The default document is not written here. The renderer needs the same document
 * for its first paint before the bridge answers, and two literals would be two
 * answers to "what does a new workspace look like" -- the kind that differ only
 * after someone edits one of them. `../../shared/workspace-default-layout.ts`
 * owns the document; this module re-exports it under the name the composition
 * root and the layout wiring already use, so there is one value and no copy to
 * drift.
 */

import type { LayoutDoc } from "@haruyuki/protocol";

import { WORKSPACE_DEFAULT_LAYOUT } from "../../shared/workspace-default-layout.js";

/** Every page id the layout contract defines, including pages the default layout omits. */
export const PAGE_IDS: ReadonlySet<string> = new Set([
  "nav",
  "conversation",
  "patterns",
  "memory",
  "tree",
  "viewer",
  "context",
  "concurrency",
  "terminal",
  "settings",
  "topics",
  "search",
  "schedule",
  "dream",
]);

/**
 * The first-run layout: one empty main panel, no side rails and no tab.
 *
 * An alias rather than a copy: the object is the one the renderer's first paint
 * also holds, so the two processes cannot show different defaults.
 */
export const DEFAULT_LAYOUT: LayoutDoc = WORKSPACE_DEFAULT_LAYOUT;
