/**
 * i18n gate self-test: the explicitly registered structural key fields.
 *
 * A page definition names its tab title in `titleKey` and a sidebar row names a
 * refusal in `reasonKey`; the gate reads those fields for the files and field
 * names registered in STRUCTURED_KEY_FIELDS. This file drives real fixture trees
 * through the real script and asserts both halves of the contract:
 *
 * - a literal in a registered field counts as a reference and passes;
 * - a misspelled or undeclared value is still reported, a module that is not
 *   registered is not exempt, an unregistered field in a registered module is not
 *   exempt, and a key named only in a comment does not count.
 *
 * Every case runs the script as a child process against a temporary tree, so the
 * assertions describe what a contributor sees on the command line, not an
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

/** The three production modules the gate registers for structural fields. */
const DOMAIN_PAGES = "packages/ui/src/page/pages/domain-pages.tsx";
const PANEL_PAGES = "apps/vscode/src/shared/panel-pages.ts";
const WORKSPACE_COMMANDS = "apps/vscode/src/host/workspace-commands.ts";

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
  const root = mkdtempSync(path.join(tmpdir(), "haruyuki-i18n-fields-"));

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

/**
 * A module declaring one object literal per `(field, key)` pair.
 *
 * Shapes match the production declarations: a property whose name is the
 * registered field and whose value is the catalogue key.
 *
 * @param entries field name and the key literal it carries
 * @returns module source
 */
function fieldModule(entries: readonly (readonly [string, string])[]): string {
  return entries
    .map(([field, key], index) =>
      [`export const declaration${String(index)} = {`, `  ${field}: "${key}",`, "} as const;"].join(
        "\n",
      ),
    )
    .join("\n\n");
}

describe("i18n gate: registered structural key fields", () => {
  it("counts a registered field literal as a reference", () => {
    const run = runGate(
      ["page.search.title", "page.memory.title", "page.topic.title", "page.memory.unavailable"],
      {
        [DOMAIN_PAGES]: fieldModule([
          ["titleKey", "page.memory.title"],
          ["titleKey", "page.topic.title"],
        ]),
        [PANEL_PAGES]: fieldModule([["titleKey", "page.memory.title"]]),
        [WORKSPACE_COMMANDS]: fieldModule([
          ["titleKey", "page.topic.title"],
          ["reasonKey", "page.memory.unavailable"],
        ]),
      },
    );

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
  });

  it("fails a misspelled value in a registered field", () => {
    const run = runGate(["page.search.title", "page.memory.title"], {
      [DOMAIN_PAGES]: fieldModule([["titleKey", "page.memory.titel"]]),
      [PANEL_PAGES]: fieldModule([["titleKey", "page.memory.title"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.titel is referenced but not declared in en");
  });

  it("fails a well-shaped value the catalogue does not declare", () => {
    const run = runGate(["page.search.title", "page.memory.title"], {
      [DOMAIN_PAGES]: fieldModule([["titleKey", "page.memory.quality"]]),
      [PANEL_PAGES]: fieldModule([["titleKey", "page.memory.title"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.quality is referenced but not declared in en");
  });

  it("does not exempt the field in a module that is not registered", () => {
    // Same field, same directory as a registered module: the list is per file,
    // so the literal here invents no reference and its key stays dead.
    const run = runGate(["page.search.title", "page.memory.title"], {
      "packages/ui/src/page/pages/other-pages.tsx": fieldModule([
        ["titleKey", "page.memory.title"],
      ]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.title is declared but never referenced");
  });

  it("does not exempt an unregistered field in a registered module", () => {
    const run = runGate(["page.search.title", "page.memory.title", "page.memory.subtitle"], {
      [DOMAIN_PAGES]: fieldModule([
        ["titleKey", "page.memory.title"],
        ["subtitleKey", "page.memory.subtitle"],
      ]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.subtitle is declared but never referenced");
  });

  it("does not read a key named in a comment", () => {
    const run = runGate(["page.search.title", "page.memory.title", "page.memory.commented"], {
      [DOMAIN_PAGES]: [
        '// titleKey: "page.memory.commented"',
        fieldModule([["titleKey", "page.memory.title"]]),
      ].join("\n"),
      [PANEL_PAGES]: fieldModule([["titleKey", "page.memory.title"]]),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.commented is declared but never referenced");
  });

  it("does not count a field that borrows another value instead of a literal", () => {
    // `titleKey: MEMORY_PAGE_DECLARATION.titleKey` is a real reference in
    // production, but not a catalogue key the parser can read here: the literal
    // lives in the declaration it borrows from, which is registered separately.
    const run = runGate(["page.search.title", "page.memory.title"], {
      [DOMAIN_PAGES]: [
        "export const declaration = {",
        "  titleKey: MEMORY_PAGE_DECLARATION.titleKey,",
        "} as const;",
      ].join("\n"),
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("page.memory.title is declared but never referenced");
  });

  it("reports a registered field whose module no longer declares it", () => {
    // The list names a field the file no longer uses: without this report the
    // key would quietly become dead with no hint that the registration, not the
    // catalogue, went stale.
    const run = runGate(["page.search.title", "page.memory.title"], {
      [DOMAIN_PAGES]: "export const unrelated = 1;",
    });

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain(
      "the registered field titleKey is missing from packages/ui/src/page/pages/domain-pages.tsx; the reference list is stale",
    );
  });
});
