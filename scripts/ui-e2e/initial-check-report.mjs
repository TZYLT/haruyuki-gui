/**
 * initial-check-report.mjs - the Markdown report for one initial-check run.
 *
 * The report is generated from the same records the manifest is written from, so
 * an image cannot be described by words the run did not prove. It says up front
 * that these are component-level fixture captures and not a host screenshot,
 * because the difference decides which claims the images may support.
 */

import path from "node:path";

import {
  NARROW,
  PAGES,
  PAGES_WITHOUT_UNKNOWN_RESULT,
  REQUIRED_KINDS,
  WIDE,
} from "./initial-check-scenarios.mjs";

/**
 * Work out the coverage of every page: which required labels were earned by a
 * successful capture, and which are missing.
 *
 * @param {object[]} records one record per requested scenario, captured or not
 * @returns {Array<{ page: string, required: string[], covered: string[], missing: string[] }>}
 *   one row per page
 */
function coverage(records) {
  return PAGES.map((page) => {
    const earned = new Set(
      records
        .filter((record) => record.page === page && record.captured)
        .flatMap((record) => record.kinds),
    );
    const required = REQUIRED_KINDS.filter(
      (kind) => !(kind === "unknown-result" && PAGES_WITHOUT_UNKNOWN_RESULT.includes(page)),
    );
    const covered = required.filter((kind) => earned.has(kind));
    const missing = required.filter((kind) => !earned.has(kind));

    return { page, required, covered, missing };
  });
}

/**
 * Render the Markdown report.
 *
 * @param {{ args: object, records: object[], problems: object[], browserVersion: string, executablePath: string, entry: string, viewportHeight: number, deviceScaleFactor: number, queryText: string }} run
 *   the run's results and the constants the report names
 * @returns {string} the report text
 */
export function renderReport(run) {
  const {
    args,
    records,
    problems,
    browserVersion,
    executablePath,
    entry,
    viewportHeight,
    deviceScaleFactor,
    queryText,
  } = run;
  const rows = coverage(records);
  const captured = records.filter((record) => record.captured);
  const filtered = args.only === undefined ? "" : ` --only ${args.only}`;
  const lines = [];

  lines.push("# Page initial-check visual evidence", "");
  lines.push(
    "One image per shared page body and state, taken in a real browser from the real components with local fixture data. Nothing here reaches an engine, a socket or a running shell: every reading the pages draw is a value this fixture injects.",
    "",
  );

  lines.push("## Component-level fixture, not a host", "");
  lines.push(
    "**What is on screen.** These are component-level fixture captures: the real shared page bodies, their stylesheets and tokens, mounted in a bare document by `fixtures/page/initial-check/` and handed local fixture data. The search page is driven through its own form (Tab to the field, type, Enter); the schedule and dream pages reach their unknown or refused arms with one real press on the product's own control. Nothing here is a screenshot of the product shell.",
    "",
  );
  lines.push(
    "**What is not on screen.** No Electron window and no VS Code editor tab; no host chrome, dock tab, panel sizing or shell navigation; no engine, socket, IPC, transport, persistence, scheduler, task registration or credential. A statement about the actual host -- that a page opens from the sidebar, that a command is wired, that a task fires -- is not evidence this package can produce, and no image below claims it.",
    "",
  );

  lines.push("## How to run", "", "```bash");
  lines.push(
    `node scripts/ui-e2e/initial-check.mjs --out ${path.relative(process.cwd(), args.out).replaceAll("\\", "/")}${filtered}`,
  );
  lines.push("```", "");
  lines.push(
    "Options: `--headful` watches the run, `--edge <path>` names a Chromium-family binary outside the standard locations, `--only <page>` captures one page.",
    "",
  );

  if (args.only !== undefined) {
    lines.push(
      `This run was filtered to the \`${args.only}\` page. The coverage table below is therefore not a claim about the other pages, and a missing state outside \`${args.only}\` means the filter skipped it rather than that it does not exist.`,
      "",
    );
  }

  lines.push("## Environment", "");
  lines.push(`- browser: ${browserVersion} (headless, driven through \`playwright-core\`)`);
  lines.push(`- executable: ${executablePath.replaceAll("\\", "/")}`);
  lines.push(
    `- viewports: ${WIDE} and ${NARROW} CSS px wide, ${viewportHeight} px tall, device scale factor ${deviceScaleFactor}`,
  );
  lines.push(`- fixture entry: \`${entry}\``);
  lines.push(
    "- data: `fixtures/page/initial-check/data.ts`; the pages' own components and stylesheets, unmodified",
  );
  lines.push("- motion: animations and transitions removed before every capture", "");
  lines.push(
    "Every image is captured twice and the two buffers must be equal before it is written, so a page that was still moving fails the run instead of entering the report.",
    "",
  );

  lines.push("## Coverage per page", "");
  lines.push(
    "The labels below are the states this package is required to cover. `unknown-result` applies only to the pages whose contract has that arm; the other pages say so rather than being credited with an image that would not mean anything.",
    "",
  );
  lines.push("| Page | Required | Covered | Missing |");
  lines.push("| --- | --- | --- | --- |");

  for (const row of rows) {
    lines.push(
      `| ${row.page} | ${row.required.join(", ")} | ${row.covered.length === 0 ? "none" : row.covered.join(", ")} | ${row.missing.length === 0 ? "none" : row.missing.join(", ")} |`,
    );
  }

  lines.push("");
  lines.push("## Images", "");
  lines.push("| Image | Viewport | Pixels | Bytes | State | Focus | Scroll owner |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- |");

  for (const record of captured) {
    const focus =
      record.checks.focus === null
        ? "not measured"
        : record.checks.focus
          ? `ring after ${record.focusPresses} Tab`
          : "missing";

    lines.push(
      `| \`${record.name}\` | ${record.width} | ${record.pixelWidth}x${record.pixelHeight} | ${record.bytes} | ok | ${focus} | ${record.scroll} |`,
    );
  }

  lines.push("");

  for (const page of PAGES) {
    const pageRecords = captured.filter((record) => record.page === page);

    if (pageRecords.length === 0) continue;

    lines.push(`### ${page}`, "");

    for (const record of pageRecords) {
      lines.push(`- \`${record.name}\` - ${record.evidence}`);
    }

    lines.push("");
  }

  lines.push("## Assertions", "");
  lines.push("Each image above passed all of these before it was written:", "");
  lines.push(
    "- the scenario's state marker was visible in the document (the selector the matrix names, or a text drawn from the fixture data);",
  );
  lines.push(
    "- the document and the page disagreed on no scroll axis: at most one element scrolled vertically, and when one did it was the page surface's body;",
  );
  lines.push("- the document did not overflow sideways, at either width;");
  lines.push("- the page surface had a positive height;");
  lines.push("- the page logged no console error or uncaught exception;");
  lines.push("- the two captures of the page were byte-identical.");
  lines.push("");
  lines.push(
    "A keyboard image additionally reached its control by pressing Tab (never by calling `focus()`), and checked that the control's computed styles carry the shared 2 px outline, on the control or on a wrapper that draws it through `:focus-within`.",
  );
  lines.push(
    `The search images go further: the harness tabs to the query field, types ${JSON.stringify(queryText)} into it, asserts the field holds exactly that text, and presses Enter before waiting for the state the submit produced. No search image can therefore show a result set beside a field the fixture never filled.`,
    "",
  );

  lines.push("## States not captured", "");
  lines.push(
    "Every page has arms this package does not photograph. They are listed here rather than left for a reader to assume the images cover the whole state machine.",
    "",
  );
  lines.push(
    "- **search**: the per-agent scope sentence (only the widened scope is drawn), the retry control on a failed read, and the draft-kept-after-failure path.",
  );
  lines.push(
    "- **schedule**: the confirmed trigger (only the unknown answer is drawn), the pause, resume and delete receipts, the delete confirmation dialog, the read-back after a write, and the other failure codes (`invalid-input`, `not-found`, `malformed-reply`, `timeout`).",
  );
  lines.push(
    "- **memory**: the loading and partial listings, the disconnected link, the cleared home/agent/connection states, a missing file, a truncated file, a binary file, the save and delete confirmation dialogs, and the accepted-write notices.",
  );
  lines.push(
    "- **dream**: the loading arms, the settings-save notice and refusal, a note refused for its length, the full-queue notice, the remove-note paths, and a started run whose follow-up reads failed.",
  );
  lines.push(
    "- **topic**: the context (`Markers`) shape, the loading and idle list arms, the preview in its loading and failure arms, and the marker write's written, refused and failed arms.",
  );
  lines.push("");

  lines.push("## Failures", "");

  if (problems.length === 0) {
    lines.push("None: every scenario was captured and every assertion above held.", "");
  } else {
    for (const problem of problems) {
      lines.push(`- \`${problem.rule}\`: ${problem.message}`);
    }

    lines.push("");
  }

  lines.push("## Not verified", "");
  lines.push(
    "- No engine: every read and write is a function this fixture answers. The IPC, the wire, scheduling, memory commits and dream runs are not exercised.",
  );
  lines.push(
    "- No Electron or VS Code shell: the pages are mounted in a bare document. The shell's own chrome, dock tab, editor tab and webview sizing are not in these images.",
  );
  lines.push(
    "- No operating-system keyboard: Tab is driven through the browser's own event path, not through the desktop.",
  );
  lines.push(
    "- One browser: one Edge build on this machine. Text rendering, scrollbar width and focus painting differ elsewhere, so these images are evidence, not a cross-platform guarantee.",
  );
  lines.push(
    "- One theme, one contrast level, one locale and one font scale (light, normal, English defaults, medium). The theme, contrast, locale and density axes are covered by the pattern-gallery capture, not here.",
  );
  lines.push("- No zoom or device pixel ratio: captures are taken at device scale factor 1.");
  lines.push(
    "- One press per page at most -- the schedule `Run now` and the dream `Run now` controls -- plus the search page's Tab/type/Enter submit. Saving, deleting, previewing, exporting and confirming are not exercised by this package.",
  );
  lines.push(
    "- No baseline comparison: these images are fresh evidence. `pnpm ui:shots` owns the byte-for-byte regression baseline of the pattern gallery.",
  );
  lines.push("");

  lines.push("## Result", "");
  lines.push(
    `${captured.length} of ${records.length} requested scenario(s) captured, ${problems.length} failed assertion(s).`,
    "",
  );

  return lines.join("\n");
}
