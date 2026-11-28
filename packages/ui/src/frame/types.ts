/**
 * The dock's own vocabulary, and what it adds to the shared page contract.
 *
 * The page contract lives in `../page/` and knows nothing about containers. This
 * module is the other half of the seam: a dock places pages in a main area and
 * two side rails, has a minimum usable width per area, and pins some pages so
 * they cannot be closed away. Those fields are the host's; a page that named a
 * zone would be describing a container it cannot see, which is why
 * `PageDefinition` has none of them.
 *
 * A host extends the shared definition with this placement type, so the registry
 * returns what the dock needs while a page still only ever sees the shared half.
 */

import type { PageDefinition } from "../page/index.js";

/** Which half of the window a page belongs to. */
export type PageZone = "main" | "side";

/** Which edge a side-zone page sits on by default. */
export type SidePosition = "left" | "right";

/**
 * Where the dock puts one page.
 *
 * `pinned` is optional because the registry fills it, and a page author never
 * writes this type: sample pages get their placement from the frame's table, and
 * a page the shell itself defines (`DockPageDefinition`) supplies it inline.
 */
export type DockPlacement = {
  readonly zone: PageZone;
  /** Required for side pages, forbidden for main pages. */
  readonly defaultSide?: SidePosition;
  /** Smallest width the page is usable at, in px; side >= 240, main >= 480. */
  readonly minWidth: number;
  /** No close button, and "close others / close all" skip it. Defaults to false. */
  readonly pinned?: boolean;
};

/**
 * What the dock registers and reads back.
 *
 * A page in `../page/` is only a `PageDefinition`; this type exists for the
 * definitions the host writes itself (a shell-registered page such as the
 * terminal), where the placement is the host's own knowledge and belongs with
 * the definition rather than in the shared sample table.
 */
export type DockPageDefinition<P extends object = Record<string, unknown>> = PageDefinition<P> &
  DockPlacement;

/**
 * A placement in a named group or in a new group to its right.
 *
 * Dockview adds tabs to groups, and splits groups to create another column.
 */
export type OpenBeside = {
  /** The destination group, or the group the new column splits from. */
  readonly referenceGroup: string;
  /** Add a tab within the group or split a new group to its right. */
  readonly direction: "right" | "within";
};

/**
 * Where a host-initiated open request lands.
 *
 * Pages never use this: their `openPage` names a page and params, and the host
 * decides the rest. A rail click and a compact-mode entry are the two host
 * operations that do need to name an area.
 *
 * `focused` is the default, so an ordinary open lands where the user already is.
 * The four string targets name an *area* -- the main grid, a rail -- which is
 * why none of them can express "beside that other panel"; that is what
 * {@link OpenBeside} adds.
 */
export type OpenTarget = "focused" | "main" | "side-left" | "side-right" | OpenBeside;

/**
 * What the frame can actually do in this build.
 *
 * Availability, not a runtime switch: a page whose `requires` names a capability
 * this record denies is not registered at all, so no page has to render a
 * disabled state for something its host never had.
 *
 * `popout` and `floating` are the literal `false`, not `boolean`: they are
 * unavailable in this version, and a literal type turns "we might enable it
 * later" into a compile error at every call site that would have to be revisited
 * rather than a runtime check nobody wrote.
 */
export type FrameCapabilities = {
  /** The dock library is available; false means the fixed two-column fallback. */
  readonly dock: boolean;
  readonly popout: false;
  readonly floating: false;
  /** A terminal service the frame itself can hand a page. There is none here. */
  readonly terminal: boolean;
  /** A file-tree service the frame itself can hand a page. There is none here. */
  readonly fileTree: boolean;
};
