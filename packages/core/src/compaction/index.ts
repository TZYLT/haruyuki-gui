/**
 * Public surface of the core's compaction layer.
 *
 * A named entry rather than the package root: the root reaches the engine
 * transport, whose imports reach `node:child_process` and whose first statement
 * needs `import.meta.url`, and a renderer bundled with that graph neither builds
 * nor type-checks under a browser `types` list. Nothing under this directory
 * imports a Node builtin -- it is pure reading of the wire -- so a panel that
 * wants to draw a preview can hold this entry and nothing else. The bridge and
 * supervision entries exist for the same reason.
 *
 * Why the constant below: `scripts/check-module-ownership.mjs` rejects a module
 * whose every statement is a forwarding export. The shape version is this file's
 * own declaration, which keeps it a module with an owner rather than an alias for
 * the files it forwards -- the same pattern the sibling entries use.
 */

/**
 * Shape version of this compaction surface.
 *
 * Bumped only when an exported shape changes in a way a consumer notices; the
 * engine's own wire carries no version here, so this is about the types only.
 */
export const COMPACTION_SURFACE_VERSION = 1;

export * from "./parse.js";
export * from "./types.js";
export * from "./topic-selection.js";
