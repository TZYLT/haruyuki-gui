/**
 * Gate self-tests for scripts/check-module-ownership.mjs (acceptance criterion
 * A-10): a protected module imported outside its allow list, and a pure barrel
 * forwarding module, must both fail the real gate.
 *
 * Every fixture carries its own scripts/module-ownership.json because the gate
 * reads the policy from the scanned root and treats a missing policy as a hard
 * failure (exit 2).
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, afterEach, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GATE = path.join(REPO_ROOT, "scripts", "check-module-ownership.mjs");
const FIXTURES = path.join(REPO_ROOT, "fixtures", "ownership");

interface GateRun {
  status: number | null;
  output: string;
}

/**
 * @param caseName fixture directory below fixtures/ownership
 * @returns exit code plus combined stdout/stderr
 */
/** Run the gate against an absolute tree root rather than a fixture name. */
function runGateAt(absoluteRoot: string): GateRun {
  const result = spawnSync(process.execPath, [GATE, "--root", absoluteRoot], {
    encoding: "utf8",
  });

  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

function runOwnershipGate(caseName: string): GateRun {
  const result = spawnSync(process.execPath, [GATE, "--root", path.join(FIXTURES, caseName)], {
    encoding: "utf8",
  });

  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

const createdRoots: string[] = [];

/**
 * Materialize a tree of regular files below a fresh temp directory.
 *
 * Temp trees are used for the path-normalization cases only: a Windows junction
 * cannot be committed to git, and a case variant of the same directory cannot
 * coexist with the real one on a case-insensitive file system.
 *
 * @param files repo-relative path to file contents
 * @returns absolute temp tree root
 */
function makeTree(files: Record<string, string>): string {
  const root = mkdtempSync(path.join(os.tmpdir(), "haruyuki-ownership-"));

  createdRoots.push(root);

  for (const [relative, content] of Object.entries(files)) {
    const absolute = path.join(root, relative);

    mkdirSync(path.dirname(absolute), { recursive: true });
    writeFileSync(absolute, content, "utf8");
  }

  return root;
}

/**
 * A synthetic scan root with the given sources and a policy that only checks
 * barrels and unresolved imports.
 *
 * @param files repo-relative path to file contents
 * @returns absolute temp tree root
 */
function gateTree(files: Record<string, string>): string {
  return makeTree({
    ...files,
    "scripts/module-ownership.json": JSON.stringify({
      modules: [],
      barrels: { forbid: true, allow: [] },
    }),
  });
}

/**
 * Remove a temp tree bottom-up. Junctions and symbolic links are unlinked, never
 * followed, so the target tree is left untouched.
 *
 * @param root absolute tree root
 */
function removeTree(root: string): void {
  if (!existsSync(root)) {
    return;
  }

  for (const entry of readdirSync(root, { withFileTypes: true })) {
    const absolute = path.join(root, entry.name);

    if (entry.isSymbolicLink()) {
      try {
        unlinkSync(absolute);
      } catch {
        rmdirSync(absolute);
      }
    } else if (entry.isDirectory()) {
      removeTree(absolute);
    } else {
      unlinkSync(absolute);
    }
  }

  rmdirSync(root);
}

/**
 * Environment for a gate run against a synthetic tree.
 *
 * `makeTree` builds a standalone tree, but a temporary directory is not always
 * outside this repository: on a Windows host where a native tool may only write
 * inside the workspace, `TMP` has to point at a workspace directory, and then
 * `git check-ignore` discovers the enclosing repository and its ignore rules mark
 * every synthetic file as ignored. The gate would correctly refuse to report PASS
 * on an empty source set, which reads as a gate failure instead of a test that put
 * its tree in the wrong place. Stopping discovery at the tree's parent keeps the
 * synthetic tree standalone wherever `TMP` points.
 *
 * The committed fixtures under `fixtures/ownership` deliberately rely on the
 * enclosing repository (the `.gitignore` case), so only this helper adds the
 * ceiling; runGateAt does not.
 *
 * @param root absolute tree root
 * @returns the child environment for a gate run
 */
function gateEnvFor(root: string): NodeJS.ProcessEnv {
  return { ...process.env, GIT_CEILING_DIRECTORIES: path.dirname(root) };
}

/**
 * @param root absolute tree root
 * @returns exit code plus combined stdout/stderr
 */
function runOwnershipGateAt(root: string): GateRun {
  const result = spawnSync(process.execPath, [GATE, "--root", root], {
    encoding: "utf8",
    env: gateEnvFor(root),
  });

  return {
    status: result.status,
    output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
  };
}

/**
 * Policy that protects a directory and allows no importer at all.
 *
 * @param domain repo-relative protected glob
 * @returns policy file text
 */
function ownershipPolicy(domain: string): string {
  return `${JSON.stringify(
    {
      modules: [{ path: domain, allowedImporters: ["packages/core/src/entry.ts"] }],
      barrels: { forbid: true, allow: [] },
    },
    null,
    2,
  )}\n`;
}

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    removeTree(root);
  }
});

describe("check-module-ownership: protected modules (A-10)", () => {
  it("fails when a module outside the allow list imports the domain", () => {
    const run = runOwnershipGate("red-ownership");

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ module-ownership /);
    expect(run.output).toContain("packages/ui/src/rogue.ts");
    expect(run.output).toContain("resolves to packages/core/src/engine/secret.ts");
    expect(run.output).toContain("allowed importers: packages/core/src/entry.ts");
  });

  it("passes when only allow-listed importers and the domain itself import the module", () => {
    const run = runOwnershipGate("green-ownership");

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
    expect(run.output).not.toMatch(/ module-ownership /);
  });
});

describe("check-module-ownership: the policy file is mandatory", () => {
  it("exits 2 when the scanned tree has no scripts/module-ownership.json", () => {
    const run = runOwnershipGate("missing-config");

    expect(run.status, run.output).toBe(2);
    expect(run.output).toContain("scripts/module-ownership.json");
    expect(run.output).toContain("must not report PASS");
  });
});

describe("check-module-ownership: barrel forwarding (A-10)", () => {
  it("fails a pure forwarding module", () => {
    const run = runOwnershipGate("red-barrel");

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ barrel /);
    expect(run.output).toContain("packages/ui/src/index.ts");
    expect(run.output).toContain("pure forwarding module");
  });

  it("fails a forwarding module that only also uses import x = require(...)", () => {
    const run = runOwnershipGate("red-barrel-import-equals");

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ barrel /);
    expect(run.output).toContain("packages/ui/src/index.ts");
    expect(run.output).toContain("pure forwarding module");
  });

  it("passes modules that declare something of their own, allowed barrels and .d.ts files", () => {
    const run = runOwnershipGate("green-barrel");

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
    expect(run.output).not.toMatch(/ barrel /);
  });
});

describe("check-module-ownership: source extension set (P2-02)", () => {
  it("scans .jsx modules like any other source file", () => {
    const run = runOwnershipGate("red-ownership-jsx");

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ module-ownership /);
    expect(run.output).toContain("packages/ui/src/rogue.jsx");
    expect(run.output).toContain("resolves to packages/core/src/engine/secret.ts");
  });
});

describe("check-module-ownership: subpath exports (D1)", () => {
  it("resolves a subpath import through the package's exports map", () => {
    // The resolver used to join the subpath onto the package directory, so
    // `@haruyuki/ui/i18n/core` became `packages/ui/i18n/core` and never resolved.
    // The gate reported it against the importing file, which is the one place the
    // problem was not -- so the diagnosis pointed at the consumer of a working
    // specifier rather than at the resolver.
    const run = runOwnershipGate("green-subpath-exports");

    expect(run.status, run.output).toBe(0);
  });

  it("still reports a subpath the package does not declare", () => {
    // A subpath that is neither exported nor layout-mirrored must stay unresolved:
    // making every subpath resolve would make the gate blind, which is the failure it
    // exists to prevent.
    const tree = makeTree({
      "packages/ui/package.json": JSON.stringify({
        name: "@haruyuki/ui",
        exports: { ".": "./src/index.ts" },
      }),
      "packages/ui/src/index.ts": 'export const A = "a" as const;\n',
      "packages/app/package.json": JSON.stringify({ name: "@haruyuki/app" }),
      "packages/app/src/consumer.ts": 'import { X } from "@haruyuki/ui/not-exported";\n',
      "scripts/module-ownership.json": JSON.stringify({
        modules: [],
        barrels: { forbid: true, allow: [] },
      }),
    });
    const result = runOwnershipGateAt(tree);

    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain("@haruyuki/ui/not-exported");
  });
});

/**
 * `vscode` is injected by the VS Code extension host, not installed under
 * node_modules, so the resolver alone reports it unresolved. These cases pin the
 * allowance to the extension host entry's own bundle: the entry and the modules
 * it imports may use it, and every other location still refuses.
 */
describe("check-module-ownership: the VS Code host module (vscode)", () => {
  it("passes when the extension host entry and the modules it bundles import vscode", () => {
    const root = gateTree({
      "apps/vscode/package.json": JSON.stringify({
        name: "@haruyuki/vscode",
        engines: { vscode: "^1.144.0" },
      }),
      "apps/vscode/src/extension.ts":
        'import * as vscode from "vscode";\n' +
        'import { tree } from "./host/tree.js";\n' +
        "export const entry = [vscode, tree] as const;\n",
      "apps/vscode/src/host/tree.ts":
        'import * as vscode from "vscode";\nexport const tree = vscode.window;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
  });

  it("still refuses vscode outside apps/vscode", () => {
    const root = gateTree({
      "packages/core/src/rogue.ts":
        'import * as vscode from "vscode";\nexport const rogue = vscode;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode" in packages/core/src/rogue.ts:1');
  });

  it("still refuses vscode in the webview document, which is not the host bundle", () => {
    const root = gateTree({
      "apps/vscode/src/extension.ts": "export const entry = 1;\n",
      "apps/vscode/src/webview/main.ts":
        'import * as vscode from "vscode";\nexport const page = vscode;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode" in apps/vscode/src/webview/main.ts:1');
  });

  it("still refuses vscode in the core child entry, which is its own bundle", () => {
    const root = gateTree({
      "apps/vscode/src/extension.ts": "export const entry = 1;\n",
      "apps/vscode/src/core/entry.ts":
        'import * as vscode from "vscode";\nexport const child = vscode;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode" in apps/vscode/src/core/entry.ts:1');
  });

  it("still refuses vscode in a module both apps/vscode bundles reach", () => {
    // host/core-host.ts and the core child both import core/ipc.ts, so the module
    // is in two bundles. The child is a plain Node process: the host API is not
    // there, so a shared module cannot rely on it.
    const root = gateTree({
      "apps/vscode/src/extension.ts":
        'import { channel } from "./core/ipc.js";\nexport const entry = channel;\n',
      "apps/vscode/src/core/entry.ts":
        'import { channel } from "./ipc.js";\nexport const child = channel;\n',
      "apps/vscode/src/core/ipc.ts":
        'import * as vscode from "vscode";\nexport const channel = vscode.window;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode" in apps/vscode/src/core/ipc.ts:1');
  });

  it("still refuses vscode when the tree has no extension host entry", () => {
    // No entry means no bundle means nothing the host could inject.
    const root = gateTree({
      "apps/vscode/src/host/tree.ts":
        'import * as vscode from "vscode";\nexport const tree = vscode.window;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode" in apps/vscode/src/host/tree.ts:1');
  });

  it("still refuses a vscode subpath imported by the host entry", () => {
    // Only the bare module is injected; a subpath is a real missing dependency.
    const root = gateTree({
      "apps/vscode/src/extension.ts":
        'import * as api from "vscode/extensions";\nexport const entry = api;\n',
    });

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ unresolved /);
    expect(run.output).toContain('"vscode/extensions" in apps/vscode/src/extension.ts:1');
  });
});

describe("check-module-ownership: resolved paths are canonical before matching (P2-01)", () => {
  it("fails when a protected directory is imported with different letter case", () => {
    const run = runOwnershipGate("red-ownership-case");

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ module-ownership /);
    expect(run.output).toContain("packages/ui/src/rogue.ts");
    expect(run.output).toContain("resolves to packages/core/src/Engine/secret.ts");
  });

  it("fails when a junction aliases the protected directory", () => {
    const root = makeTree({
      "packages/core/src/engine/secret.ts": 'export const secret = "secret";\n',
      "packages/ui/src/rogue.ts":
        'import { secret } from "../link/src/engine/secret";\nexport const value = secret;\n',
      "scripts/module-ownership.json": ownershipPolicy("packages/core/src/engine/**"),
    });
    const link = path.join(root, "packages", "ui", "link");

    symlinkSync(
      path.join(root, "packages", "core"),
      link,
      process.platform === "win32" ? "junction" : "dir",
    );

    const run = runOwnershipGateAt(root);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toMatch(/ module-ownership /);
    expect(run.output).toContain("packages/ui/src/rogue.ts");
    expect(run.output).toContain("resolves to packages/core/src/engine/secret.ts");
  });

  it.skipIf(process.platform !== "win32")(
    "fails when the specifier spells a protected directory in upper case",
    () => {
      const root = makeTree({
        "packages/core/src/engine/secret.ts": 'export const secret = "secret";\n',
        "packages/ui/src/rogue.ts":
          'import { secret } from "../../core/src/ENGINE/secret";\nexport const value = secret;\n',
        "scripts/module-ownership.json": ownershipPolicy("packages/core/src/engine/**"),
      });

      const run = runOwnershipGateAt(root);

      expect(run.status, run.output).toBe(1);
      expect(run.output).toMatch(/ module-ownership /);
      expect(run.output).toContain("resolves to packages/core/src/engine/secret.ts");
    },
  );
});

describe("check-module-ownership: a rule that matches nothing is a config error (P2-06)", () => {
  it("exits 2 when a non-empty rule set has a path matching no imported file", () => {
    const run = runOwnershipGate("red-rule-no-match");

    expect(run.status, run.output).toBe(2);
    expect(run.output).toContain("matched no imported file");
    expect(run.output).toContain("packages/core/src/engine/**");
  });
});

/**
 * The gate judges the repository, not every file on disk.
 *
 * `apps/desktop/runtime` and `apps/desktop/release` are written by the packaging
 * pipeline and gitignored. Walking them read the bundled engine as source and
 * reported forty-six unresolved imports, so a correct tree went red for anyone who
 * ran `package` before `verify --full` - and the report named specifiers nobody
 * wrote.
 *
 * The pair below is that shape in miniature. Both trees are identical and both hold
 * a pure forwarding module; the only difference is a `.gitignore` covering it. The
 * tree that ignores the artifact must pass, and the tree that does not must fail
 * with the barrel violation - otherwise the first half would be proving that the
 * gate looked at nothing.
 *
 * The trees live inside the repository on purpose: `git check-ignore` answers
 * relative to a working tree, and a temporary directory outside one cannot
 * demonstrate anything about ignore rules.
 */
describe("check-module-ownership: gitignored output is not source", () => {
  const fixtures = path.join(REPO_ROOT, "fixtures", "ownership");
  // Built in `beforeAll`, not while the suite is being collected: this file's
  // `afterEach` clears every root it knows about, and a tree created at collection
  // time is gone before its own test runs.
  const built = path.join(fixtures, `tmp-ignored-${String(Date.now())}`);
  const kept = path.join(fixtures, `tmp-kept-${String(Date.now())}`);

  const POLICY = JSON.stringify({ modules: [], barrels: { forbid: true } }, null, 2);

  // Not in `createdRoots`: that list is cleared after every test, which would take
  // this pair away between the two halves of the pair.
  afterAll(() => {
    rmSync(built, { recursive: true, force: true });
    rmSync(kept, { recursive: true, force: true });
  });

  for (const [root, ignored] of [
    [built, true],
    [kept, false],
  ] as const) {
    for (const relative of ["packages/core/src/app.ts"]) {
      mkdirSync(path.join(root, path.dirname(relative)), { recursive: true });
      writeFileSync(path.join(root, relative), "export const app = 1;\n", "utf8");
    }

    for (const relative of [
      "packages/core/generated/index.ts",
      "packages/core/generated/impl.ts",
    ]) {
      mkdirSync(path.join(root, path.dirname(relative)), { recursive: true });
    }

    writeFileSync(
      path.join(root, "packages/core/generated/index.ts"),
      'export * from "./impl";\n',
      "utf8",
    );
    writeFileSync(
      path.join(root, "packages/core/generated/impl.ts"),
      "export const impl = 1;\n",
      "utf8",
    );
    writeFileSync(path.join(root, "scripts_placeholder"), "", "utf8");

    mkdirSync(path.join(root, "scripts"), { recursive: true });
    writeFileSync(path.join(root, "scripts", "module-ownership.json"), POLICY, "utf8");

    if (ignored) {
      writeFileSync(path.join(root, ".gitignore"), "packages/core/generated/\n", "utf8");
    }
  }

  it("passes when the only barrel sits behind .gitignore", () => {
    const run = runGateAt(built);

    expect(run.status, run.output).toBe(0);
    expect(run.output).toContain("PASS");
  });

  it("still fails that barrel when nothing ignores it", () => {
    const run = runGateAt(kept);

    expect(run.status, run.output).toBe(1);
    expect(run.output).toContain("barrel pure forwarding module");
  });
});
