/**
 * shots-compare.mjs - pair a fresh capture with a recorded baseline, honestly.
 *
 * Two images are the same or they are not: the comparison is bytes, not a
 * tolerance. A tolerance would need a threshold nobody can defend ("two pixels
 * of anti-aliasing is fine, three is a bug") and it would hide the one-pixel
 * border a reviewer is looking for. Exact bytes is correct for images taken on
 * one machine with one browser, and it is wrong across browsers - which is why
 * the browser version is recorded next to the images and checked before any
 * file is compared. A changed browser version makes every image differ for a
 * reason that is not this repository's code; treating that as a regression
 * would report thirty false differences and teach the reader to ignore them.
 *
 * Pairing is by file name, never by position: the capture plan is ordered, but
 * an image that gains or loses a state shifts every index after it, so index
 * pairing would compare a light empty state with a dark error state. The plan
 * name is the identity; the directory listing only says which names exist.
 *
 * This module has no browser dependency: it takes directory paths and the
 * capture plan, so every rule here is testable on a machine without Edge.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** The manifest every capture writes beside the images. */
export const MANIFEST_NAME = "manifest.json";

/** The only manifest shape this module reads. */
export const MANIFEST_SCHEMA_VERSION = 1;

/**
 * @typedef {object} Pairing
 * @property {string} name file name shared by the plan, the baseline and the capture
 * @property {boolean} planned true when the capture plan produces this name
 * @property {boolean} inBaseline true when the baseline directory holds it
 * @property {boolean} inCapture true when the fresh capture wrote it
 */

/**
 * @typedef {object} ComparisonEntry
 * @property {string} name file name
 * @property {"same"|"different"|"missing"|"extra"} status
 * @property {string} note one short clause for the per-file line, "" when obvious
 */

/**
 * Every PNG name in a directory, sorted.
 *
 * A missing directory is an empty list rather than an error: a capture that
 * failed before writing anything has every planned image `missing`, which is
 * the useful report, and the caller decides separately whether the baseline was
 * usable at all. Only `.png` counts - the manifest sits in the same directory
 * and is not an image.
 *
 * @param {string} dir directory
 * @returns {string[]}
 */
export function imageNames(dir) {
  let entries;

  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }

  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".png"))
    .map((entry) => entry.name)
    .sort();
}

/**
 * Pair the plan with the two directory listings, by name.
 *
 * Planned names keep the plan's order (a report reads like the plan); names that
 * only one directory holds are appended sorted, so the output is stable however
 * the filesystem orders a directory.
 *
 * @param {string[]} planNames names the capture plan produces
 * @param {string[]} baselineNames names present in the baseline
 * @param {string[]} captureNames names present in the fresh capture
 * @returns {Pairing[]}
 */
export function pairShots(planNames, baselineNames, captureNames) {
  const planned = new Set(planNames);
  const baseline = new Set(baselineNames);
  const capture = new Set(captureNames);

  /** @type {Pairing[]} */
  const pairings = planNames.map((name) => ({
    name,
    planned: true,
    inBaseline: baseline.has(name),
    inCapture: capture.has(name),
  }));

  const extras = [...new Set([...baselineNames, ...captureNames])]
    .filter((name) => !planned.has(name))
    .sort();

  for (const name of extras) {
    pairings.push({
      name,
      planned: false,
      inBaseline: baseline.has(name),
      inCapture: capture.has(name),
    });
  }

  return pairings;
}

/**
 * Compare a fresh capture directory against a baseline directory.
 *
 * The bytes are read only for names both directories hold; a name one side
 * lacks is a `missing` line naming the side, and a name outside the plan is
 * `extra`. The baseline directory is only ever read.
 *
 * @param {{ shots: Array<{ name: string }>, baselineDir: string, captureDir: string }} input
 *   the capture plan and the two directories
 * @returns {ComparisonEntry[]}
 */
export function compareCaptures({ shots, baselineDir, captureDir }) {
  const pairings = pairShots(
    shots.map((shot) => shot.name),
    imageNames(baselineDir),
    imageNames(captureDir),
  );

  return pairings.map((pairing) => {
    if (!pairing.planned) {
      return {
        name: pairing.name,
        status: /** @type {const} */ ("extra"),
        note: pairing.inBaseline
          ? "not in the capture plan; only in the baseline"
          : "not in the capture plan; only in the capture",
      };
    }

    if (!pairing.inBaseline && !pairing.inCapture) {
      return {
        name: pairing.name,
        status: /** @type {const} */ ("missing"),
        note: "absent from both the baseline and the capture",
      };
    }

    if (!pairing.inBaseline) {
      return {
        name: pairing.name,
        status: /** @type {const} */ ("missing"),
        note: "absent from the baseline",
      };
    }

    if (!pairing.inCapture) {
      return {
        name: pairing.name,
        status: /** @type {const} */ ("missing"),
        note: "absent from the capture",
      };
    }

    const same = readFileSync(path.join(baselineDir, pairing.name)).equals(
      readFileSync(path.join(captureDir, pairing.name)),
    );

    return {
      name: pairing.name,
      status: /** @type {const} */ (same ? "same" : "different"),
      note: same ? "" : "bytes differ",
    };
  });
}

/**
 * One line per compared file, in the gate style: status first, then the name.
 *
 * @param {ComparisonEntry} entry a comparison entry
 * @returns {string}
 */
export function comparisonLine(entry) {
  const suffix = entry.note === "" ? "" : `  (${entry.note})`;

  return `${entry.status.padEnd(9)} ${entry.name}${suffix}`;
}

/**
 * Count the statuses and describe the run in one line.
 *
 * @param {ComparisonEntry[]} entries the comparison
 * @param {{ baselineDir: string, captureDir: string }} directories the two roots
 * @returns {string}
 */
export function comparisonSummary(entries, { baselineDir, captureDir }) {
  const counts = { same: 0, different: 0, missing: 0, extra: 0 };

  for (const entry of entries) {
    counts[entry.status] += 1;
  }

  return (
    `compared ${entries.length} image(s) against ${baselineDir}: ` +
    `${counts.same} same, ${counts.different} different, ` +
    `${counts.missing} missing, ${counts.extra} extra (capture in ${captureDir})`
  );
}

/**
 * 0 when every planned image is byte-identical, 1 otherwise.
 *
 * A missing or extra image is a difference: the baseline no longer describes
 * what this tree produces, whether the bytes moved or the name did.
 *
 * @param {ComparisonEntry[]} entries the comparison
 * @returns {0 | 1}
 */
export function comparisonExitCode(entries) {
  return entries.every((entry) => entry.status === "same") ? 0 : 1;
}

/**
 * Copy each differing pair into a report directory for a person to look at.
 *
 * The pair is named `<image>-baseline.png` and `<image>-capture.png`; the
 * baseline directory is only read, because a comparison that could rewrite its
 * own reference is not a comparison. Returns the names copied so the caller can
 * print the count.
 *
 * @param {ComparisonEntry[]} entries the comparison
 * @param {{ baselineDir: string, captureDir: string, reportDir: string }} directories
 * @returns {string[]}
 */
export function copyDifferences(entries, { baselineDir, captureDir, reportDir }) {
  const differing = entries.filter((entry) => entry.status === "different");

  // An identical run leaves no directory behind: an empty report is noise that
  // reads like something was copied.
  if (differing.length === 0) {
    return [];
  }

  mkdirSync(reportDir, { recursive: true });

  /** @type {string[]} */
  const copied = [];

  for (const entry of differing) {
    const stem = entry.name.replace(/\.png$/i, "");

    copyFileSync(path.join(baselineDir, entry.name), path.join(reportDir, `${stem}-baseline.png`));
    copyFileSync(path.join(captureDir, entry.name), path.join(reportDir, `${stem}-capture.png`));
    copied.push(entry.name);
  }

  return copied;
}

/**
 * Build the manifest a capture writes next to its images.
 *
 * `browser.version` is the value that decides whether a later comparison may
 * judge anything, so it is recorded unmodified. The viewport and scale are here
 * because an image is only comparable at the configuration that produced it.
 *
 * @param {{ browserVersion: string, viewport: { width: number, height: number }, deviceScaleFactor: number, shotCount: number }} input
 *   what the run used
 * @returns {Record<string, unknown>}
 */
export function buildManifest({ browserVersion, viewport, deviceScaleFactor, shotCount }) {
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    generator: "scripts/ui-e2e/shots.mjs",
    browser: { name: "Microsoft Edge", engine: "chromium", version: browserVersion },
    viewport: { width: viewport.width, height: viewport.height },
    deviceScaleFactor,
    shots: shotCount,
  };
}

/**
 * Write the manifest into a capture directory.
 *
 * @param {string} dir capture directory
 * @param {Record<string, unknown>} manifest manifest to write
 * @returns {void}
 */
export function writeManifest(dir, manifest) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, MANIFEST_NAME), `${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * Read a baseline's recorded browser version.
 *
 * `version: null` plus a `problem` means the directory cannot be used as a
 * baseline at all - missing directory, missing manifest, or a manifest this
 * version does not understand. The caller turns that into exit 2, never into a
 * report of thirty missing images.
 *
 * @param {string} dir baseline directory
 * @returns {{ version: string | null, problem: string | null }}
 */
export function readBaseline(dir) {
  const file = path.join(dir, MANIFEST_NAME);

  if (!existsSync(file)) {
    return {
      version: null,
      problem: `no ${MANIFEST_NAME} in ${dir}; capture a baseline with: node scripts/ui-e2e/shots.mjs --out <dir>`,
    };
  }

  let raw;

  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return { version: null, problem: `${path.join(dir, MANIFEST_NAME)} is not JSON` };
  }

  const browser = typeof raw === "object" && raw !== null ? raw.browser : undefined;
  const version = typeof browser === "object" && browser !== null ? browser.version : undefined;

  if (
    raw?.schemaVersion !== MANIFEST_SCHEMA_VERSION ||
    typeof version !== "string" ||
    version === ""
  ) {
    return {
      version: null,
      problem: `${path.join(dir, MANIFEST_NAME)} is not a schema ${MANIFEST_SCHEMA_VERSION} capture manifest`,
    };
  }

  return { version, problem: null };
}

/**
 * Describe why a recorded version cannot be compared with this run's, or null.
 *
 * A version mismatch is not a failure of the tree under test and not a
 * difference between two images; it is the comparison refusing to judge. The
 * message names both versions so a reader can see it was the environment.
 *
 * @param {string} recorded version in the baseline manifest
 * @param {string} current version this run used
 * @returns {string | null}
 */
export function browserVersionMismatch(recorded, current) {
  if (recorded === current) {
    return null;
  }

  return `the baseline was recorded with Microsoft Edge ${recorded}, this run used ${current}`;
}
