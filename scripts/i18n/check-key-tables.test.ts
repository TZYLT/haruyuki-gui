/**
 * i18n gate self-test: the explicitly registered page key tables.
 *
 * The pages that draw their copy through an injected translator never spell a
 * catalogue key in a `t("...")` literal, so I6's literal scan reported every one
 * of their keys as unused. The gate now reads a short, explicitly registered
 * list of tables; this file drives real fixture trees through the real script
 * and asserts both halves of the contract:
 *
 * - the table shapes the pages use (values, property names, an array) and the
 *   dream page's mapping count as references, and their keys pass;
 * - a typo inside a registered table is still a violation, a key no table names
 *   is still dead, an unregistered file is not exempt, and only the registered
 *   declaration is read rather than every string in the file.
 *
 * Every case runs the script as a child process against a temporary tree, so
 * the assertions describe what a contributor sees on the command line, not an
 * imported helper's return value.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** The gate under test, resolved from this file, not from the working directory. */
const GATE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "check.mjs");

interface GateRun {
  status: number | null;
  output: string;
}

/** One file in a fixture tree. */
type FixtureFiles = Record<string, string>;

/** Write one file below a fixture root, creating its directories. */
function writeFixtureFile(root: string, relative: string, content: string): void {
  const absolute = path.join(root, ...relative.split("/"));

  mkdirSync(path.dirname(absolute), { recursive: true });
  writeFileSync(absolute, `${content}\n`, "utf8");
}

/**
 * Run the gate against a temporary tree.
 *
 * The base tree carries what every I6 run needs: both catalogues declaring the
 * same keys and one component whose literal `t()` call is a reference. `keys`
 * is that catalogue; `files` adds the modules the case is about.
 *
 * @param keys catalogue keys, identical in both locales
 * @param files extra repo-relative files
 * @returns exit status and combined output
 */
function runGate(keys: readonly string[], files: FixtureFiles = {}): GateRun {
  const root = mkdtempSync(path.join(tmpdir(), "haruyuki-i18n-tables-"));

  try {
    const catalogue = (language: string): string =>
      [
        "export const catalogue = {",
        ...keys.map((key) => `  "${key}": "${language} message for ${key}",`),
        "};",
      ].join("\n");

    writeFixtureFile(root, "packages/ui/src/i18n/locales/en.ts", catalogue("English"));
    writeFixtureFile(root, "packages/ui/src/i18n/locales/zh-CN.ts", catalogue("Chinese"));
    writeFixtureFile(
      root,
      "packages/ui/src/components/probe.tsx",
      'export const probe = (t: (key: string) => string): string => t("page.search.title");',
    );

    for (const [relative, content] of Object.entries(files)) {
      writeFixtureFile(root, relative, content);
    }

    const result = spawnSync(process.execPath, [GATE, "--root", root], {
      encoding: "utf8",
      timeout: 30000,
    });

    return { status: result.status, output: `${result.stdout ?? ""}${result.stderr ?? ""}` };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

/** The search body's shape: catalogue keys are the table's values. */
function searchTable(
  entries: readonly [string, string][],
  identifier = "SEARCH_MESSAGE_KEYS",
): string {
  return [
    `export const ${identifier} = Object.freeze({`,
    ...entries.map(([name, key]) => `  ${name}: "${key}",`),
    "} as const);",
  ].join("\n");
}

/** The schedule and topic shape: catalogue keys are the property names. */
function propertyTable(identifier: string, keys: readonly string[]): string {
  return [
    `export const ${identifier} = Object.freeze({`,
    ...keys.map((key) => `  "${key}": "Schedule task",`),
    "} as const);",
  ].join("\n");
}

/** The memory shape: catalogue keys are array elements. */
function keyArray(identifier: string, keys: readonly string[]): string {
  return [
    `export const ${identifier} = [`,
    ...keys.map((key) => `  "${key}",`),
    "] as const;",
  ].join("\n");
}

describe("i18n gate: registered page key tables", () => {
  it("counts every registered table shape as references", () => {
    // One key per shape: the search tables' values (two tables in one file, as
    // the search body keeps its merged keys beside the ones both catalogues
    // carried), the schedule and topic tables' property names, the memory
    // array's elements, and the dream mapping whose property names are
    // page-relative and must not count.
    const run = runGate(
      [
        "page.search.title",
        "page.search.label",
        "page.search.dateClear",
        "page.schedule.action.load",
        "page.memory.filesTitle",
        "page.memory.version.versionTitle",
        "page.topic.modeLabel",
        "page.dream.status.heading",
      ],
      {
        "packages/ui/src/page/search/copy.ts": [
          searchTable([["label", "page.search.label"]]),
          "",
          searchTable([["dateClear", "page.search.dateClear"]], "SEARCH_DEFAULT_ONLY_KEYS"),
        ].join("\n"),
        "packages/ui/src/page/schedule/copy.ts": propertyTable("SCHEDULE_PAGE_COPY", [
          "page.schedule.action.load",
        ]),
        // The memory body registers twice: the page's own keys as array
        // elements, and the version panel's sentences as a name-to-key mapping.
        "packages/ui/src/page/memory/copy.ts": [
          keyArray("MEMORY_COPY_KEYS", ["page.memory.filesTitle"]),
          "",
          searchTable(
            [["versionTitle", "page.memory.version.versionTitle"]],
            "MEMORY_VERSION_MESSAGE_KEYS",
          ),
        ].join("\n"),
        "packages/ui/src/page/topic/copy.ts": propertyTable("TOPIC_COPY_DEFAULTS", [
          "page.topic.modeLabel",
        ]),
        "packages/ui/src/page/pages/domain-copy.ts": [
          "export const DREAM_MESSAGE_KEYS = {",
          '  "status.heading": "page.dream.status.heading",',
          "} as const;",
        ].join("\n"),
      },
    );

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
  });

  it("fails a misspelled key in a values table", () => {
    const run = runGate(["page.search.title", "page.search.label"], {
      "packages/ui/src/page/search/copy.ts": searchTable([["label", "page.search.lable"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.search.lable is referenced but not declared in en");
  });

  it("fails a misspelled key in a property-name table", () => {
    const run = runGate(["page.search.title", "page.schedule.action.load"], {
      "packages/ui/src/page/schedule/copy.ts": propertyTable("SCHEDULE_PAGE_COPY", [
        "page.schedule.action.laod",
      ]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.schedule.action.laod is referenced but not declared in en");
  });

  it("still reports a key outside the registered table as dead", () => {
    // Same namespace as a registered table, but the table does not name it:
    // the registration must not act as a namespace-wide exemption.
    const run = runGate(["page.search.title", "page.search.label", "page.search.extra"], {
      "packages/ui/src/page/search/copy.ts": searchTable([["label", "page.search.label"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.search.extra is declared but never referenced");
  });

  it("fails a key a registered table names but the catalogue does not declare", () => {
    const run = runGate(["page.search.title", "page.search.label"], {
      "packages/ui/src/page/search/copy.ts": searchTable([
        ["label", "page.search.label"],
        ["missing", "page.search.missing"],
      ]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.search.missing is referenced but not declared in en");
  });

  it("does not exempt a table in a file that is not registered", () => {
    const run = runGate(["page.search.title", "page.search.label"], {
      "packages/ui/src/page/other/copy.ts": searchTable([["label", "page.search.label"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.search.label is declared but never referenced");
  });

  it("reads only the registered declaration, not every literal in the file", () => {
    const run = runGate(["page.search.title", "page.search.label", "page.search.loose"], {
      "packages/ui/src/page/search/copy.ts": [
        searchTable([["label", "page.search.label"]]),
        "",
        'export const LOOSE_KEY = "page.search.loose";',
      ].join("\n"),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.search.loose is declared but never referenced");
  });

  it("does not read a property table's message value as a key", () => {
    // The message is key-shaped on purpose. A property-name table's values are
    // sentences, so reading them would invent a reference and hide a real typo
    // by making it look referenced. The catalogue does not declare the value,
    // so a passing run is the correct verdict.
    const run = runGate(["page.search.title", "page.schedule.action.load"], {
      "packages/ui/src/page/schedule/copy.ts": [
        "export const SCHEDULE_PAGE_COPY = Object.freeze({",
        '  "page.schedule.action.load": "page.schedule.action.laod",',
        "} as const);",
      ].join("\n"),
    });

    expect(run.status, run.output).toBe(0);
  });

  it("reports a registered table whose declaration is gone", () => {
    // The list names a binding that no longer exists: the keys would otherwise
    // silently become dead entries, with no hint that the registration, not the
    // catalogue, is what went stale.
    const run = runGate(["page.search.title", "page.search.label"], {
      "packages/ui/src/page/search/copy.ts": searchTable([["label", "page.search.label"]]).replace(
        "SEARCH_MESSAGE_KEYS",
        "SEARCH_KEYS",
      ),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain(
      "the registered key table SEARCH_MESSAGE_KEYS is missing; the reference list is stale",
    );
  });
});
