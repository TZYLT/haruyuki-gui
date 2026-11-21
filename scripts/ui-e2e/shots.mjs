/**
 * shots.mjs - capture the pattern gallery in a real browser.
 *
 * Usage:
 *   node scripts/ui-e2e/shots.mjs
 *   node scripts/ui-e2e/shots.mjs --out <dir>       # where the PNGs go
 *   node scripts/ui-e2e/shots.mjs --headful         # watch it run
 *   node scripts/ui-e2e/shots.mjs --edge <path>     # a browser outside the standard locations
 *   node scripts/ui-e2e/shots.mjs --out <dir> --baseline <dir> [--report <dir>]
 *                                                    # capture, then compare with a baseline
 *
 * Opt-in, like the layout check next door: this needs a browser, and a gate that
 * cannot run on every machine gets excluded from the run that matters. It uses the
 * Edge that ships with Windows instead of downloading one, and says so when there
 * is none.
 *
 * Why an image rather than an assertion: a screenshot either matches the previous
 * one or it does not. A reviewer comparing two images sees a border that moved by
 * two pixels, which a paragraph of prose would have reported as "looks fine".
 * `fixtures/page/shots/` is the baseline for that comparison, and
 * `--baseline` pairs a fresh capture with it by file name and compares bytes; see
 * `shots-compare.mjs` for why exact bytes is the rule on one machine and why a
 * changed browser version is a refusal rather than a report of thirty differences.
 * Every capture also writes `manifest.json` with the browser version, because that
 * is the one piece of the environment a later comparison has to know.
 *
 * Determinism, in the order the traps appear:
 *
 *   - a fixed viewport and a device scale of 1, so one image pixel is one CSS
 *     pixel and two runs cannot differ by rounding;
 *   - animations and transitions switched off (`reducedMotion` shortens the token
 *     durations, the injected stylesheet removes the animations outright, because
 *     a zero-length `infinite` animation is still an animation), the pointer never
 *     enters the page, and nothing is focused;
 *   - the wait is for a settled render -- the four state columns present, fonts
 *     loaded, two frames -- rather than a sleep long enough to usually work;
 *   - every image is captured twice and the two buffers must be equal, so a page
 *     that is still moving fails the run instead of entering a baseline. That is
 *     also why nothing is masked: a mask would hide the region a regression is
 *     most likely to appear in, and the double capture proves there is nothing
 *     that needed masking;
 *   - each combination is its own page load, so the axes in a file name were
 *     applied by the URL and are not left over from the previous shot. Before the
 *     shot, the document attributes are read back and compared with the name.
 *
 * Exit codes: 0 captured (or the comparison found every image identical),
 * 1 at least one shot failed (or an image differs / is missing / is extra),
 * 2 broken (no browser, bad argument, build failure, unusable baseline, or a
 * browser version that differs from the baseline's).
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { fail, finish, report } from "../lib/gate-cli.mjs";

import { buildEntry, serveAssets } from "./serve-sample.mjs";
import {
  browserVersionMismatch,
  buildManifest,
  compareCaptures,
  comparisonExitCode,
  comparisonLine,
  comparisonSummary,
  copyDifferences,
  readBaseline,
  writeManifest,
} from "./shots-compare.mjs";

/** The entry this harness drives: the gallery, in a bare document. */
const ENTRY = "packages/ui/src/examples/patterns.html";

/** The file a violation is reported against, as the shared format expects. */
const SOURCE = "scripts/ui-e2e/shots.mjs";

/**
 * The four states the gallery draws as columns, in the gallery's reading order.
 *
 * @type {readonly string[]}
 */
export const STATES = ["empty", "loading", "success", "error"];

/**
 * The theme modes captured.
 *
 * Contrast is a fourth axis and every value of it doubles the number of images, so
 * it is held at one level here; the two modes are the axis this package was asked
 * for. Widening it is one more entry in the list below, and a file name already
 * carries the contrast it was taken at, so the older images keep their names.
 *
 * @type {readonly string[]}
 */
export const THEMES = ["light", "dark"];

/**
 * The densities captured, matching the token layer's scale order.
 *
 * @type {readonly string[]}
 */
export const DENSITIES = ["s", "m", "l"];

/** The contrast level every shot is taken at. */
export const CONTRAST = "normal";

/** The viewport every shot is taken at. Fixed so two runs are comparable. */
const VIEWPORT = { width: 1280, height: 900 };

/** One image pixel per CSS pixel. */
const DEVICE_SCALE_FACTOR = 1;

/** How long a page may take to render the gallery before the run fails. */
const RENDER_TIMEOUT_MS = 15000;

/** Where the images go when `--out` is not given. */
const DEFAULT_OUT = path.join(os.tmpdir(), "haruyuki-ui-shots");

/**
 * Edge's install locations on Windows, in the order they are tried.
 *
 * @type {readonly string[]}
 */
export const EDGE_CANDIDATES = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
];

/**
 * Styles that stop motion.
 *
 * `reducedMotion: "reduce"` only shortens the token durations to zero, which
 * leaves an infinite animation running at zero length -- a property value that is
 * nominally settled and a pixel that is still whichever end of the animation the
 * frame landed on. Removing the animations is the difference between "usually the
 * same" and "the same".
 */
const FREEZE_CSS = `
*,
*::before,
*::after {
  animation: none !important;
  transition: none !important;
}`;

/**
 * @typedef {object} Shot
 * @property {string} name file name, which carries every axis the image shows
 * @property {"gallery"|"state"} kind whole page or one state's column
 * @property {string} [state] the column a `state` shot clips
 * @property {string} theme
 * @property {string} contrast
 * @property {string} density
 */

/**
 * @typedef {object} Render
 * @property {string} theme
 * @property {string} contrast
 * @property {string} density
 * @property {string} query the query string that asks the entry for this combination
 * @property {Shot[]} shots the images taken from that one page load
 */

/**
 * The capture plan: one page load per theme and density, and the images from it.
 *
 * A `gallery` image is the whole page, which is the baseline a reviewer looks at
 * first: the toolbar, the four state columns, the shared state blocks and the slot
 * demos in one picture. A `state` image is that state's column, because the page
 * draws all four states side by side -- a state-labelled picture of the whole page
 * would be byte-identical four times over, and four names for one image would make
 * a later baseline look like it compares more than it does while costing a reader
 * four identical files to confirm.
 *
 * @returns the plan, in capture order
 */
export function renderMatrix() {
  /** @type {Render[]} */
  const renders = [];

  for (const theme of THEMES) {
    for (const density of DENSITIES) {
      const axes = { theme, contrast: CONTRAST, density };
      const suffix = `${theme}-${CONTRAST}-${density}`;

      /** @type {Shot[]} */
      const shots = [{ ...axes, name: `gallery-${suffix}.png`, kind: "gallery" }];

      for (const state of STATES) {
        shots.push({ ...axes, name: `state-${state}-${suffix}.png`, kind: "state", state });
      }

      renders.push({
        ...axes,
        query: `?theme=${theme}&contrast=${CONTRAST}&fontScale=${density}`,
        shots,
      });
    }
  }

  return renders;
}

/**
 * Every image the harness produces, flattened, in capture order.
 *
 * @returns the shots
 */
export function shotMatrix() {
  return renderMatrix().flatMap((render) => render.shots);
}

/**
 * Where one image is written.
 *
 * The name is the whole mapping: it is derived from the axes only, so the same
 * combination always lands on the same path and a later comparison can find it
 * without reading a manifest.
 *
 * @param {string} outDir output directory
 * @param {Shot} shot the shot
 * @returns {string} the absolute path
 */
export function shotPath(outDir, shot) {
  return path.join(outDir, shot.name);
}

/**
 * Format one summary line: name, pixel size, byte size, digest.
 *
 * @param {{ name: string, width: number, height: number, bytes: number, sha256: string }} line
 *   a captured image
 * @returns {string} one line of the summary
 */
export function shotLine(line) {
  return `${line.name}  ${line.width}x${line.height}  ${line.bytes} bytes  sha256 ${line.sha256}`;
}

/**
 * Read an image's pixel size from its own header.
 *
 * The size is not assumed from the viewport: a full-page capture is as tall as the
 * document, and a clipped one is as large as the state column. Printing it is also
 * how a reader notices that an image collapsed to nothing.
 *
 * @param {Buffer} buffer PNG bytes
 * @returns {{ width: number, height: number }} the size in pixels
 * @throws when the buffer is not a PNG
 */
export function readPngSize(buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

  if (buffer.length < 24) {
    throw new Error("not a PNG: the buffer is shorter than the header");
  }

  for (const [index, byte] of signature.entries()) {
    if (buffer[index] !== byte) {
      throw new Error("not a PNG: wrong signature");
    }
  }

  // The first chunk of a PNG is always IHDR, and it is where the size lives. A
  // file that passes the signature and fails this is truncated or is not an image
  // this harness wrote.
  if (buffer.toString("latin1", 12, 16) !== "IHDR") {
    throw new Error("not a PNG: the first chunk is not IHDR");
  }

  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

/**
 * Merge rectangles into the box that contains all of them.
 *
 * The origin is floored and the far edges are ceiled, so a fractional edge is
 * never cut in half: a clip that rounded the other way would shave a border off
 * the image and make the baseline depend on which side of a half pixel the layout
 * landed.
 *
 * @param {{ x: number, y: number, width: number, height: number }[]} rects rectangles in
 *   document coordinates
 * @returns {{ x: number, y: number, width: number, height: number } | null} the merged box,
 *   or null when there is nothing to merge
 */
export function mergeRects(rects) {
  if (rects.length === 0) return null;

  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const right = Math.max(...rects.map((rect) => rect.x + rect.width));
  const bottom = Math.max(...rects.map((rect) => rect.y + rect.height));

  const x = Math.floor(left);
  const y = Math.floor(top);

  return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
}

/**
 * Find a usable browser binary.
 *
 * The file probe is a parameter so the decision is testable on a machine that has
 * a browser and on one that does not: what has to be provable is that a missing
 * browser is reported, not that this machine happens to have one.
 *
 * @param {{ candidates?: readonly string[], override?: string, exists?: (path: string) => boolean }} [options]
 *   candidate paths, an explicit path and a file-existence probe
 * @returns {{ executablePath: string | null, reason: string }} the path, or null and the
 *   reason it was not found
 */
export function locateEdge({ candidates = EDGE_CANDIDATES, override, exists = existsSync } = {}) {
  if (override !== undefined) {
    return exists(override)
      ? { executablePath: override, reason: "" }
      : { executablePath: null, reason: `the --edge path does not exist: ${override}` };
  }

  const found = candidates.find((candidate) => exists(candidate));

  if (found === undefined) {
    return {
      executablePath: null,
      reason: `no Edge binary in any of ${candidates.length} standard install locations`,
    };
  }

  return { executablePath: found, reason: "" };
}

/**
 * Split a `--name=value` argument from a bare one.
 *
 * @param {string} arg the argument
 * @returns {{ name: string, value: string | undefined }} the option name and its inline
 *   value, if any
 */
function splitArgument(arg) {
  if (!arg.startsWith("--")) return { name: arg, value: undefined };

  const separator = arg.indexOf("=");

  if (separator === -1) return { name: arg, value: undefined };

  return { name: arg.slice(0, separator), value: arg.slice(separator + 1) };
}

/**
 * Parse the command line.
 *
 * Not `parseArgs` from gate-cli: that helper is the frozen contract every gate
 * shares, and it understands boolean switches and `--root` only. This script needs
 * value options, so it reads its own -- keeping the same conventions, where an
 * unknown or incomplete argument is a usage error and a usage error exits 2.
 *
 * @param {readonly string[]} argv arguments without the node and script prefix
 * @returns {{ out: string, headful: boolean, edge: string | undefined, baseline: string | undefined, report: string | undefined }} the options, with
 *   paths resolved
 */
export function parseShotArgs(argv) {
  /** @type {{ out: string, headful: boolean, edge: string | undefined, baseline: string | undefined, report: string | undefined }} */
  const options = {
    out: DEFAULT_OUT,
    headful: false,
    edge: undefined,
    baseline: undefined,
    report: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--headful") {
      options.headful = true;
      continue;
    }

    const option = splitArgument(arg);

    if (
      option.name === "--out" ||
      option.name === "--edge" ||
      option.name === "--baseline" ||
      option.name === "--report"
    ) {
      const inline = option.value;
      const next = inline ?? argv[index + 1];

      if (next === undefined || next === "" || (inline === undefined && next.startsWith("-"))) {
        throw new Error(`${option.name} expects a value`);
      }

      if (inline === undefined) index += 1;

      if (option.name === "--out") {
        options.out = path.resolve(next);
      } else if (option.name === "--edge") {
        options.edge = path.resolve(next);
      } else if (option.name === "--baseline") {
        options.baseline = path.resolve(next);
      } else {
        options.report = path.resolve(next);
      }

      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  assertComparisonArguments(options);

  return options;
}

/**
 * Refuse a comparison that would write into its own reference.
 *
 * The baseline is the reference: a capture that lands on it overwrites the
 * images it was meant to be compared with, and a report inside it turns the
 * reference into a mix of baseline and run. Both are usage errors (exit 2), and
 * both are cheap to check before a browser starts.
 *
 * @param {{ out: string, baseline: string | undefined, report: string | undefined }} options parsed options
 * @returns {void}
 */
function assertComparisonArguments(options) {
  if (options.report !== undefined && options.baseline === undefined) {
    throw new Error("--report needs --baseline: there is nothing to report without a comparison");
  }

  if (options.baseline === undefined) {
    return;
  }

  if (options.out === options.baseline) {
    throw new Error(
      "--out must not be the baseline directory; a comparison never writes into its baseline",
    );
  }

  if (options.report !== undefined) {
    const relative = path.relative(options.baseline, options.report);

    if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) {
      throw new Error("--report must not be inside the baseline directory");
    }
  }
}

/**
 * Wait until the gallery has rendered and nothing is about to move.
 *
 * The wait is on a condition, not a duration: all four state columns rendered,
 * then the webfonts resolved, then two frames so the last style recalculation has
 * been painted.
 *
 * @param page the page to wait on
 */
async function settle(page) {
  await page.waitForFunction(
    (states) => {
      const cells = [...document.querySelectorAll("td[data-testid]")];

      return states.every((state) =>
        cells.some((cell) => (cell.dataset.testid ?? "").split("-").at(-1) === state),
      );
    },
    STATES,
    { timeout: RENDER_TIMEOUT_MS },
  );

  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(undefined)));
    });
  });
}

/**
 * Read what the page actually painted.
 *
 * @param page the page
 * @returns the applied attributes and the per-state cell counts
 */
async function readPaintedState(page) {
  return page.evaluate(() => {
    const cells = [...document.querySelectorAll("td[data-testid]")];
    /** @type {Record<string, number>} */
    const counts = {};

    for (const cell of cells) {
      const state = (cell.dataset.testid ?? "").split("-").at(-1) ?? "";

      counts[state] = (counts[state] ?? 0) + 1;
    }

    const root = document.documentElement;
    const host = document.getElementById("root");

    return {
      theme: root.getAttribute("data-theme"),
      contrast: root.getAttribute("data-contrast"),
      fontScale: root.getAttribute("data-font-scale"),
      counts,
      hostHeight: host === null ? 0 : host.getBoundingClientRect().height,
    };
  });
}

/**
 * Compare what was painted with what the shot's name claims.
 *
 * A capture that is not the combination its name says is worse than no capture: a
 * later comparison would treat a light image as the dark baseline and report every
 * colour as changed.
 *
 * @param render the combination requested
 * @param painted what the document reports
 * @returns violations, empty when the page matches
 */
function verifyRender(render, painted) {
  const violations = [];
  const report = (rule, message) => violations.push({ file: SOURCE, rule, message });

  for (const axis of ["theme", "contrast", "fontScale"]) {
    const requested = axis === "fontScale" ? render.density : render[axis];

    if (painted[axis] !== requested) {
      report(
        "axis-not-applied",
        `${render.query} asked for ${axis}=${requested} and the document reports ${String(painted[axis])}`,
      );
    }
  }

  if (painted.hostHeight <= 0) {
    report("blank-page", `${render.query} rendered a #root box with no height`);
  }

  const counts = STATES.map((state) => painted.counts[state] ?? 0);

  for (const [index, state] of STATES.entries()) {
    if (counts[index] === 0) {
      report("state-missing", `${render.query} rendered no cell for the ${state} state`);
    }
  }

  const first = counts[0] ?? 0;

  if (counts.some((count) => count !== first)) {
    report(
      "ragged-gallery",
      `${render.query} rendered uneven state columns: ${STATES.map((state, index) => `${state} ${counts[index] ?? 0}`).join(", ")}`,
    );
  }

  return violations;
}

/**
 * The box that holds one state's column, in document coordinates.
 *
 * The column is found by the trailing segment of each cell's test id, which is the
 * gallery's own naming contract, and the header cell is added so an image says
 * which state it shows. Nothing is hardcoded about how many rows there are: the
 * gallery may gain a component without this harness gaining a number.
 *
 * @param page the page
 * @param state the state column
 * @returns the clip rectangle
 * @throws when the column cannot be found
 */
async function stateBand(page, state) {
  const rects = await page.evaluate((wanted) => {
    const cells = [...document.querySelectorAll("td[data-testid]")].filter(
      (cell) => (cell.dataset.testid ?? "").split("-").at(-1) === wanted,
    );
    const first = cells[0];

    if (first === undefined) {
      throw new Error(`no cell for the ${wanted} state`);
    }

    const table = first.closest("table");

    if (table === null) {
      throw new Error(`the ${wanted} state cell is not inside a table`);
    }

    const header = table.rows[0] === undefined ? undefined : table.rows[0].cells[first.cellIndex];

    if (header === undefined) {
      throw new Error(`the ${wanted} column has no header cell`);
    }

    return [...cells, header].map((element) => {
      const rect = element.getBoundingClientRect();

      return {
        x: rect.left + window.scrollX,
        y: rect.top + window.scrollY,
        width: rect.width,
        height: rect.height,
      };
    });
  }, state);

  const band = mergeRects(rects);

  if (band === null) {
    throw new Error(`no cell for the ${state} state`);
  }

  return band;
}

/**
 * Capture the same image twice and report whether the page moved in between.
 *
 * @param page the page
 * @param options screenshot options
 * @returns the second buffer and whether it equals the first
 */
async function captureStable(page, options) {
  const first = await page.screenshot(options);

  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))),
  );

  const second = await page.screenshot(options);

  return { buffer: second, stable: first.equals(second) };
}

/**
 * Capture every image of one combination.
 *
 * @param context the run's shared state
 */
async function captureRender(context) {
  const { browser, baseUrl, render, outDir, violations, written } = context;

  const page = await browser.newPage({
    viewport: VIEWPORT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    reducedMotion: "reduce",
  });

  /** @type {string[]} */
  const pageErrors = [];

  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") pageErrors.push(message.text());
  });

  try {
    // A page that will not load, or that loads without the gallery, is a failed
    // capture rather than a broken harness: the harness could still judge, and
    // what it saw was wrong. Both cases are violations, so a blank or half-built
    // page can never leave the run green with images missing.
    try {
      await page.goto(`${baseUrl}${render.query}`, { waitUntil: "load" });
    } catch (error) {
      violations.push({
        file: SOURCE,
        rule: "page-load",
        message: `${render.query} could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      });

      return;
    }

    try {
      await settle(page);
    } catch {
      violations.push({
        file: SOURCE,
        rule: "render-timeout",
        message: `${render.query} did not render a cell for each of ${STATES.join(", ")} within ${RENDER_TIMEOUT_MS}ms`,
      });

      return;
    }

    await page.addStyleTag({ content: FREEZE_CSS });

    if (pageErrors.length > 0) {
      violations.push({
        file: SOURCE,
        rule: "page-error",
        message: `${render.query} logged ${pageErrors.length} error(s), first: ${pageErrors[0] ?? ""}`,
      });

      return;
    }

    const problems = verifyRender(render, await readPaintedState(page));

    if (problems.length > 0) {
      violations.push(...problems);

      return;
    }

    for (const shot of render.shots) {
      const options =
        shot.kind === "gallery"
          ? { fullPage: true, animations: "disabled" }
          : { clip: await stateBand(page, shot.state ?? ""), animations: "disabled" };

      const captured = await captureStable(page, options);

      if (!captured.stable) {
        violations.push({
          file: SOURCE,
          rule: "unstable-shot",
          message: `${shot.name} changed between two captures of the same page; nothing was written for it`,
        });

        continue;
      }

      let size;

      try {
        size = readPngSize(captured.buffer);
      } catch (error) {
        violations.push({
          file: SOURCE,
          rule: "not-a-png",
          message: `${shot.name}: ${error instanceof Error ? error.message : String(error)}`,
        });

        continue;
      }

      writeFileSync(shotPath(outDir, shot), captured.buffer);

      written.push({
        name: shot.name,
        width: size.width,
        height: size.height,
        bytes: captured.buffer.length,
        sha256: createHash("sha256").update(captured.buffer).digest("hex"),
      });
    }
  } finally {
    await page.close();
  }
}

/**
 * Close a listening server and wait until the port is released.
 *
 * Without the wait the process keeps the connection open and never exits, which
 * turns a finished capture into a hang.
 *
 * @param server the listening server
 */
async function closeServer(server) {
  await new Promise((resolve) => {
    server.close(() => resolve(undefined));
  });
}

/**
 * Run the capture.
 *
 * A thrown error is the harness's own failure and exits 2. A shot that did not
 * come out is a violation and exits 1: the difference is whether the harness could
 * judge, not whether the gallery is fine.
 *
 * @param args parsed options
 * @returns the violations, what was written, and the browser version the run used
 */
async function run(args) {
  const edge = locateEdge({ override: args.edge });

  if (edge.executablePath === null) {
    throw new Error(`${edge.reason}; install Edge or pass --edge <path>; the capture did not run`);
  }

  // Imported lazily so a missing dependency is a clear exit 2 rather than a crash
  // at module load.
  let chromium;

  try {
    ({ chromium } = await import("playwright-core"));
  } catch {
    throw new Error("playwright-core is not installed; the capture did not run");
  }

  mkdirSync(args.out, { recursive: true });

  const { assets, entryName } = await buildEntry(ENTRY);
  const { server, port } = await serveAssets(assets, 0, entryName);
  const baseUrl = `http://127.0.0.1:${port}/`;

  const browser = await chromium.launch({
    executablePath: edge.executablePath,
    headless: !args.headful,
    // A classic scrollbar would take a few pixels off the layout the gallery is
    // measured in, and whether it is drawn at all is the one thing that differs
    // between a windowed and a headless run. The page is taller than the viewport
    // by design, so the bars are hidden rather than avoided.
    args: ["--hide-scrollbars"],
  });

  /** @type {Array<{ file: string, rule: string, message: string }>} */
  const violations = [];
  /** @type {Array<{ name: string, width: number, height: number, bytes: number, sha256: string }>} */
  const written = [];

  // The version is the baseline's comparability key, so it is read once, from
  // the browser that actually renders the images, not from the executable path.
  const browserVersion = await browser.version();

  try {
    for (const render of renderMatrix()) {
      await captureRender({ browser, baseUrl, render, outDir: args.out, violations, written });
    }
  } finally {
    await browser.close();
    await closeServer(server);
  }

  for (const line of written) console.log(shotLine(line));

  console.log(
    `captured ${written.length} shot(s) of ${shotMatrix().length} in ${args.out} with ${edge.executablePath}`,
  );

  // Written even for a partial capture: the count is what tells a later reader
  // (and the comparison) that this directory is not a complete reference.
  writeManifest(
    args.out,
    buildManifest({
      browserVersion,
      viewport: VIEWPORT,
      deviceScaleFactor: DEVICE_SCALE_FACTOR,
      shotCount: written.length,
    }),
  );

  return { violations, written, browserVersion };
}

/**
 * Capture fresh and compare against a baseline; print the verdict.
 *
 * The baseline is read before the browser starts, so a missing or malformed
 * baseline is exit 2 on every machine, including one without Edge: "the
 * comparison did not run" must not depend on whether a browser happens to be
 * installed. The browser version check happens after the capture, because only
 * the launched browser knows its own version; a mismatch stops before any image
 * is compared and is exit 2 as well - the run could not judge, it did not find a
 * regression.
 *
 * @param args parsed options, with `baseline` set
 * @returns the process exit code
 */
async function runComparison(args) {
  const baselineDir = args.baseline;

  if (baselineDir === undefined) {
    throw new Error("the comparison needs --baseline <dir>");
  }

  const baseline = readBaseline(baselineDir);

  if (baseline.version === null) {
    fail(`the comparison did not run: ${baseline.problem}`);
  }

  const captured = await run(args);

  report(captured.violations);

  const mismatch = browserVersionMismatch(baseline.version, captured.browserVersion);

  if (mismatch !== null) {
    // Loud on purpose, and before a single file is read: a browser update
    // changes text rendering, scrollbars and compositing, so every image would
    // differ for a reason that is not this tree. Reporting those as differences
    // would hide a real regression behind thirty expected ones.
    console.log(`WARN ${mismatch}`);
    console.log(
      "WARN a browser update changes text rendering, scrollbars and compositing; the images are not comparable",
    );
    console.log("WARN no file was compared, so this run is not a regression verdict");
    console.log(
      `WARN record a new reference with: node scripts/ui-e2e/shots.mjs --out ${baselineDir}`,
    );
    fail(`the comparison did not run: ${mismatch}`);
  }

  const entries = compareCaptures({ shots: shotMatrix(), baselineDir, captureDir: args.out });

  if (args.report !== undefined) {
    const copied = copyDifferences(entries, {
      baselineDir,
      captureDir: args.out,
      reportDir: args.report,
    });

    console.log(`copied ${copied.length} differing pair(s) into ${args.report}`);
  }

  for (const entry of entries) console.log(comparisonLine(entry));

  console.log(comparisonSummary(entries, { baselineDir, captureDir: args.out }));

  if (captured.violations.length > 0) {
    console.log(
      `FAIL: the capture itself reported ${captured.violations.length} problem(s); the comparison above cannot be a pass`,
    );

    return 1;
  }

  const code = comparisonExitCode(entries);

  console.log(
    code === 0
      ? "PASS: every image is byte-identical to the baseline"
      : `FAIL: ${entries.filter((entry) => entry.status !== "same").length} image(s) differ from the baseline`,
  );

  return code;
}

/**
 * Parse the command line, capture (and compare), and print the verdict.
 *
 * @returns nothing; `finish` sets the exit code
 */
async function main() {
  const args = parseShotArgs(process.argv.slice(2));

  if (args.baseline === undefined) {
    finish((await run(args)).violations);

    return;
  }

  process.exitCode = await runComparison(args);
}

if (
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
) {
  main().catch((error) => fail(error));
}
