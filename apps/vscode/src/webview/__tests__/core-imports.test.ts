/**
 * Nothing under `src/webview` may value-import `@haruyuki/core`.
 *
 * The shipped failure this keeps out: the page imported `createReloadCommand`
 * for a value, the core package reaches `node:module` through its engine
 * transport, and Vite externalized the Node built-in into an empty shim -- so the
 * webview bundle built successfully and then threw while its module graph
 * loaded, before React rendered. A type import is erased at build time and cannot
 * cause this, which is why the rule is "types only" rather than "do not touch the
 * package".
 *
 * One subpath stays allowed: `@haruyuki/core/compaction` is the pure command
 * grammar the composer needs in this page too, and it reaches no Node code. The
 * allowance is by exact specifier, so a second subpath cannot ride along.
 *
 * Why a source scan rather than a bundle assertion
 *   A bundle check needs a build, and the gate has to be green on a clean
 *   checkout. Reading the sources is cheap and names the offending file, which a
 *   minified bundle cannot. The scanner is exercised against synthetic sources
 *   below, so a broken pattern fails here instead of passing silently over every
 *   file.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** The package the page may only type-import. */
const CORE = "@haruyuki/core";

/** The one subpath the page may import for its runtime value. */
const ALLOWED_SUBPATH = "@haruyuki/core/compaction";

/** The webview source root: `__tests__` is a child of it. */
const WEBVIEW_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/**
 * This file, which is skipped by the scan.
 *
 * The cases below are written with the exact statements the scanner looks for, so
 * scanning it would report the needles as violations. Every other test file is
 * covered: the exemption is for the scanner's own fixture strings, not for tests.
 */
const SELF = fileURLToPath(import.meta.url);

/**
 * A static `import`/`export ... from "..."` statement, with its clause and specifier.
 *
 * The clause may not cross a semicolon, so one statement's `import` keyword cannot
 * reach the next statement's `from` when the first one imports nothing (a
 * side-effect import, or a specifier this scanner does not look at). Multi-line
 * clauses are included because a long binding list is wrapped in this codebase.
 */
const STATIC_FROM = /(?:^|\n)[ \t]*(import|export)\s+([^;]*?)\s*from\s*["']([^"']+)["']/g;

/** A side-effect import: no clause, and therefore no way to be a type import. */
const SIDE_EFFECT = /(?:^|\n)[ \t]*import\s+["'](@haruyuki\/core(?:\/[^"']*)?)["']/;

/** A dynamic import or a CommonJS require, both of which run at runtime. */
const RUNTIME_REFERENCE =
  /(?:\bimport\s*\(\s*["'](@haruyuki\/core(?:\/[^"']*)?)["']|\brequire\s*\(\s*["'](@haruyuki\/core(?:\/[^"']*)?)["'])/;

/** @param text source @param index offset @returns the 1-based line of that offset */
function lineOf(text: string, index: number): number {
  return text.slice(0, index).split(/\r?\n/).length;
}

/**
 * Whether one specifier is the core package or a subpath that is not allowed.
 *
 * @param specifier the module specifier a statement names
 * @returns whether a runtime import of it would reach core
 */
function isForbidden(specifier: string): boolean {
  if (specifier === CORE) return true;

  return specifier.startsWith(`${CORE}/`) && specifier !== ALLOWED_SUBPATH;
}

/**
 * Every core reference in one source file that is not a type import.
 *
 * @param source the file's text
 * @param file the path reported in a violation
 * @returns one description per violation, empty when the file is clean
 */
function violationsIn(source: string, file: string): string[] {
  const found: string[] = [];

  for (const match of source.matchAll(STATIC_FROM)) {
    const specifier = match[3] ?? "";

    if (!isForbidden(specifier)) continue;

    const clause = (match[2] ?? "").trimStart();

    // `import type { ... }` and `export type { ... }` erase at build time; every
    // other form -- including `import { type X, value }` -- leaves a runtime edge.
    if (/^type[\s{]/.test(clause)) continue;

    found.push(`${file}:${String(lineOf(source, match.index))} value-imports ${specifier}`);
  }

  const sideEffect = SIDE_EFFECT.exec(source);

  if (sideEffect !== null) {
    const specifier = sideEffect[1] ?? "";

    if (isForbidden(specifier)) {
      found.push(
        `${file}:${String(lineOf(source, sideEffect.index))} imports ${specifier} for its side effect`,
      );
    }
  }

  const runtime = RUNTIME_REFERENCE.exec(source);

  if (runtime !== null) {
    const specifier = runtime[1] ?? runtime[2] ?? "";

    if (isForbidden(specifier)) {
      found.push(
        `${file}:${String(lineOf(source, runtime.index))} references ${specifier} at runtime`,
      );
    }
  }

  return found;
}

/**
 * @param dir directory
 * @returns every `.ts`/`.tsx` file below it
 */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);

    if (entry.isDirectory()) return sourceFiles(full);

    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

describe("the webview imports @haruyuki/core for types only", () => {
  it("reports every form that would survive into the bundle", () => {
    expect(
      violationsIn('import { createReloadCommand } from "@haruyuki/core";', "a.tsx"),
    ).toHaveLength(1);
    expect(
      violationsIn(
        'import { type CommandCall, createReloadCommand } from "@haruyuki/core";',
        "a.tsx",
      ),
    ).toHaveLength(1);
    expect(violationsIn('import "@haruyuki/core";', "a.tsx")).toHaveLength(1);
    expect(violationsIn('const core = await import("@haruyuki/core");', "a.tsx")).toHaveLength(1);
    expect(violationsIn('const core = require("@haruyuki/core");', "a.tsx")).toHaveLength(1);
    // A subpath is only allowed by name: anything else would still be a runtime
    // edge into a package whose entry reaches Node code.
    expect(violationsIn('import { x } from "@haruyuki/core/command";', "a.tsx")).toHaveLength(1);
    expect(violationsIn('import { x } from "@haruyuki/core/compaction";', "a.tsx")).toEqual([]);
  });

  it("accepts the type-only forms", () => {
    expect(violationsIn('import type { CommandReply } from "@haruyuki/core";', "a.ts")).toEqual([]);
    expect(
      violationsIn('import type {\n  CommandReply,\n} from "@haruyuki/core";', "a.ts"),
    ).toEqual([]);
    expect(violationsIn('export type { CommandReply } from "@haruyuki/core";', "a.ts")).toEqual([]);
    // A mention in a comment is not an import.
    expect(violationsIn("/** `@haruyuki/core` is a Node package. */", "a.ts")).toEqual([]);
  });

  it("finds no value import in the webview sources", () => {
    // The shared modules are in the page's module graph too: a pure module that
    // took a value import of the core package would pull Node code in exactly
    // like one in this directory, so the walk covers both.
    const sharedDir = path.resolve(WEBVIEW_DIR, "..", "shared");
    const files = [...sourceFiles(WEBVIEW_DIR), ...sourceFiles(sharedDir)];

    // Guards the guard: an empty or misrooted walk would make the assertion below
    // vacuously true.
    expect(files.map((file) => path.basename(file))).toContain("panel-transport-host.tsx");
    expect(files.map((file) => path.basename(file))).toContain("reload-result.ts");

    const violations = files
      .filter((file) => path.resolve(file) !== path.resolve(SELF))
      .flatMap((file) =>
        violationsIn(
          readFileSync(file, "utf8"),
          path.relative(path.resolve(WEBVIEW_DIR, ".."), file),
        ),
      );

    expect(violations).toEqual([]);
  });
});
