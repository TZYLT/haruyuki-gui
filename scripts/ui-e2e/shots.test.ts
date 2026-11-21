/**
 * The capture harness, tested for everything that does not need a browser.
 *
 * What can be checked without a browser is checked here, on every run: the plan
 * (which images, in which order, under which names), the path mapping, the summary
 * format, the PNG header reader, the argument parser, and the whole baseline
 * comparison (pairing by name, byte equality, missing/extra, the browser-version
 * refusal). Those are the parts whose failure is silent -- a renamed file or a
 * matrix that quietly lost a combination still produces a green capture, and a
 * baseline package would then compare two different things.
 *
 * The browser half is deliberately not faked: a test that mocks a screenshot
 * proves nothing about a screenshot. What is provable here is the other half of
 * the contract -- that a machine without a browser is reported as "not run" with
 * exit code 2, rather than skipped into a green run. That check forces the case
 * with `--edge`, so it holds on a machine that has a browser and on one that does
 * not.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  EDGE_CANDIDATES,
  locateEdge,
  mergeRects,
  parseShotArgs,
  readPngSize,
  renderMatrix,
  shotLine,
  shotMatrix,
  shotPath,
  STATES,
  THEMES,
  DENSITIES,
} from "./shots.mjs";
import {
  browserVersionMismatch,
  buildManifest,
  compareCaptures,
  comparisonExitCode,
  comparisonLine,
  comparisonSummary,
  copyDifferences,
  imageNames,
  MANIFEST_NAME,
  pairShots,
  readBaseline,
  writeManifest,
} from "./shots-compare.mjs";

/** Two different byte strings that are not valid PNGs: the comparison is bytes. */
const IMAGE_A = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
const IMAGE_B = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02]);

/** Directories created by a test, removed afterwards. */
const createdDirs: string[] = [];

/**
 * Create a fresh directory with the given images and return its path.
 *
 * @param images file name to bytes
 * @returns absolute directory
 */
function makeDir(images: Record<string, Buffer | string>): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "haruyuki-shots-"));

  createdDirs.push(dir);

  for (const [name, bytes] of Object.entries(images)) {
    writeFileSync(path.join(dir, name), bytes);
  }

  return dir;
}

/**
 * A capture plan of bare shot objects; the comparison only reads the name.
 *
 * @param names image names
 * @returns the plan
 */
function plan(names: string[]): Array<{ name: string }> {
  return names.map((name) => ({ name }));
}

/**
 * Remove every directory this file created.
 *
 * @returns void
 */
function cleanup(): void {
  for (const dir of createdDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(cleanup);

/** The script the two spawn checks run, relative to the repository root. */
const SCRIPT = path.join("scripts", "ui-e2e", "shots.mjs");

/**
 * Build a 24-byte PNG header: signature, IHDR length, chunk type and the size.
 *
 * @param width pixel width
 * @param height pixel height
 * @returns the header bytes
 */
function pngHeader(width: number, height: number): Buffer {
  const header = Buffer.alloc(24);

  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write("IHDR", 12, "latin1");
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);

  return header;
}

describe("the shot matrix", () => {
  it("captures every theme and density as one page load", () => {
    const renders = renderMatrix();

    expect(renders).toHaveLength(6);

    // Written as literals rather than derived from the lists: a combination that
    // disappeared has to fail here, and a derived count would follow it silently.
    expect(THEMES).toEqual(["light", "dark"]);
    expect(DENSITIES).toEqual(["s", "m", "l"]);
    expect(STATES).toEqual(["empty", "loading", "success", "error"]);
  });

  it("names the axes in the query it asks the entry for", () => {
    for (const render of renderMatrix()) {
      expect(render.query).toBe(
        `?theme=${render.theme}&contrast=${render.contrast}&fontScale=${render.density}`,
      );
    }

    const queries = renderMatrix().map((render: { query: string }) => render.query);

    expect(queries[0]).toBe("?theme=light&contrast=normal&fontScale=s");
    expect(queries[5]).toBe("?theme=dark&contrast=normal&fontScale=l");
    expect(new Set(queries).size).toBe(queries.length);
  });

  it("takes one whole-page image and four state images per combination", () => {
    for (const render of renderMatrix()) {
      expect(render.shots).toHaveLength(1 + STATES.length);

      const [page, ...states] = render.shots;

      expect(page).toBeDefined();
      expect(page?.kind).toBe("gallery");
      expect(page?.state).toBeUndefined();
      expect(states.map((shot) => shot.state)).toEqual(STATES);
      expect(states.every((shot) => shot.kind === "state")).toBe(true);
    }
  });

  it("produces thirty images with unique names that carry every axis", () => {
    const shots = shotMatrix();

    expect(shots).toHaveLength(30);
    expect(new Set(shots.map((shot: { name: string }) => shot.name)).size).toBe(shots.length);

    for (const shot of shots) {
      // The name is the only thing a later comparison has to go on, so each of the
      // three axes has to be readable from it.
      expect(shot.name).toContain(`-${shot.theme}-${shot.contrast}-${shot.density}.png`);

      if (shot.kind === "gallery") {
        expect(shot.name).toBe(`gallery-${shot.theme}-${shot.contrast}-${shot.density}.png`);
      } else {
        expect(shot.name).toBe(
          `state-${shot.state}-${shot.theme}-${shot.contrast}-${shot.density}.png`,
        );
      }
    }
  });

  it("keeps the plan stable across two calls", () => {
    expect(JSON.stringify(renderMatrix())).toBe(JSON.stringify(renderMatrix()));
  });
});

describe("the output paths", () => {
  it("maps every shot into the output directory by its own name", () => {
    const outDir = path.join(os.tmpdir(), "haruyuki-ui-shots-test");

    for (const shot of shotMatrix()) {
      const target = shotPath(outDir, shot);

      expect(path.dirname(target)).toBe(outDir);
      expect(path.basename(target)).toBe(shot.name);
    }
  });
});

describe("the summary line", () => {
  it("prints the name, the pixel size, the byte size and the digest", () => {
    const line = shotLine({
      name: "state-empty-dark-normal-l.png",
      width: 250,
      height: 722,
      bytes: 15471,
      sha256: "4f".repeat(32),
    });

    expect(line).toBe(
      `state-empty-dark-normal-l.png  250x722  15471 bytes  sha256 ${"4f".repeat(32)}`,
    );
  });
});

describe("the PNG header reader", () => {
  it("reads the size from the header", () => {
    expect(readPngSize(pngHeader(1280, 1693))).toEqual({ width: 1280, height: 1693 });
  });

  it("rejects a buffer that is not a PNG", () => {
    expect(() => readPngSize(Buffer.from("not an image at all"))).toThrow(/not a PNG/);
  });

  it("rejects a PNG whose first chunk is not IHDR", () => {
    const header = pngHeader(10, 10);

    header.write("IDAT", 12, "latin1");

    expect(() => readPngSize(header)).toThrow(/IHDR/);
  });
});

describe("merging the rectangles of a state column", () => {
  it("returns the box that contains all of them", () => {
    const band = mergeRects([
      { x: 100, y: 200, width: 250, height: 40 },
      { x: 100.5, y: 245, width: 249.5, height: 300 },
    ]);

    // Floored origin, ceiled edges: a clip that rounded the other way would cut a
    // border off the image.
    expect(band).toEqual({ x: 100, y: 200, width: 250, height: 345 });
  });

  it("has nothing to merge when there is nothing to merge", () => {
    expect(mergeRects([])).toBeNull();
  });
});

describe("the argument parser", () => {
  it("defaults to a directory under the OS temp directory", () => {
    const args = parseShotArgs([]);

    expect(args.headful).toBe(false);
    expect(args.edge).toBeUndefined();
    expect(args.out).toBe(path.join(os.tmpdir(), "haruyuki-ui-shots"));
  });

  it("accepts --out as a pair and as an assignment", () => {
    expect(parseShotArgs(["--out", "tmp/shots"]).out).toBe(path.resolve("tmp/shots"));
    expect(parseShotArgs(["--out=tmp/other"]).out).toBe(path.resolve("tmp/other"));
  });

  it("accepts --headful and --edge", () => {
    const args = parseShotArgs(["--headful", "--edge", "D:/browsers/msedge.exe"]);

    expect(args.headful).toBe(true);
    expect(args.edge).toBe(path.resolve("D:/browsers/msedge.exe"));
    expect(args.baseline).toBeUndefined();
    expect(args.report).toBeUndefined();
  });

  it("accepts --baseline and --report", () => {
    const args = parseShotArgs([
      "--out",
      "tmp/capture",
      "--baseline",
      "fixtures/page/shots",
      "--report",
      "tmp/report",
    ]);

    expect(args.out).toBe(path.resolve("tmp/capture"));
    expect(args.baseline).toBe(path.resolve("fixtures/page/shots"));
    expect(args.report).toBe(path.resolve("tmp/report"));
  });

  it("rejects --report without --baseline", () => {
    expect(() => parseShotArgs(["--report", "tmp/report"])).toThrow(/--report needs --baseline/);
  });

  it("refuses a capture that would overwrite its own baseline", () => {
    expect(() =>
      parseShotArgs(["--out", "fixtures/page/shots", "--baseline", "fixtures/page/shots"]),
    ).toThrow(/must not be the baseline directory/);
    expect(() =>
      parseShotArgs([
        "--out",
        "tmp/capture",
        "--baseline",
        "fixtures/page/shots",
        "--report",
        "fixtures/page/shots/report",
      ]),
    ).toThrow(/must not be inside the baseline directory/);
  });

  it("rejects an unknown argument", () => {
    expect(() => parseShotArgs(["--quiet"])).toThrow(/Unknown argument: --quiet/);
  });

  it("rejects a value option with no value", () => {
    expect(() => parseShotArgs(["--out"])).toThrow(/--out expects a value/);
    expect(() => parseShotArgs(["--out", "--headful"])).toThrow(/--out expects a value/);
    expect(() => parseShotArgs(["--edge="])).toThrow(/--edge expects a value/);
    expect(() => parseShotArgs(["--baseline"])).toThrow(/--baseline expects a value/);
    expect(() => parseShotArgs(["--report="])).toThrow(/--report expects a value/);
  });
});

describe("finding a browser", () => {
  it("reports the standard install locations when none of them exists", () => {
    const found = locateEdge({ exists: () => false });

    expect(found.executablePath).toBeNull();
    expect(found.reason).toContain(`${EDGE_CANDIDATES.length} standard install locations`);
  });

  it("takes the first candidate that exists", () => {
    expect(locateEdge({ exists: (candidate: string) => candidate === EDGE_CANDIDATES[1] })).toEqual(
      {
        executablePath: EDGE_CANDIDATES[1],
        reason: "",
      },
    );
  });

  it("uses an explicit path instead of the candidates", () => {
    const explicit = "D:/browsers/msedge.exe";

    expect(
      locateEdge({ override: explicit, exists: (candidate: string) => candidate === explicit }),
    ).toEqual({
      executablePath: explicit,
      reason: "",
    });
  });

  it("names an explicit path that does not exist", () => {
    const found = locateEdge({ override: "D:/nowhere/msedge.exe", exists: () => false });

    expect(found.executablePath).toBeNull();
    expect(found.reason).toContain("D:/nowhere/msedge.exe");
  });
});

describe("running the script without a usable browser", () => {
  it("exits 2 and says the capture did not run", () => {
    const missing = path.join(os.tmpdir(), "haruyuki-ui-shots-no-such-edge.exe");
    const result = spawnSync(process.execPath, [SCRIPT, "--edge", missing], { encoding: "utf8" });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("the capture did not run");
    // Nothing was written and nothing was claimed: a missing browser must never
    // look like a successful run that produced no images.
    expect(result.stdout).not.toContain("captured");
  });

  it("exits 2 on a bad argument", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "--nonsense"], { encoding: "utf8" });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("Unknown argument: --nonsense");
  });
});

describe("pairing a capture with its baseline", () => {
  it("pairs by name, in plan order, however the directories are ordered", () => {
    const pairings = pairShots(
      ["state-empty-light-normal-s.png", "gallery-light-normal-s.png"],
      ["gallery-light-normal-s.png", "state-empty-light-normal-s.png"],
      ["state-empty-light-normal-s.png", "gallery-light-normal-s.png"],
    );

    // Plan order, not directory order and not index: the plan is the identity.
    expect(pairings.map((pairing: { name: string }) => pairing.name)).toEqual([
      "state-empty-light-normal-s.png",
      "gallery-light-normal-s.png",
    ]);
    expect(
      pairings.every(
        (pairing: { planned: boolean; inBaseline: boolean; inCapture: boolean }) =>
          pairing.planned && pairing.inBaseline && pairing.inCapture,
      ),
    ).toBe(true);
  });

  it("appends names outside the plan, sorted, with the side that holds them", () => {
    const pairings = pairShots(
      ["a.png"],
      ["a.png", "old-baseline.png"],
      ["a.png", "stray-capture.png"],
    );

    expect(pairings.slice(1)).toEqual([
      { name: "old-baseline.png", planned: false, inBaseline: true, inCapture: false },
      { name: "stray-capture.png", planned: false, inBaseline: false, inCapture: true },
    ]);
  });
});

describe("comparing two captures", () => {
  it("reports identical bytes as same and changed bytes as different", () => {
    const baseline = makeDir({ "a.png": IMAGE_A, "b.png": IMAGE_A });
    const capture = makeDir({ "a.png": IMAGE_A, "b.png": IMAGE_B });
    const entries = compareCaptures({
      shots: plan(["a.png", "b.png"]),
      baselineDir: baseline,
      captureDir: capture,
    });

    expect(entries).toEqual([
      { name: "a.png", status: "same", note: "" },
      { name: "b.png", status: "different", note: "bytes differ" },
    ]);
    expect(comparisonExitCode(entries)).toBe(1);
  });

  it("exits 0 only when every planned image is identical", () => {
    const baseline = makeDir({ "a.png": IMAGE_A, "b.png": IMAGE_B });
    const capture = makeDir({ "a.png": IMAGE_A, "b.png": IMAGE_B });

    expect(
      comparisonExitCode(
        compareCaptures({
          shots: plan(["a.png", "b.png"]),
          baselineDir: baseline,
          captureDir: capture,
        }),
      ),
    ).toBe(0);
  });

  it("reports a name missing on each side and a name outside the plan", () => {
    const baseline = makeDir({
      "kept.png": IMAGE_A,
      "from-baseline.png": IMAGE_A,
      "renamed.png": IMAGE_A,
    });
    const capture = makeDir({
      "kept.png": IMAGE_A,
      "from-capture.png": IMAGE_A,
      "stray.png": IMAGE_A,
    });
    const entries = compareCaptures({
      shots: plan(["kept.png", "from-capture.png", "from-baseline.png", "nowhere.png"]),
      baselineDir: baseline,
      captureDir: capture,
    });

    expect(
      entries.map((entry: { status: string; name: string }) => `${entry.status} ${entry.name}`),
    ).toEqual([
      "same kept.png",
      "missing from-capture.png",
      "missing from-baseline.png",
      "missing nowhere.png",
      "extra renamed.png",
      "extra stray.png",
    ]);
  });

  it("reads only PNGs, so the manifest beside them is not an image", () => {
    const dir = makeDir({ "a.PNG": IMAGE_A, "b.png": IMAGE_B, [MANIFEST_NAME]: "{}" });

    expect(imageNames(dir)).toEqual(["a.PNG", "b.png"]);
  });
});

describe("the baseline manifest", () => {
  it("round-trips the browser version and the capture configuration", () => {
    const dir = makeDir({});
    const manifest = buildManifest({
      browserVersion: "141.0.3595.65",
      viewport: { width: 1280, height: 900 },
      deviceScaleFactor: 1,
      shotCount: 30,
    });

    writeManifest(dir, manifest);

    expect(JSON.parse(readFileSync(path.join(dir, MANIFEST_NAME), "utf8"))).toEqual(manifest);
    expect(readBaseline(dir)).toEqual({ version: "141.0.3595.65", problem: null });
  });

  it("refuses a directory with no manifest", () => {
    const baseline = readBaseline(makeDir({ "gallery-light-normal-s.png": IMAGE_A }));

    expect(baseline.version).toBeNull();
    expect(baseline.problem).toContain(MANIFEST_NAME);
  });

  it("refuses a manifest it cannot read", () => {
    const dir = makeDir({});

    writeFileSync(path.join(dir, MANIFEST_NAME), "{not json");
    expect(readBaseline(dir).problem).toContain("not JSON");

    writeFileSync(path.join(dir, MANIFEST_NAME), JSON.stringify({ schemaVersion: 2 }));
    expect(readBaseline(dir).problem).toContain("schema 1");
  });

  it("calls a changed browser version a refusal, not a difference", () => {
    expect(browserVersionMismatch("141.0.3595.65", "141.0.3595.65")).toBeNull();

    const reason = browserVersionMismatch("140.0.3485.14", "141.0.3595.65");

    // Both versions have to be in the message: "everything changed" is the
    // symptom, and the environment is the cause.
    expect(reason).toContain("140.0.3485.14");
    expect(reason).toContain("141.0.3595.65");
  });
});

describe("the difference report", () => {
  it("copies each differing pair and leaves the baseline untouched", () => {
    const baseline = makeDir({ "same.png": IMAGE_A, "moved.png": IMAGE_A });
    const capture = makeDir({ "same.png": IMAGE_A, "moved.png": IMAGE_B });
    const report = path.join(makeDir({}), "report");
    const before = readFileSync(path.join(baseline, "moved.png"));
    const entries = compareCaptures({
      shots: plan(["same.png", "moved.png"]),
      baselineDir: baseline,
      captureDir: capture,
    });
    const copied = copyDifferences(entries, {
      baselineDir: baseline,
      captureDir: capture,
      reportDir: report,
    });

    expect(copied).toEqual(["moved.png"]);
    expect(readdirSync(report).sort()).toEqual(["moved-baseline.png", "moved-capture.png"]);
    expect(readFileSync(path.join(report, "moved-baseline.png"))).toEqual(before);
    expect(readFileSync(path.join(report, "moved-capture.png"))).toEqual(IMAGE_B);
    expect(readFileSync(path.join(baseline, "moved.png"))).toEqual(before);
    expect(readdirSync(baseline).sort()).toEqual(["moved.png", "same.png"]);
  });

  it("creates no report directory when nothing differs", () => {
    const baseline = makeDir({ "a.png": IMAGE_A });
    const capture = makeDir({ "a.png": IMAGE_A });
    const report = path.join(makeDir({}), "report");
    const entries = compareCaptures({
      shots: plan(["a.png"]),
      baselineDir: baseline,
      captureDir: capture,
    });

    expect(
      copyDifferences(entries, { baselineDir: baseline, captureDir: capture, reportDir: report }),
    ).toEqual([]);
    expect(existsSync(report)).toBe(false);
  });
});

describe("the comparison lines", () => {
  it("puts the status first and appends the reason only when there is one", () => {
    expect(comparisonLine({ name: "a.png", status: "same", note: "" })).toBe(
      `${"same".padEnd(9)} a.png`,
    );
    expect(comparisonLine({ name: "b.png", status: "different", note: "bytes differ" })).toBe(
      `${"different".padEnd(9)} b.png  (bytes differ)`,
    );
  });

  it("counts every status in the summary", () => {
    const summary = comparisonSummary(
      [
        { name: "a.png", status: "same", note: "" },
        { name: "b.png", status: "different", note: "bytes differ" },
        { name: "c.png", status: "missing", note: "absent from the baseline" },
        { name: "d.png", status: "extra", note: "not in the capture plan" },
      ],
      { baselineDir: "/baseline", captureDir: "/capture" },
    );

    expect(summary).toContain("1 same, 1 different, 1 missing, 1 extra");
    expect(summary).toContain("/baseline");
  });
});

describe("running the comparison without a usable baseline", () => {
  it("exits 2 and says the comparison did not run when the baseline has no manifest", () => {
    const baseline = makeDir({ "gallery-light-normal-s.png": IMAGE_A });
    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--out",
        path.join(os.tmpdir(), "haruyuki-ui-shots-compare"),
        "--baseline",
        baseline,
      ],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("the comparison did not run");
    expect(result.stderr).toContain(MANIFEST_NAME);
  });

  it("checks the baseline before it looks for a browser", () => {
    const baseline = makeDir({});
    const missing = path.join(os.tmpdir(), "haruyuki-ui-shots-no-such-edge.exe");

    writeManifest(
      baseline,
      buildManifest({
        browserVersion: "141.0.3595.65",
        viewport: { width: 1280, height: 900 },
        deviceScaleFactor: 1,
        shotCount: 30,
      }),
    );

    const result = spawnSync(
      process.execPath,
      [
        SCRIPT,
        "--out",
        path.join(os.tmpdir(), "haruyuki-ui-shots-compare"),
        "--baseline",
        baseline,
        "--edge",
        missing,
      ],
      { encoding: "utf8" },
    );

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("the capture did not run");
  });
});
