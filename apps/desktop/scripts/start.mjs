#!/usr/bin/env node
/**
 * Start the built shell, and survive a runtime that cannot start from this tree.
 *
 * Why this exists
 *   Electron must sometimes be started from a copy of its runtime kept outside the
 *   checkout. On a host where a workspace tree denies child deletion or is
 *   otherwise protected, the installed runtime exits with `STATUS_BREAKPOINT`
 *   (`0x80000003`) before any script of ours runs -- no window, no log line, and
 *   the same bytes started from a sibling directory work. Copying the runtime
 *   elsewhere is the only lever the application has, because the app itself never
 *   gets to execute.
 *
 *   The retry is therefore evidence-driven, not a policy: the first launch is the
 *   ordinary one, and a staged copy is used only when that launch ended with the
 *   breakpoint status. Every other exit is reported as it is, so a real crash is
 *   never silently replayed from another directory.
 *
 * What is staged, and what is not
 *   Only the Electron runtime (`electron.exe` and the resources beside it). The
 *   application bundle stays under `dist/`, so the dev layout still resolves the
 *   engine, the watchdog and the renderer from this checkout. The copy is cached
 *   per Electron version under the user's local application data, so a second
 *   start does not copy again.
 *
 * Environment
 *   `ELECTRON_RUN_AS_NODE` is removed from the child's environment. When it is
 *   inherited (a shell that set it for tooling), the binary runs as plain Node,
 *   no window opens, and the failure looks like "the shell does not start".
 *
 * Exit code
 *   The Electron process's own code is forwarded, so a caller keeps the contract
 *   the README states. If the runtime cannot start from either location, the exit
 *   code is 1 and the two codes are printed.
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Windows' `STATUS_BREAKPOINT`, as Node reports a child's exit code. */
const STATUS_BREAKPOINT = 2147483651;

/** Where the staged runtime is cached; one directory per Electron version. */
const STAGING_PARENT = "haruyuki";

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, "..");
const mainBundle = path.join(appRoot, "dist", "main", "main.cjs");
const requireFromHere = createRequire(import.meta.url);

/**
 * Tell the operator one line about a fallback, on stderr.
 *
 * @param message what happened
 */
function note(message) {
  process.stderr.write(`[haruyuki] ${message}\n`);
}

/**
 * The Electron runtime's directory and version, as this workspace installed it.
 *
 * @returns the binary path and the version string
 */
function installedRuntime() {
  const binary = requireFromHere("electron");
  const { version } = requireFromHere("electron/package.json");

  return { binary, version };
}

/**
 * A copy of the runtime that no longer lives under this checkout.
 *
 * The copy is made once per version and marked with a ready file only after it
 * completed, so an interrupted copy is retried rather than trusted.
 *
 * @param sourceBinary the installed `electron.exe`
 * @param version the Electron version the copy belongs to
 * @returns the staged binary path
 */
async function stagedRuntime(sourceBinary, version) {
  const base =
    process.env["LOCALAPPDATA"] ?? process.env["XDG_CACHE_HOME"] ?? tmpdir();

  const target = path.join(base, STAGING_PARENT, "electron-runtime", version);
  const ready = path.join(target, ".ready");

  if (existsSync(ready)) {
    return path.join(target, path.basename(sourceBinary));
  }

  const source = path.dirname(sourceBinary);
  const staging = `${target}.partial`;

  note(`copying the Electron ${version} runtime to ${target} (one time)`);

  await rm(staging, { recursive: true, force: true });
  await mkdir(path.dirname(target), { recursive: true });
  await cp(source, staging, { recursive: true, force: true });

  // Rename is the commit point: a half-written directory never carries `.ready`.
  await rm(target, { recursive: true, force: true });
  await rename(staging, target);
  await writeFile(ready, `${version}\n`, "utf8");

  return path.join(target, path.basename(sourceBinary));
}

/**
 * Launch the shell and resolve with its exit status.
 *
 * Signals are forwarded so an interactive stop reaches Electron instead of
 * leaving an orphan window behind.
 *
 * @param binary the runtime to run
 * @returns the exit code, or 1 when it ended without one
 */
function launch(binary) {
  const env = { ...process.env };

  delete env["ELECTRON_RUN_AS_NODE"];

  // `pnpm start -- --flag` hands the separator through as an argument of its
  // own; Electron would treat it as the end of its options, so it is dropped.
  const extra = process.argv.slice(2).filter((argument) => argument !== "" && argument !== "--");

  const child = spawn(binary, [mainBundle, ...extra], {
    stdio: "inherit",
    env,
  });

  const forward = (signal) => {
    if (!child.killed) child.kill(signal);
  };

  process.on("SIGINT", () => forward("SIGINT"));
  process.on("SIGTERM", () => forward("SIGTERM"));

  return new Promise((resolve) => {
    child.on("error", (error) => {
      note(`could not start ${binary}: ${error.message}`);
      resolve(1);
    });
    child.on("exit", (code) => resolve(code ?? 1));
  });
}

/**
 * Start the shell, retrying from a staged runtime only for the breakpoint exit.
 */
async function main() {
  if (!existsSync(mainBundle)) {
    note(`missing ${mainBundle}; run: pnpm --filter @haruyuki/desktop build`);
    process.exit(1);
  }

  const { binary, version } = installedRuntime();
  const first = await launch(binary);

  if (first !== STATUS_BREAKPOINT) {
    process.exit(first);
  }

  note(
    `the Electron runtime at ${binary} could not start (exit ${STATUS_BREAKPOINT}); ` +
      "retrying from a copy outside this checkout",
  );

  let staged;

  try {
    staged = await stagedRuntime(binary, version);
  } catch (error) {
    note(`could not stage the runtime: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(first);
  }

  const second = await launch(staged);

  if (second === STATUS_BREAKPOINT) {
    note(
      `the runtime also failed from ${staged} (exit ${second}); ` +
        `the installed one reported ${first}`,
    );
    process.exit(1);
  }

  process.exit(second);
}

await main();
