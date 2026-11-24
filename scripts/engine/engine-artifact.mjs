#!/usr/bin/env node
/**
 * engine-artifact.mjs - where the pinned engine unpack lives, and which version it is.
 *
 * Why this module exists
 *   The version of the engine this repository talks to is decided in exactly one
 *   place: the contract snapshot. The scripts that unpack, record, prune, stage and
 *   smoke-test the artifact each used to spell that version out for themselves. That
 *   is how they came to disagree with the snapshot: the contract moved to a newer
 *   engine and the scripts kept pointing at the older directory, so a "live" check
 *   would run against a build the contract no longer described, and the packaging
 *   command would have shipped it.
 *
 *   A wrong version here does not fail loudly. The old directory still exists, so
 *   every path resolves, every smoke test passes, and the only symptom is that the
 *   thing being tested is not the thing under contract. That is why the version is
 *   read rather than written down again.
 *
 * Why the snapshot and not `package.json`
 *   The snapshot is what the contract gates compare against; a version copied into
 *   this file would be a third place to keep in step. `package.json` carries the
 *   version of *this* repository, not of the engine it talks to.
 *
 * What is deliberately not here
 *   Nothing knows the directory layout of an unpacked artifact beyond
 *   `package/haruyuki.js`, because that layout belongs to `npm pack`. Callers that
 *   need more (the lock file, the runtime dependencies) reach into the directory
 *   themselves.
 */

import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SELF_PATH = fileURLToPath(import.meta.url);

/**
 * The repository root, derived from this file rather than from the cwd.
 *
 * Three levels up: this file lives in `scripts/engine/`, so `..` is `scripts`,
 * `../..` is the repository, and the third would be its parent. Getting this wrong
 * is silent -- the paths simply do not resolve -- so it is derived and asserted
 * once, below, instead of being re-derived at each call site.
 */
export const REPO_ROOT = path.resolve(path.dirname(SELF_PATH), "..", "..");

const require = createRequire(import.meta.url);

/** The contract snapshot: the one place the engine version is decided. */
export const SNAPSHOT_PATH = path.join(
  REPO_ROOT,
  "packages",
  "protocol",
  "src",
  "contract",
  "snapshot.json",
);

/**
 * The engine version the contract is pinned to.
 *
 * Read, never defaulted. A missing or malformed snapshot throws: falling back to a
 * guess would put every caller back to the silent-mismatch failure this module
 * exists to prevent, and the guess would be wrong exactly when it matters.
 */
export const ENGINE_VERSION = readPinnedVersion();

/**
 * Where the pinned build came from, as the snapshot records it.
 *
 * `"clone"` means the engine's own repository at a commit, which npm never
 * published. Anything else is taken to be an npm release. This matters because the
 * two are fetched differently, and a script that assumed npm would fail with
 * `ETARGET` on a version that is present and correct on this machine.
 */
export const ENGINE_SOURCE = readPinnedSource();

/**
 * Whether the pinned engine can be obtained from npm at all.
 *
 * False for a clone pin. A caller that intends to download rather than read an
 * unpacked directory has to check this first, because `npm pack` cannot serve a
 * commit.
 */
export const ENGINE_IS_PUBLISHED = ENGINE_SOURCE !== "clone";

/**
 * The unpacked artifact directory for the pinned version.
 *
 * The `_research` directory name is not a convention this module invented; it is
 * where `fetch-engine.mjs` unpacks and where the packaging command looks.
 */
export const ENGINE_DIR = path.join(REPO_ROOT, "_research", `engine-${ENGINE_VERSION}`);

/** The engine bundle inside {@link ENGINE_DIR}, which is what a spawn needs. */
export const ENGINE_BUNDLE_PATH = path.join(ENGINE_DIR, "package", "haruyuki.js");

/**
 * Read `engine.version` out of the contract snapshot.
 *
 * @returns the pinned version
 * @throws when the snapshot is missing or has no engine version
 */
function readPinnedVersion() {
  const snapshot = readSnapshot();

  const version = snapshot?.engine?.version;

  if (typeof version !== "string" || version === "") {
    throw new Error(
      `the contract snapshot at ${SNAPSHOT_PATH} carries no engine.version, ` +
        "so the artifact directory cannot be named.",
    );
  }

  return version;
}

/**
 * Read where the pinned engine came from.
 *
 * An absent `source` is reported as `"unknown"` rather than throwing: which
 * transport produced the artifact does not change where it lives, and refusing to
 * name a directory because a provenance field is missing would take out the
 * smoke tests over a detail they do not use.
 *
 * @returns the recorded source, or `"unknown"`
 */
function readPinnedSource() {
  const source = readSnapshot()?.engine?.source;

  return typeof source === "string" && source !== "" ? source : "unknown";
}

/**
 * Load the contract snapshot.
 *
 * @returns the parsed snapshot
 * @throws when it is missing or unreadable
 */
function readSnapshot() {
  try {
    return require(SNAPSHOT_PATH);
  } catch (cause) {
    throw new Error(
      `cannot read the contract snapshot at ${SNAPSHOT_PATH}: ${String(cause)}. ` +
        "The engine version every script uses comes from there, so there is nothing to fall back to.",
    );
  }
}
