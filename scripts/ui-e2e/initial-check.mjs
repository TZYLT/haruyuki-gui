/**
 * initial-check.mjs - capture one image per page state, in a real browser.
 *
 * Usage:
 *   node scripts/ui-e2e/initial-check.mjs --out _research/ui-initial-check
 *   node scripts/ui-e2e/initial-check.mjs --out <dir> --headful
 *   node scripts/ui-e2e/initial-check.mjs --out <dir> --edge <path>
 *   node scripts/ui-e2e/initial-check.mjs --out <dir> --only search
 *
 * What it does, in order: build the fixture entry
 * (`fixtures/page/initial-check/index.html`) with Vite, serve the built assets
 * from memory, open one page per scenario from the shared matrix
 * (`initial-check-scenarios.mjs`), wait for the state the scenario names, take
 * the screenshot twice and require the two buffers to be equal, then write the
 * images, a manifest and a report.
 *
 * Why a separate entry rather than `pnpm ui:shots`: that harness photographs the
 * pattern gallery -- the component layer in four states. This one mounts the real
 * page bodies with local fixture data, so it can reach a refusal, a result the
 * engine did not confirm, a long file and a narrow window for each page. Neither
 * replaces the other.
 *
 * What "the state is really on screen" means here: the scenario's `expect`
 * selector has to be visible in the document before the capture, the page may not
 * have logged a console error, and the layout measurement has to find at most one
 * vertical scroll axis and no horizontal overflow. A shot that fails any of those
 * is reported and does not leave a misleading green line.
 *
 * Exit codes: 0 every scenario captured and every assertion held, 1 at least one
 * assertion failed, 2 the harness itself could not run (no browser, bad argument,
 * build failure).
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { fail, finish } from "../lib/gate-cli.mjs";

import {
  captureStable,
  FOCUS_TAB_LIMIT,
  judgeLayout,
  measureLayout,
  performInteraction,
  readFocusState,
  RENDER_TIMEOUT_MS,
  settle,
  tabTo,
  waitForExpectedState,
} from "./initial-check-checks.mjs";
import { renderReport } from "./initial-check-report.mjs";
import {
  PAGES,
  SCENARIOS,
  scenarioName,
  scenarioQuery,
  SEARCH_QUERY_TEXT,
} from "./initial-check-scenarios.mjs";
import { buildEntry, serveAssets } from "./serve-sample.mjs";
import { locateEdge, readPngSize } from "./shots.mjs";

/** The fixture entry this harness drives. */
const ENTRY = "fixtures/page/initial-check/index.html";

/** The file a violation is reported against, as the shared format expects. */
const SOURCE = "scripts/ui-e2e/initial-check.mjs";

/** Where the images go when `--out` is not given. */
const DEFAULT_OUT = "_research/ui-initial-check";

/** Every scenario is captured at this height; only the width is an axis. */
const VIEWPORT_HEIGHT = 900;

/** One image pixel per CSS pixel, so the pixels are the layout's own units. */
const DEVICE_SCALE_FACTOR = 1;

/**
 * Styles that stop motion.
 *
 * A focus ring has no animation in this design, and the trigger outcome appears
 * by re-render, so removing animation and transition cannot hide the very state a
 * capture is about. What it does remove is the case where two captures of one
 * page differ only because a transition was halfway through.
 */
const FREEZE_CSS = `
*,
*::before,
*::after {
  animation: none !important;
  transition: none !important;
}`;

/**
 * Split a `--name=value` argument from a bare one.
 *
 * @param {string} arg the argument
 * @returns {{ name: string, value: string | undefined }} the option name and its inline value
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
 * @param {readonly string[]} argv arguments without the node and script prefix
 * @returns {{ out: string, headful: boolean, edge: string | undefined, only: string | undefined }}
 *   the options, with paths resolved
 */
function parseCliArgs(argv) {
  const options = {
    out: path.resolve(DEFAULT_OUT),
    headful: false,
    edge: undefined,
    only: undefined,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--headful") {
      options.headful = true;
      continue;
    }

    const option = splitArgument(arg);

    if (option.name === "--out" || option.name === "--edge" || option.name === "--only") {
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
      } else {
        if (!PAGES.includes(next)) {
          throw new Error(`--only expects one of ${PAGES.join(", ")}, received "${next}"`);
        }

        options.only = next;
      }

      continue;
    }

    throw new Error(`Unknown argument: ${arg}`);
  }

  return options;
}

/**
 * Capture one scenario.
 *
 * @param {{ browser: import("playwright-core").Browser, baseUrl: string, outDir: string }} context
 *   the run's shared state
 * @param {object} scenario one entry of the matrix
 * @returns {Promise<{ record: object, problems: object[] }>} what was captured and
 *   what failed
 */
async function captureScenario(context, scenario) {
  const { browser, baseUrl, outDir } = context;
  const name = scenarioName(scenario);
  const problems = [];
  const record = {
    name,
    page: scenario.page,
    arm: scenario.arm,
    variant: scenario.variant ?? "",
    width: scenario.width,
    evidence: scenario.evidence,
    kinds: scenario.kinds,
    captured: false,
    pixelWidth: 0,
    pixelHeight: 0,
    bytes: 0,
    sha256: "",
    checks: { state: false, layout: false, focus: null },
    scroll: "",
    focusPresses: 0,
  };

  const page = await browser.newPage({
    viewport: { width: scenario.width, height: VIEWPORT_HEIGHT },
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
    await page.goto(`${baseUrl}?${scenarioQuery(scenario)}`, {
      waitUntil: "load",
      timeout: RENDER_TIMEOUT_MS,
    });

    await page.addStyleTag({ content: FREEZE_CSS });

    try {
      await waitForExpectedState(page, scenario.expect);
      record.checks.state = true;
    } catch {
      problems.push({
        file: SOURCE,
        rule: "state-missing",
        message: `${name}: ${scenario.expect.selector} was not visible within ${RENDER_TIMEOUT_MS}ms`,
      });
    }

    /** @type {{ tabPresses: number | null } | null} */
    let interaction = null;

    if (problems.length === 0 && scenario.interact !== undefined) {
      try {
        interaction = await performInteraction(page, scenario.interact);
      } catch (error) {
        problems.push({
          file: SOURCE,
          rule: "interaction-failed",
          message: `${name}: the interaction did not reach its outcome (${error instanceof Error ? error.message : String(error)})`,
        });
      }
    }

    if (problems.length === 0 && scenario.focus !== undefined) {
      // A keyboard interaction already Tabbed to its field. When that field is
      // the one the focus check names, the check measures it directly instead of
      // pressing Tab again and moving focus to the next control.
      const reachedByKeyboard =
        interaction !== null &&
        interaction.tabPresses !== null &&
        scenario.interact?.keyboard?.selector === scenario.focus.selector;
      const presses = reachedByKeyboard
        ? interaction.tabPresses
        : await tabTo(page, scenario.focus.selector);

      if (presses === null) {
        problems.push({
          file: SOURCE,
          rule: "focus-unreachable",
          message: `${name}: ${scenario.focus.selector} was not focused after ${FOCUS_TAB_LIMIT} Tab presses`,
        });
      } else {
        const focus = await readFocusState(page, scenario.focus.selector);

        record.focusPresses = presses;
        record.checks.focus = focus.ring;

        if (!focus.matched) {
          problems.push({
            file: SOURCE,
            rule: "focus-mismatch",
            message: `${name}: the control reached by Tab is ${focus.control}, not ${scenario.focus.selector}`,
          });
        } else if (!focus.ring) {
          problems.push({
            file: SOURCE,
            rule: "focus-ring-missing",
            message: `${name}: ${focus.control} has focus but no outline; the shared focus ring is not drawn`,
          });
        }
      }
    }

    await settle(page);

    const measurement = await measureLayout(page);
    const judged = judgeLayout(name, measurement, SOURCE);

    problems.push(...judged.problems);
    record.scroll = judged.note;
    record.checks.layout = judged.problems.length === 0;

    if (problems.length === 0 && pageErrors.length > 0) {
      problems.push({
        file: SOURCE,
        rule: "page-error",
        message: `${name}: the page logged ${pageErrors.length} error(s), first: ${pageErrors[0] ?? ""}`,
      });
    }

    if (problems.length > 0) {
      return { record, problems };
    }

    const captured = await captureStable(page);

    if (!captured.stable) {
      problems.push({
        file: SOURCE,
        rule: "unstable-shot",
        message: `${name}: the two captures of the same page differ; nothing was written`,
      });

      return { record, problems };
    }

    let size;

    try {
      size = readPngSize(captured.buffer);
    } catch (error) {
      problems.push({
        file: SOURCE,
        rule: "not-a-png",
        message: `${name}: ${error instanceof Error ? error.message : String(error)}`,
      });

      return { record, problems };
    }

    writeFileSync(path.join(outDir, name), captured.buffer);

    record.captured = true;
    record.pixelWidth = size.width;
    record.pixelHeight = size.height;
    record.bytes = captured.buffer.length;
    record.sha256 = createHash("sha256").update(captured.buffer).digest("hex");

    return { record, problems };
  } finally {
    await page.close();
  }
}

/**
 * Format one summary line: name, pixels, bytes, digest.
 *
 * @param {object} record one captured scenario
 * @returns {string} one line of the run's stdout
 */
function summaryLine(record) {
  return `${record.name}  ${record.width}x${VIEWPORT_HEIGHT}  ${record.pixelWidth}x${record.pixelHeight}px  ${record.bytes} bytes  sha256 ${record.sha256}`;
}

/**
 * Run the capture.
 *
 * A thrown error is the harness's own failure and exits 2. A scenario that did
 * not come out is a violation and exits 1: the difference is whether the harness
 * could judge, not whether the page is fine.
 *
 * @param {object} args parsed options
 * @returns {Promise<object[]>} the violations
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

  const requested = SCENARIOS.filter(
    (scenario) => args.only === undefined || scenario.page === args.only,
  );

  const browser = await chromium.launch({
    executablePath: edge.executablePath,
    headless: !args.headful,
    // A classic scrollbar would take pixels off the layout being measured, and
    // whether one is drawn at all differs between a windowed and a headless run.
    args: ["--hide-scrollbars"],
  });

  const browserVersion = await browser.version();
  /** @type {object[]} */
  const records = [];
  /** @type {object[]} */
  const problems = [];

  try {
    for (const scenario of requested) {
      const captured = await captureScenario({ browser, baseUrl, outDir: args.out }, scenario);

      records.push(captured.record);
      problems.push(...captured.problems);

      if (captured.record.captured) {
        console.log(summaryLine(captured.record));
      }
    }
  } finally {
    await browser.close();
    await new Promise((resolve) => {
      server.close(() => resolve(undefined));
    });
  }

  writeFileSync(
    path.join(args.out, "manifest.json"),
    `${JSON.stringify(
      {
        entry: ENTRY,
        browserVersion,
        executablePath: edge.executablePath.replaceAll("\\", "/"),
        viewport: { height: VIEWPORT_HEIGHT, deviceScaleFactor: DEVICE_SCALE_FACTOR },
        requested: records.length,
        captured: records.filter((record) => record.captured).length,
        images: records.map((record) => ({
          name: record.name,
          page: record.page,
          arm: record.arm,
          variant: record.variant,
          width: record.width,
          captured: record.captured,
          pixelWidth: record.pixelWidth,
          pixelHeight: record.pixelHeight,
          bytes: record.bytes,
          sha256: record.sha256,
        })),
      },
      null,
      2,
    )}\n`,
  );

  const report = renderReport({
    args,
    records,
    problems,
    browserVersion,
    executablePath: edge.executablePath,
    entry: ENTRY,
    viewportHeight: VIEWPORT_HEIGHT,
    deviceScaleFactor: DEVICE_SCALE_FACTOR,
    queryText: SEARCH_QUERY_TEXT,
  });

  writeFileSync(path.join(args.out, "REPORT.md"), report);

  console.log(
    `captured ${records.filter((record) => record.captured).length} of ${records.length} scenario(s) into ${path.relative(process.cwd(), args.out).replaceAll("\\", "/")} with ${edge.executablePath}`,
  );
  console.log("wrote REPORT.md and manifest.json beside the images");

  return problems;
}

try {
  const args = parseCliArgs(process.argv.slice(2));

  finish(await run(args));
} catch (error) {
  fail(error);
}
