/**
 * The dock page registry.
 *
 * The shared registry in `../page/` owns what every host enforces: the id
 * grammar, duplicate detection, the title and icon fields, and the default for
 * `allowMultiple`. This module adds only what a dock knows -- placement, the
 * minimum width per area, the pinned default -- through that registry's hooks,
 * so the two halves cannot drift into two registries with different id rules.
 *
 * Two dock rules need a production decision rather than a type:
 *
 * - **Placement comes from one table.** A page in `../page/` declares no zone, so
 *   the frame's table supplies it. A sample that is missing from the table is a
 *   startup error, not an unplaced page silently landing nowhere.
 * - **`requires` filters registration.** A page that needs a capability this
 *   build denies is not registered at all, so its entry points never appear.
 *
 * A definition the shell itself writes carries its own `DockPlacement` (see
 * `DockPageDefinition`); the table is for the shared samples, which cannot.
 */

import { createPageRegistry } from "../page/registry.js";
import type { PageDefinition, PageRegistry, PageRequirement } from "../page/types.js";

import type { DockPlacement, FrameCapabilities } from "./types.js";

/** A side page that cannot be laid out narrower than this is unusable. */
const SIDE_MIN_WIDTH = 240;

/** A main page that cannot be laid out at least this wide is unusable. */
const MAIN_MIN_WIDTH = 480;

/**
 * How the frame places each shared sample.
 *
 * One table, keyed by page id, so a page cannot disagree with its placement: the
 * pages themselves name no zone. Registering a sample without an entry here
 * throws at startup, which is the only moment the mistake is cheap to spot.
 */
export const SAMPLE_PLACEMENTS: ReadonlyMap<string, DockPlacement> = new Map<string, DockPlacement>(
  [
    ["nav", { zone: "side", defaultSide: "left", minWidth: SIDE_MIN_WIDTH, pinned: true }],
    ["conversation", { zone: "main", minWidth: MAIN_MIN_WIDTH }],
    ["tree", { zone: "side", defaultSide: "right", minWidth: SIDE_MIN_WIDTH }],
    // The gallery is a wide reference sheet: four states side by side stop being
    // readable below the main area's minimum, so it shares that floor rather
    // than defining a narrower one of its own.
    ["patterns", { zone: "main", minWidth: MAIN_MIN_WIDTH }],
  ],
);

/**
 * What this build's dock host can satisfy.
 *
 * `dock` is true because the frame draws a dock and degrades to a two-column
 * frame when the library fails; `popout` is unavailable. `terminal` and
 * `fileTree` are false on purpose: the frame owns no terminal and no file tree,
 * and the desktop shell's terminal page is a page registered by the shell, not a
 * capability the frame can promise to another page.
 */
export const DOCK_CAPABILITIES: FrameCapabilities = {
  dock: true,
  popout: false,
  floating: false,
  terminal: false,
  fileTree: false,
};

/** The capability each requirement asks about. A Map so an unknown name is visible. */
const REQUIREMENT_CAPABILITY: ReadonlyMap<
  PageRequirement,
  (capabilities: FrameCapabilities) => boolean
> = new Map<PageRequirement, (capabilities: FrameCapabilities) => boolean>([
  ["dock-split", (capabilities) => capabilities.dock],
  ["popout", (capabilities) => capabilities.popout],
  ["terminal", (capabilities) => capabilities.terminal],
  ["file-tree", (capabilities) => capabilities.fileTree],
]);

/** What a host may override; both defaults are this build's own knowledge. */
export type DockRegistryOptions = {
  /** The capabilities a page's `requires` is checked against. */
  readonly capabilities?: FrameCapabilities;
  /** The placement table; a test uses this to exercise a bad placement. */
  readonly placements?: ReadonlyMap<string, DockPlacement>;
};

/**
 * Reject a definition with a message a dock author can act on.
 *
 * @param message what is wrong, in one sentence
 * @throws always
 */
function reject(message: string): never {
  throw new Error(`page registry: ${message}`);
}

/**
 * Whether this host satisfies every requirement a definition names.
 *
 * An unknown requirement answers `true` so the shared registry's own check
 * rejects it loudly; returning `false` here would skip the page instead and the
 * typo would look like a capability the host lacks.
 *
 * @param requirements what the page asked for
 * @param capabilities what this host offers
 * @returns whether the page may be registered
 */
function canSatisfy(
  requirements: readonly PageRequirement[],
  capabilities: FrameCapabilities,
): boolean {
  if (requirements.some((requirement) => !REQUIREMENT_CAPABILITY.has(requirement))) return true;

  return requirements.every((requirement) =>
    REQUIREMENT_CAPABILITY.get(requirement)?.(capabilities),
  );
}

/**
 * Check the dock's rules against the completed entry.
 *
 * These run after the fill, so `zone`, `minWidth` and `defaultSide` are present
 * no matter whether the table or the definition supplied them.
 *
 * @param entry the entry about to be stored
 */
function validatePlacement(entry: PageDefinition & DockPlacement): void {
  if (entry.zone !== "main" && entry.zone !== "side") {
    reject(`page "${entry.id}" needs zone "main" or "side" (got "${String(entry.zone)}")`);
  }

  if (entry.zone === "side") {
    if (entry.defaultSide === undefined) {
      reject(`side page "${entry.id}" must declare defaultSide`);
    }
  } else if (entry.defaultSide !== undefined) {
    reject(`main page "${entry.id}" must not declare defaultSide`);
  }

  if (
    entry.defaultSide !== undefined &&
    entry.defaultSide !== "left" &&
    entry.defaultSide !== "right"
  ) {
    reject(`page "${entry.id}" has unknown defaultSide "${String(entry.defaultSide)}"`);
  }

  const minimum = entry.zone === "side" ? SIDE_MIN_WIDTH : MAIN_MIN_WIDTH;

  if (!Number.isFinite(entry.minWidth) || entry.minWidth < minimum) {
    reject(
      `page "${entry.id}" needs minWidth >= ${String(minimum)} (got ${String(entry.minWidth)})`,
    );
  }
}

/**
 * Create a dock registry with the samples' placement table behind it.
 *
 * @param options capability overrides and a replacement placement table
 * @returns a registry whose lookups include the dock's placement fields
 */
export function createDockPageRegistry(
  options: DockRegistryOptions = {},
): PageRegistry<DockPlacement> {
  const capabilities = options.capabilities ?? DOCK_CAPABILITIES;
  const placements = options.placements ?? SAMPLE_PLACEMENTS;

  const shared = createPageRegistry<DockPlacement>({
    fill: (definition) => {
      // A shell-defined page carries its own placement; the sample table only
      // has to answer for the pages that cannot name one.
      if (definition.zone !== undefined) {
        return { pinned: definition.pinned ?? false };
      }

      const placement = placements.get(definition.id);

      if (placement === undefined) {
        reject(`page "${definition.id}" has no dock placement`);
      }

      return { ...placement, pinned: placement.pinned ?? false };
    },
    check: (entry) => {
      validatePlacement(entry);
    },
  });

  return {
    register<P extends object>(definition: PageDefinition<P> & Partial<DockPlacement>): void {
      if (!canSatisfy(definition.requires ?? [], capabilities)) return;

      shared.register(definition);
    },
    get: (id) => shared.get(id),
    list: () => shared.list(),
    has: (id) => shared.has(id),
  };
}
