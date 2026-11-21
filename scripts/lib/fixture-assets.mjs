/**
 * fixture-assets.mjs - the two committed fixture artefacts that are not recordings.
 *
 * `check-fixtures.mjs` gates the wire recordings and the bridge frames. Two more
 * artefacts are committed by this increment and had no gate at all:
 *
 *   - the clean engine home written by `scripts/engine/fixtures-home.mjs`. The
 *     generator has its own `--check`, and nothing ran it, so a generator that
 *     stopped writing a file (or began reading the clock) was only noticed when
 *     whatever consumes the home later misbehaved.
 *   - `fixtures/prefs/`, the preferences corpus. The store's round trip and its
 *     corruption path have unit tests, but no committed file pinned the states a
 *     reader can inspect, and no gate asserted the documented behaviour against
 *     them.
 *
 * Both checks live here rather than in `check-fixtures.mjs` for one boring
 * reason: that file is already at 896 lines and the repository's file-size gate
 * is a hard 1000. This module is a sibling of `fixture-header.mjs`, which is the
 * same kind of helper: a piece of the gate's rule matrix with its own "why".
 *
 * Neither check is a reimplementation. The engine home runs the generator's own
 * `checkHome`, and the preferences corpus is driven through the package's real
 * `createPrefsStore` (see `loadPrefsStore`). A second copy of either rule would
 * be a second thing to keep true.
 */

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { checkHome, writeHome } from "../engine/fixtures-home.mjs";
import { toPosix } from "./gate-cli.mjs";

/** Repository root; the product modules live here, never below the scanned root. */
const REPO_ROOT = toPosix(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));

/** Violations against the generator are reported against the generator. */
const HOME_SOURCE = "scripts/engine/fixtures-home.mjs";

/** The committed preferences corpus. */
const PREFS_DIR = "fixtures/prefs";

/** A fixed instant, so a corruption-copy name cannot depend on the clock. */
const FIXED_CLOCK = "2026-01-02T03:04:05.006Z";

/**
 * What each corpus file must make the store do.
 *
 * `key`/`value` are read after `load()`; `corrupt` means the file cannot be
 * parsed, so the store serves an empty namespace, copies the bytes aside and
 * stays writable. The expectations are literals: a gate that read them out of
 * the file it is judging would accept any edit to that file.
 *
 * Order matters only for the corrupt case, which is last so the backups it
 * creates are the only backups in the sandbox when its assertion runs.
 *
 * @type {ReadonlyArray<{ file: string, key: string, value: unknown, corrupt: boolean }>}
 */
const PREFS_CASES = [
  { file: "valid.json", key: "ui.railWidth", value: 320, corrupt: false },
  { file: "unknown-key.json", key: "future.experimental", value: "kept", corrupt: false },
  { file: "corrupt.json", key: "ui.railWidth", value: undefined, corrupt: true },
];

/**
 * @param {string} file repo-relative file the failure belongs to
 * @param {string} rule short rule id
 * @param {string} message English, one line
 * @returns {{ file: string, line: number, rule: string, message: string }}
 */
function violation(file, rule, message) {
  return { file: toPosix(file), line: 1, rule, message };
}

/**
 * Run the clean engine home generator's own check against fresh trees.
 *
 * Two generations are checked, not one: `checkHome` compares a tree with the
 * generator's derived file list, so two passing trees are byte-identical for
 * every generated file - which is the determinism claim, checked rather than
 * assumed. A tampered byte must then be reported, otherwise a check that never
 * compares anything would pass both times.
 *
 * @param {Array<{ file: string, line: number, rule: string, message: string }>} violations collected violations
 * @returns {void}
 */
export function checkEngineHome(violations) {
  const first = mkdtempSync(path.join(os.tmpdir(), "haruyuki-home-a-"));
  const second = mkdtempSync(path.join(os.tmpdir(), "haruyuki-home-b-"));

  try {
    writeHome({ out: first });
    writeHome({ out: second });

    for (const out of [first, second]) {
      const report = checkHome({ out });

      for (const file of [...report.missing, ...report.changed]) {
        violations.push(
          violation(
            HOME_SOURCE,
            "engine-home",
            `${file} in a freshly generated home does not match the generator; the file set and bytes must be reproducible`,
          ),
        );
      }
    }

    const tampered = "settings.json";

    writeFileSync(path.join(second, tampered), "{}\n");

    if (!checkHome({ out: second }).changed.includes(tampered)) {
      violations.push(
        violation(
          HOME_SOURCE,
          "engine-home",
          `changing ${tampered} was not reported as drift; the generator's check does not compare content`,
        ),
      );
    }
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
}

/**
 * Load the real preferences store from `packages/core`.
 *
 * The gate is plain Node and the store is TypeScript. Node 24 strips types
 * natively, but the store's internal imports carry no file extension (the
 * bundler resolves them), so one resolve hook adds `.ts` (or `/index.ts`) when
 * a relative specifier has none. Nothing is rewritten: the gate exercises the
 * bytes the package ships, not a copy of them.
 *
 * A Node without type stripping throws on the import and the gate exits 2,
 * which is the honest outcome: it could not run, it did not pass.
 *
 * @returns {Promise<{ createPrefsStore: Function, createNodeLayoutFs: Function }>}
 */
async function loadPrefsStore() {
  const { registerHooks } = await import("node:module");

  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;

      if (
        specifier.startsWith(".") &&
        parent !== undefined &&
        parent.startsWith("file:") &&
        !/\.[a-z]+$/.test(specifier)
      ) {
        const candidate = fileURLToPath(new URL(specifier, parent));

        for (const suffix of [".ts", "/index.ts"]) {
          if (existsSync(candidate + suffix)) {
            return {
              url: pathToFileURL(candidate + suffix).href,
              shortCircuit: true,
            };
          }
        }
      }

      return nextResolve(specifier, context);
    },
  });

  const moduleUrl = (relative) => pathToFileURL(path.join(REPO_ROOT, relative)).href;
  const [store, fs] = await Promise.all([
    import(moduleUrl("packages/core/src/layout/prefs-store.ts")),
    import(moduleUrl("packages/core/src/layout/layout-fs.ts")),
  ]);

  return {
    createPrefsStore: store.createPrefsStore,
    createNodeLayoutFs: fs.createNodeLayoutFs,
  };
}

/**
 * True when the scanned tree is the checkout this gate ships inside.
 *
 * The corpus is required only there. `--root <dir>` exists for self-tests, and
 * a temp tree has no packages/ and no corpus; requiring it there would make
 * every self-test depend on a copy of the product tree. The case this protects
 * against is the real run after someone deleted the corpus: that must be a
 * violation, not a silent skip.
 *
 * @param {string} root scanned tree root
 * @returns {boolean}
 */
function isOwnCheckout(root) {
  return toPosix(path.resolve(root)).toLowerCase() === REPO_ROOT.toLowerCase();
}

/**
 * Drive the committed preferences corpus through the real store.
 *
 * Every case runs on a copy in a temp directory: the store writes, rewrites and
 * copies aside, and the corpus itself is part of the reference and must not be
 * touched. Each case asserts one documented state:
 *
 *   - a readable file loads its values and survives a mutation;
 *   - an unknown key is readable and is preserved through a write (the values
 *     namespace is explicitly open, so dropping it on save is the bug this
 *     corpus exists to catch);
 *   - an unparsable file is copied aside intact, serves an empty namespace and
 *     leaves the store writable.
 *
 * The failures name the corpus file, not the temp copy, because the temp path
 * would not tell a reader which committed file to fix.
 *
 * @param {string} root scanned tree root
 * @param {Array<{ file: string, line: number, rule: string, message: string }>} violations collected violations
 * @returns {Promise<void>}
 */
export async function checkPrefsCorpus(root, violations) {
  const directory = path.join(root, PREFS_DIR);

  if (!existsSync(directory)) {
    if (isOwnCheckout(root)) {
      violations.push(
        violation(PREFS_DIR, "prefs-corpus", "the committed preferences corpus is missing"),
      );
    }

    return;
  }

  const { createPrefsStore, createNodeLayoutFs } = await loadPrefsStore();
  const sandbox = mkdtempSync(path.join(os.tmpdir(), "haruyuki-prefs-"));
  const target = path.join(sandbox, "prefs-desktop.json");

  try {
    for (const testCase of PREFS_CASES) {
      const source = path.join(directory, testCase.file);

      if (!existsSync(source)) {
        violations.push(
          violation(
            `${PREFS_DIR}/${testCase.file}`,
            "prefs-corpus",
            "the corpus file the store's documented state is pinned against is missing",
          ),
        );

        continue;
      }

      const original = readFileSync(source);
      /** @type {string[]} */
      const problems = [];

      // Fresh copy and fresh store per case: a value left by the previous case
      // would make the next assertion pass for the wrong reason.
      writeFileSync(target, original);

      const store = createPrefsStore({
        fs: createNodeLayoutFs(),
        prefsPath: target,
        clock: () => new Date(FIXED_CLOCK),
        debounceMs: 1,
      });

      await store.load();

      if (store.get(testCase.key) !== testCase.value) {
        problems.push(
          `load() must expose ${JSON.stringify(testCase.key)} as ${JSON.stringify(testCase.value)}`,
        );
      }

      store.set("ui.fontScale", 1.75);
      await store.close();

      let written;

      try {
        written = JSON.parse(readFileSync(target, "utf8"));
      } catch {
        problems.push("after a mutation the file must still be JSON");
      }

      if (written?.values?.["ui.fontScale"] !== 1.75) {
        problems.push("a mutation must be on disk after close()");
      }

      if (testCase.corrupt) {
        const backups = readdirSync(sandbox).filter((name) =>
          name.startsWith("prefs-desktop.corrupt-"),
        );

        if (backups.length !== 1) {
          problems.push(
            `a corrupt file must be copied aside once, found ${backups.length} copy/copies`,
          );
        } else if (!readFileSync(path.join(sandbox, backups[0])).equals(original)) {
          problems.push("the corruption copy must hold the original bytes");
        }
      } else if (written?.values?.[testCase.key] !== testCase.value) {
        problems.push("the loaded value must survive a write");
      }

      for (const message of problems) {
        violations.push(violation(`${PREFS_DIR}/${testCase.file}`, "prefs-behaviour", message));
      }
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}
