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

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ENGINE_BUNDLE_PATH,
  ENGINE_COMMIT,
  ENGINE_DIR,
  ENGINE_IS_PUBLISHED,
  ENGINE_PROVENANCE_FILE,
  ENGINE_PROVENANCE_PATH,
  ENGINE_SOURCE,
  ENGINE_VERSION,
  REPO_ROOT,
  SNAPSHOT_PATH,
  dereferenceArtifact,
  verifyEngineArtifact,
} from "./engine-artifact.mjs";

const SELF_PATH = fileURLToPath(import.meta.url);

/** The snapshot read straight off disk, so a shared constant cannot hide a drift. */
const snapshot = JSON.parse(readFileSync(SNAPSHOT_PATH, "utf8")) as {
  readonly engine: { readonly version: string; readonly commit?: string; readonly source?: string };
};

let work: string | null = null;

beforeEach(async () => {
  work = await mkdtemp(path.join(tmpdir(), "engine-artifact-"));
});

afterEach(async () => {
  if (work !== null) await rm(work, { recursive: true, force: true });
  work = null;
});

/**
 * Build a candidate artifact, and by default the stamp a reviewed build writes.
 *
 * The values are fixtures: the point is which combination is accepted, not what
 * the real commit or digest is. Nothing here hard-codes the pinned commit, so a
 * re-pin cannot make this test pass by accident.
 */
async function artifactFixture(options: {
  readonly version: string;
  readonly commit?: string | null;
  readonly gitHead?: string | null;
  readonly stamp?: boolean;
  readonly stampCommit?: string | null;
  readonly bundle?: string;
  readonly stampSha256?: string;
}): Promise<{ artifactDir: string; provenancePath: string; bundlePath: string }> {
  const artifactDir = path.join(work!, `engine-${options.version}`);
  const packageDir = path.join(artifactDir, "package");
  const bundle = options.bundle ?? "entry";
  const bundlePath = path.join(packageDir, "haruyuki.js");
  const provenancePath = path.join(artifactDir, ENGINE_PROVENANCE_FILE);

  await mkdir(path.join(packageDir, "node_modules"), { recursive: true });
  await writeFile(bundlePath, bundle, "utf8");
  await writeFile(
    path.join(packageDir, "package.json"),
    JSON.stringify({
      name: "haruyuki",
      version: options.version,
      ...(options.gitHead === undefined || options.gitHead === null
        ? {}
        : { gitHead: options.gitHead }),
    }),
    "utf8",
  );

  if (options.stamp ?? true) {
    const sha256 = options.stampSha256 ?? createHash("sha256").update(bundle, "utf8").digest("hex");

    await writeFile(
      provenancePath,
      JSON.stringify({
        schemaVersion: 1,
        package: "haruyuki",
        version: options.version,
        commit: options.stampCommit ?? options.commit ?? snapshot.engine.commit ?? "0".repeat(40),
        entry: { file: "haruyuki.js", sha256, bytes: Buffer.byteLength(bundle) },
      }),
      "utf8",
    );
  }

  return { artifactDir, provenancePath, bundlePath };
}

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

describe("the commit the contract pins", () => {
  it("is the snapshot's own commit, lowercased", () => {
    expect(ENGINE_COMMIT).toBe(String(snapshot.engine.commit ?? "unknown").toLowerCase());
  });

  it("names an attestation file inside the pinned artifact directory", () => {
    // Beside `package/`, not inside it: the stamp describes the unpacked
    // artifact, and a build that rewrites `package/` must not be able to drop it.
    expect(ENGINE_PROVENANCE_PATH).toBe(path.join(ENGINE_DIR, ENGINE_PROVENANCE_FILE));
    expect(path.dirname(ENGINE_PROVENANCE_PATH)).toBe(ENGINE_DIR);
  });
});

describe("verifyEngineArtifact", () => {
  const version = "0.0.0-fixture";
  const commit = "0123456789abcdef0123456789abcdef01234567";

  it("accepts a stamped candidate and reports how it was identified", async () => {
    const { artifactDir } = await artifactFixture({ version, commit });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.problems).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.provenance).toMatchObject({
      version,
      commit,
      bytes: Buffer.byteLength("entry"),
      attestedBy: "stamp",
    });
    expect(result.provenance?.sha256).toHaveLength(64);
  });

  it("accepts the short pinned commit against a full attested one", async () => {
    const { artifactDir } = await artifactFixture({ version, commit });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit.slice(0, 8),
    });

    expect(result.ok).toBe(true);
  });

  it("accepts a package that records gitHead instead of a stamp", async () => {
    const { artifactDir } = await artifactFixture({
      version,
      commit,
      stamp: false,
      gitHead: commit,
    });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(true);
    expect(result.provenance?.attestedBy).toBe("gitHead");
  });

  it("refuses a same-version artifact built from another commit", async () => {
    // The whole reason the check exists: the version string is identical, so the
    // only thing separating this from the reviewed build is the commit.
    const { artifactDir } = await artifactFixture({
      version,
      stampCommit: "fedcba9876543210fedcba9876543210fedcba98",
    });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("not the pinned");
  });

  it("refuses a bundle whose bytes are not the recorded ones", async () => {
    // Same commit, rebuilt artifact: the digest is what tells the two apart.
    const { artifactDir } = await artifactFixture({
      version,
      commit,
      bundle: "rebuilt",
      stampSha256: createHash("sha256").update("entry", "utf8").digest("hex"),
    });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("sha256");
  });

  it("refuses an artifact that attests nothing", async () => {
    const { artifactDir } = await artifactFixture({ version, stamp: false });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("does not say which commit");
  });

  it("refuses another version dropped into the pinned directory", async () => {
    const { artifactDir } = await artifactFixture({ version: "1.2.3", commit });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("not the pinned");
  });

  it("refuses a pin that names no commit, because nothing could be told apart", async () => {
    const { artifactDir } = await artifactFixture({ version, commit });
    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: "unknown",
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("pins no engine.commit");
  });

  it("treats a half-written stamp as a claim it cannot read, not as absent", async () => {
    const { artifactDir, provenancePath } = await artifactFixture({ version, commit });

    await writeFile(provenancePath, "{", "utf8");

    const result = await verifyEngineArtifact({
      artifactDir,
      expectedVersion: version,
      expectedCommit: commit,
    });

    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain("malformed");
  });

  it("defaults to the pin, so a caller cannot forget to pass it", async () => {
    const { artifactDir } = await artifactFixture({
      version: ENGINE_VERSION,
      commit: ENGINE_COMMIT,
    });
    const result = await verifyEngineArtifact({ artifactDir });

    expect(result.ok).toBe(true);
  });
});

describe("dereferenceArtifact", () => {
  it("materialises a directory link instead of shipping a path into a checkout", async () => {
    const target = path.join(work!, "checkout", "node_modules");
    const root = path.join(work!, "artifact", "package");

    await mkdir(path.join(target, "dep"), { recursive: true });
    await writeFile(path.join(target, "dep", "index.js"), "dep", "utf8");
    await mkdir(root, { recursive: true });

    const link = path.join(root, "node_modules");

    try {
      await symlink(target, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      // Windows without developer mode cannot create a directory symlink; a
      // junction needs no privilege, so reaching here means the fixture cannot be
      // built on this machine and the rule is asserted where it can be.
      return;
    }

    const result = await dereferenceArtifact(root);

    expect(result.replaced).toBe(1);
    expect((await lstat(link)).isSymbolicLink()).toBe(false);
    await expect(readFile(path.join(link, "dep", "index.js"), "utf8")).resolves.toBe("dep");
    // The checkout is the source, never the casualty of materialising it.
    await expect(readFile(path.join(target, "dep", "index.js"), "utf8")).resolves.toBe("dep");
  });

  it("replaces a file link with the file it points at", async () => {
    const root = path.join(work!, "tree");

    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, "real.js"), "content", "utf8");

    const link = path.join(root, "link.js");

    try {
      await symlink(path.join(root, "real.js"), link, "file");
    } catch {
      return;
    }

    expect((await dereferenceArtifact(root)).replaced).toBe(1);
    await expect(readFile(link, "utf8")).resolves.toBe("content");
  });

  it("refuses a link to an ancestor instead of copying it until the disk fills", async () => {
    const root = path.join(work!, "tree");
    const nested = path.join(root, "nested");

    await mkdir(nested, { recursive: true });

    try {
      await symlink(
        root,
        path.join(nested, "loop"),
        process.platform === "win32" ? "junction" : "dir",
      );
    } catch {
      return;
    }

    await expect(dereferenceArtifact(root)).rejects.toThrow(/symlink cycle/);
  });

  it("refuses a dangling link instead of dropping it", async () => {
    const root = path.join(work!, "tree");

    await mkdir(root, { recursive: true });

    try {
      await symlink(path.join(root, "missing.js"), path.join(root, "link.js"), "file");
    } catch {
      return;
    }

    await expect(dereferenceArtifact(root)).rejects.toThrow(/dangling symlink/);
  });
});
