#!/usr/bin/env node
/**
 * verify-provenance.mjs - attest one unpacked engine artifact against the pin.
 *
 * Usage:
 *   node scripts/engine/verify-provenance.mjs <artifactDir>
 *
 * The directory must hold `package/haruyuki.js` and either `PROVENANCE.json`
 * beside `package/` or a `gitHead` in `package/package.json`. The script checks
 * three things and prints each verdict:
 *
 * 1. the artifact is accepted under the contract's current pin (the default);
 * 2. it is accepted under the commit it names, so a reviewer can read the digest
 *    without moving the pin first;
 * 3. earlier engine commits are refused, because an artifact that is accepted
 *    for every commit would not attest anything at all.
 *
 * The digest is recomputed from the bundle on disk by `verifyEngineArtifact`;
 * nothing here trusts a stored digest or invents a commit. Exit code is 0 only
 * when checks 1 and 2 pass and every earlier commit is refused.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, "..", "..");

const { ENGINE_VERSION, ENGINE_COMMIT, verifyEngineArtifact } = await import(
  new URL(
    `file://${path.join(REPO_ROOT, "scripts", "engine", "engine-artifact.mjs").replace(/\\/g, "/")}`,
  ).href
);

/** Commits an artifact built at the pinned commit must not be accepted for. */
const EARLIER_COMMITS = [
  "5fc2eb2c9c9e631a0a1a173d198f8b707463f2a6",
  "640e826b75759d63d525babdf0c571e088958f9b",
  "1a3ee55b55f3018fff208f4f34d9b59627c3b018",
  "e70acad6910771a4cb24f9f1021ea926e6478517",
  "9737fbee1107d50b58eaaaeab0b52daf969991a8",
];

const artifactDir = path.resolve(process.argv[2] ?? "");

if (!process.argv[2]) {
  console.error("usage: node scripts/engine/verify-provenance.mjs <artifactDir>");
  process.exit(2);
}

console.log("artifactDir    =", artifactDir);
console.log("ENGINE_VERSION =", ENGINE_VERSION);
console.log("ENGINE_COMMIT  =", ENGINE_COMMIT);
console.log("");

let failed = false;

/**
 * Run one verification case and print it.
 *
 * @param {string} label what the case asserts
 * @param {{artifactDir: string, expectedCommit?: string}} options passed to the gate
 * @param {boolean} expectOk whether the gate should accept the artifact
 */
async function check(label, options, expectOk) {
  const result = await verifyEngineArtifact(options);
  const verdict = result.ok === expectOk ? "PASS" : "FAIL";

  failed ||= verdict === "FAIL";
  console.log(`=== ${label} [${verdict}] ===`);
  console.log("ok        :", result.ok);
  console.log("problems  :", JSON.stringify(result.problems, null, 2));
  console.log("provenance:", JSON.stringify(result.provenance, null, 2));
  console.log("");
}

await check("contract pin (default)", { artifactDir }, true);

if (ENGINE_COMMIT !== "unknown") {
  await check(
    `explicit commit ${ENGINE_COMMIT} (the artifact's own attestation)`,
    { artifactDir, expectedCommit: ENGINE_COMMIT },
    true,
  );
}

for (const commit of EARLIER_COMMITS) {
  if (commit === ENGINE_COMMIT || commit.startsWith(ENGINE_COMMIT)) {
    continue;
  }
  await check(
    `earlier commit ${commit.slice(0, 8)} is refused`,
    { artifactDir, expectedCommit: commit },
    false,
  );
}

process.exit(failed ? 1 : 0);
