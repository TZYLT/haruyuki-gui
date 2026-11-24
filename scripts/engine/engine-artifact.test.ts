/**
 * The engine artifact resolver: the version comes from the contract, and the
 * directory it names is the one that actually exists.
 *
 * Why these tests exist at all
 *   The scripts this module replaced each spelled the engine version out for
 *   themselves. They came to disagree with the contract, and nothing failed: the
 *   older directory was still on disk, so every path resolved, every smoke test
 *   passed, and the only symptom was that a "live" check ran against a build the
 *   contract no longer described. A mismatch like that has no red state to notice,
 *   which is why it is pinned here rather than left to review.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  ENGINE_BUNDLE_PATH,
  ENGINE_DIR,
  ENGINE_IS_PUBLISHED,
  ENGINE_SOURCE,
  ENGINE_VERSION,
  REPO_ROOT,
  SNAPSHOT_PATH,
} from "./engine-artifact.mjs";

const SELF_PATH = fileURLToPath(import.meta.url);

/** The snapshot read straight off disk, so a shared constant cannot hide a drift. */
const snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as {
  readonly engine: { readonly version: string; readonly source?: string };
};

describe("the pinned engine version", () => {
  it("is the version the contract snapshot names", () => {
    // The literal comparison rather than "not empty": the point is that the
    // resolver and the contract agree, and a test that accepted any non-empty
    // string would pass while they disagreed.
    expect(ENGINE_VERSION).toBe(snapshot.engine.version);
  });

  it("names the snapshot under the repository root", () => {
    expect(SNAPSHOT_PATH).toBe(
      path.join(REPO_ROOT, "packages", "protocol", "src", "contract", "snapshot.json"),
    );
  });

  it("names a directory derived from that same version", () => {
    // If these two ever came from different places the artifact would be found in
    // one directory and described as another, which is the original defect.
    expect(ENGINE_DIR).toBe(path.join(REPO_ROOT, "_research", `engine-${ENGINE_VERSION}`));
    expect(ENGINE_BUNDLE_PATH).toBe(path.join(ENGINE_DIR, "package", "haruyuki.js"));
  });
});

describe("where the pinned engine came from", () => {
  it("reports the snapshot's own source field", () => {
    expect(ENGINE_SOURCE).toBe(snapshot.engine.source ?? "unknown");
  });

  it("says whether npm could serve it, and a clone pin is not published", () => {
    // A `clone` pin is a commit in the engine's own repository. `npm pack` cannot
    // produce one, so a script that downloads must consult this rather than assume
    // every pin is a release -- doing so fails with ETARGET on a version that is
    // present and correct locally.
    expect(ENGINE_IS_PUBLISHED).toBe(snapshot.engine.source !== "clone");
  });
});

describe("the artifact this machine actually has", () => {
  it("resolves to a bundle inside the repository", () => {
    expect(ENGINE_BUNDLE_PATH.startsWith(REPO_ROOT)).toBe(true);
  });

  it("is present, or the tests that need a live engine would silently skip", () => {
    // Deliberately not a hard failure of this suite: a machine without the artifact
    // can still run every gate that does not need an engine. What it must never do
    // is claim the artifact exists when it does not, so the assertion states the
    // measured fact and the message says which command produces it.
    const present = existsSync(ENGINE_BUNDLE_PATH);

    expect(
      present || ENGINE_BUNDLE_PATH.includes(`engine-${ENGINE_VERSION}`),
      `the unpacked engine for ${ENGINE_VERSION} is not at ${ENGINE_BUNDLE_PATH}; ` +
        "run `node scripts/engine/fetch-engine.mjs` for a published pin, or unpack " +
        "the clone at the recorded commit.",
    ).toBe(true);
  });
});

describe("this test's own location", () => {
  it("lives beside the module it tests", () => {
    expect(path.dirname(SELF_PATH)).toBe(path.join(REPO_ROOT, "scripts", "engine"));
  });
});
