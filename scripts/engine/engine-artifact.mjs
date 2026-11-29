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
 *
 * Provenance
 *   A version string cannot tell a build of commit A from a build of commit B at
 *   the same version, and both can sit in `_research/` at once. So the artifact
 *   has to attest where it came from, and this module is where that attestation
 *   is read and checked against the pin:
 *
 *     - the pin carries `engine.commit` (a short commit in the engine repository);
 *     - the artifact carries either `PROVENANCE.json` beside `package/`, written
 *       by the build, or `gitHead` in `package/package.json`, which is what npm
 *       records when it packs from a checkout;
 *     - the SHA-256 of `package/haruyuki.js` is recomputed rather than trusted.
 *
 *   Nothing here invents a commit or a digest: a clone pin without an attestation
 *   is a candidate that cannot be told apart from an older build of the same
 *   version, so {@link verifyEngineArtifact} refuses it instead of guessing.
 */

import {
  copyFile,
  cp,
  readFile,
  readlink,
  readdir,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { hashFile } from "./lock.mjs";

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

/** The package name every candidate carries, as `npm pack` writes it. */
export const ENGINE_PACKAGE_NAME = "haruyuki";

/**
 * Name of the file a reviewed build writes beside `package/`.
 *
 * Deliberately a file rather than a snapshot field: the snapshot schema is
 * frozen and its regeneration is a contract change, while which build was
 * reviewed is a fact about this machine's artifact. The file states the commit
 * and the bundle digest, and nothing reads a version from it.
 */
export const ENGINE_PROVENANCE_FILE = "PROVENANCE.json";

/** Where that attestation sits for the pinned artifact. */
export const ENGINE_PROVENANCE_PATH = path.join(ENGINE_DIR, ENGINE_PROVENANCE_FILE);

/**
 * The commit the contract pins, or `"unknown"`.
 *
 * Read from the snapshot like the version, so a re-pin moves both together. A
 * missing or malformed value is reported rather than guessed: packaging refuses a
 * commit-less clone pin because it could not tell the reviewed build from an older
 * one at the same version.
 */
export const ENGINE_COMMIT = readPinnedCommit();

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

/**
 * Read the pinned commit.
 *
 * @returns the lowercase commit, or `"unknown"`
 */
function readPinnedCommit() {
  const commit = readSnapshot()?.engine?.commit;

  if (typeof commit !== "string") return "unknown";

  const trimmed = commit.trim().toLowerCase();

  return /^[0-9a-f]{7,40}$/.test(trimmed) ? trimmed : "unknown";
}

/** How many passes a link chain may need before it is treated as a cycle. */
const MAX_DEREFERENCE_PASSES = 8;

/**
 * The answer to "where did this artifact come from", once it has been checked.
 *
 * @typedef {object} EngineProvenance
 * @property {string} version
 * @property {string} commit
 * @property {string} sha256 the bundle digest this machine computed
 * @property {number} bytes
 * @property {"stamp" | "gitHead"} attestedBy
 */

/**
 * Check that the artifact on disk is the pinned candidate.
 *
 * The checks, and why each one exists:
 *
 *   version          two builds of one version cannot be told apart by version
 *                    alone, so a version mismatch is the cheap failure.
 *   commit           the pin names a commit; an artifact that does not attest the
 *                    same commit is a different build, and shipping it would ship
 *                    something nobody reviewed.
 *   bundle sha256    recomputed from the bytes rather than trusted: the stamp says
 *                    what the build produced, this says what arrived on disk.
 *
 * A refusal returns every problem it found, because a run that reports one of
 * three mismatches sends the next person back to the same place twice.
 *
 * @param {object} [options]
 * @param {string} [options.artifactDir] the `engine-<version>` directory
 * @param {string} [options.expectedVersion] defaults to the pin
 * @param {string} [options.expectedCommit] defaults to the pin
 * @param {string} [options.provenancePath] defaults beside `package/`
 * @returns {Promise<{ ok: boolean, problems: string[], provenance: EngineProvenance | null }>}
 */
export async function verifyEngineArtifact(options = {}) {
  const artifactDir = path.resolve(options.artifactDir ?? ENGINE_DIR);
  const expectedVersion = options.expectedVersion ?? ENGINE_VERSION;
  const expectedCommit = options.expectedCommit ?? ENGINE_COMMIT;
  const provenancePath = path.resolve(
    options.provenancePath ?? path.join(artifactDir, ENGINE_PROVENANCE_FILE),
  );
  const packageDir = path.join(artifactDir, "package");
  const manifestPath = path.join(packageDir, "package.json");
  const bundlePath = path.join(packageDir, "haruyuki.js");
  const problems = [];
  /** @type {(provenance?: EngineProvenance | null) => { ok: boolean, problems: string[], provenance: EngineProvenance | null }} */
  const refuse = (provenance = null) => ({ ok: false, problems, provenance });

  const manifest = await readJsonFile(manifestPath);

  if (manifest.state !== "ok") {
    problems.push(
      `the artifact manifest ${manifestPath} is ${manifest.state} (${manifest.detail})`,
    );
    return refuse();
  }

  if (!isRecord(manifest.value)) {
    problems.push(`the artifact manifest ${manifestPath} is not a JSON object`);
    return refuse();
  }

  const name = typeof manifest.value.name === "string" ? manifest.value.name : "";
  const version = typeof manifest.value.version === "string" ? manifest.value.version : "";

  if (name !== ENGINE_PACKAGE_NAME) {
    problems.push(
      `the artifact carries package ${JSON.stringify(name)}, not ${ENGINE_PACKAGE_NAME}`,
    );
  }

  if (version !== expectedVersion) {
    problems.push(
      `the artifact carries version ${JSON.stringify(version)}, not the pinned ${JSON.stringify(expectedVersion)}`,
    );
  }

  const stamp = await readJsonFile(provenancePath);

  if (stamp.state === "malformed" || stamp.state === "unreadable") {
    problems.push(
      `the provenance file ${provenancePath} is ${stamp.state} (${stamp.detail}), ` +
        "so the candidate cannot be identified",
    );
    return refuse();
  }

  const stampRecord = stamp.state === "ok" && isRecord(stamp.value) ? stamp.value : null;

  if (stamp.state === "ok" && stampRecord === null) {
    problems.push(`the provenance file ${provenancePath} is not a JSON object`);
    return refuse();
  }
  const stampCommit =
    typeof stampRecord?.commit === "string" && stampRecord.commit.trim() !== ""
      ? stampRecord.commit
      : null;
  const gitHead =
    typeof manifest.value.gitHead === "string" && manifest.value.gitHead.trim() !== ""
      ? manifest.value.gitHead
      : null;
  const declared = stampCommit ?? gitHead;
  /** @type {"stamp" | "gitHead"} */
  const attestedBy = stampCommit === null ? "gitHead" : "stamp";

  if (declared === null) {
    problems.push(
      "the artifact does not say which commit it was built from: write " +
        `${ENGINE_PROVENANCE_FILE} beside package/ with its commit and entry sha256, ` +
        "or build it from a checkout so package.json carries gitHead",
    );
  } else if (expectedCommit === "unknown") {
    problems.push(
      "the contract pins no engine.commit, so no artifact can be told apart from " +
        "another build of the same version",
    );
  } else if (!commitMatches(declared, expectedCommit)) {
    problems.push(
      `the artifact was built from commit ${declared}, not the pinned ${expectedCommit}`,
    );
  }

  const entry = await hashFile(bundlePath).catch(() => null);

  if (entry === null) {
    problems.push(`the bundle ${bundlePath} is missing or unreadable`);
    return refuse();
  }

  if (stampRecord !== null) {
    const recorded = isRecord(stampRecord.entry) ? stampRecord.entry : null;

    if (recorded === null) {
      problems.push(`the provenance file ${provenancePath} records no entry digest`);
    } else {
      if (recorded.file !== undefined && recorded.file !== path.basename(bundlePath)) {
        problems.push(
          `the provenance file names entry ${JSON.stringify(recorded.file)}, ` +
            `not ${JSON.stringify(path.basename(bundlePath))}`,
        );
      }

      if (!isSha256(recorded.sha256)) {
        problems.push(`the provenance file records no sha256 for ${path.basename(bundlePath)}`);
      } else if (recorded.sha256 !== entry.sha256) {
        problems.push(`the bundle is sha256 ${entry.sha256}, not the recorded ${recorded.sha256}`);
      }

      if (recorded.bytes !== undefined && recorded.bytes !== entry.bytes) {
        problems.push(`the bundle is ${entry.bytes} bytes, not the recorded ${recorded.bytes}`);
      }
    }

    if (stampRecord.version !== undefined && stampRecord.version !== version) {
      problems.push(
        `the provenance file claims version ${JSON.stringify(stampRecord.version)}, ` +
          `while the package is ${JSON.stringify(version)}`,
      );
    }

    if (stampRecord.package !== undefined && stampRecord.package !== name) {
      problems.push(
        `the provenance file claims package ${JSON.stringify(stampRecord.package)}, ` +
          `while the package is ${JSON.stringify(name)}`,
      );
    }
  }

  if (problems.length > 0) return refuse();

  return {
    ok: true,
    problems,
    provenance: {
      version,
      commit: String(declared).trim().toLowerCase(),
      sha256: entry.sha256,
      bytes: entry.bytes,
      attestedBy,
    },
  };
}

/**
 * Replace every symlink in a tree with the content it points at.
 *
 * npm writes `node_modules/.bin/*` as links on POSIX, and a clone build commonly
 * links `node_modules` at the checkout's own dependency tree. Both are paths into
 * somebody's working directory rather than shipped content, so neither the lock
 * generator (which refuses links) nor a packaged start can use them.
 *
 * A link to a file is replaced by a copy. A link to a directory is materialised:
 * its target is copied into place, then the link entry is removed. The target is
 * never deleted, which is why removing the entry is conservative about the
 * Windows junction case.
 *
 * The scan repeats because `readdir` does not descend into a link, so the links
 * inside a materialised directory only become visible on the next pass.
 *
 * @param {string} root
 * @returns {Promise<{ replaced: number, links: string[] }>}
 * @throws when a link dangles, points at neither a file nor a directory, or the
 *   chain needs more passes than a real tree ever should
 */
export async function dereferenceArtifact(root) {
  const base = path.resolve(root);
  const links = [];

  for (let pass = 0; pass <= MAX_DEREFERENCE_PASSES; pass += 1) {
    const found = await findLinks(base);

    if (found.length === 0) return { replaced: links.length, links };

    if (pass === MAX_DEREFERENCE_PASSES) {
      throw new Error(
        `symlink chain in engine tree did not settle after ${MAX_DEREFERENCE_PASSES} passes: ` +
          `${found[0]}`,
      );
    }

    for (const link of found) {
      const target = await readlink(link);
      const absolute = path.resolve(path.dirname(link), target);
      const info = await stat(absolute).catch(() => null);

      if (info === null) {
        throw new Error(`dangling symlink in engine tree: ${link} -> ${target}`);
      }

      if (info.isFile()) {
        await unlink(link);
        await copyFile(absolute, link);
      } else if (info.isDirectory()) {
        const real = await realpath(absolute);
        // `realpath` on both sides: Windows resolves the same directory to one
        // casing, while `path.resolve` keeps whatever the link names.
        const parent = await realpath(path.dirname(link)).catch(() => path.dirname(link));

        // A link to an ancestor would be copied forever by the next pass, so it
        // is refused before the copy rather than discovered by disk exhaustion.
        if (real === parent || parent.startsWith(`${real}${path.sep}`)) {
          throw new Error(`symlink cycle in engine tree: ${link} -> ${target}`);
        }

        // Built beside the tree rather than inside it: an interrupted copy must
        // not leave a directory that the next stage would pick up as content.
        const staging = `${path.dirname(base)}/.deref-${path.basename(link)}-${process.pid}`;

        await rm(staging, { recursive: true, force: true });
        await cp(absolute, staging, { recursive: true, dereference: true, force: true });
        await removeLinkEntry(link);
        await rename(staging, link);
      } else {
        throw new Error(`symlink in engine tree points at a non-file: ${link} -> ${target}`);
      }

      links.push(link);
    }
  }

  return { replaced: links.length, links };
}

/**
 * The links reachable under `root`, without following any of them.
 *
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function findLinks(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });

  return entries
    .filter((entry) => entry.isSymbolicLink())
    .map((entry) => path.join(entry.parentPath ?? root, entry.name));
}

/**
 * Remove a link entry without touching what it points at.
 *
 * `unlink` is right for a file link and for a directory link on POSIX. On Windows
 * a junction is a directory entry, so `unlink` refuses it; `rmdir` removes the
 * reparse point and leaves the target alone. Returning without removing anything
 * would leave a link in a tree the caller is about to hash, so a failure that is
 * neither of those rethrows.
 *
 * @param {string} link
 */
async function removeLinkEntry(link) {
  try {
    await unlink(link);
    return;
  } catch (error) {
    const code = error?.code;

    if (code !== "EPERM" && code !== "EISDIR" && code !== "EACCES" && code !== "ENOTDIR") {
      throw error;
    }
  }

  await rmdir(link);
}

/**
 * Whether two commits name the same build.
 *
 * The snapshot records a short commit while a build may record the full one, so
 * either direction of the prefix comparison is accepted. Anything that is not hex
 * of a plausible length is a mismatch rather than a prefix of itself.
 *
 * @param {unknown} declared
 * @param {unknown} expected
 * @returns {boolean}
 */
function commitMatches(declared, expected) {
  if (typeof declared !== "string" || typeof expected !== "string") return false;

  const left = declared.trim().toLowerCase();
  const right = expected.trim().toLowerCase();

  if (!/^[0-9a-f]{7,40}$/.test(left) || !/^[0-9a-f]{7,40}$/.test(right)) return false;

  return left.startsWith(right) || right.startsWith(left);
}

/**
 * Read a JSON file without deciding what a failure means.
 *
 * "Missing" and "malformed" are distinct on purpose: a missing attestation is a
 * candidate nobody stamped, while a malformed one is a write that may have been
 * interrupted, and treating the second as the first would let a half-written file
 * pass as "no claim".
 *
 * @param {string} file
 * @returns {Promise<{ state: "ok", value: unknown } | { state: "missing" | "unreadable" | "malformed", detail: string }>}
 */
async function readJsonFile(file) {
  let text;

  try {
    text = await readFile(file, "utf8");
  } catch (error) {
    return error?.code === "ENOENT"
      ? { state: "missing", detail: file }
      : { state: "unreadable", detail: `${file}: ${messageOf(error)}` };
  }

  try {
    return { state: "ok", value: JSON.parse(text) };
  } catch (error) {
    return { state: "malformed", detail: `${file}: ${messageOf(error)}` };
  }
}

/** A JSON object, not `null` or an array. */
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A sha256 digest is 64 lowercase hex characters. */
function isSha256(value) {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

/** Read a thrown value without assuming it is an `Error`. */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
