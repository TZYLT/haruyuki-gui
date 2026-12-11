/**
 * The core child's process entry.
 *
 * This file is what the build ships as `dist/core.mjs`: the extension host forks
 * that artifact and waits for `ready`, so a bundle that only *exports* the loop
 * would make the host wait out its whole boot budget and then fail. It runs the
 * message loop with the seams a real process injects, and it explains itself
 * when somebody forks it without a channel.
 *
 * The wiring it hands over lives beside it, split by what each piece owns:
 *
 * - `./entry/wiring.ts` builds the three seams over one process lifetime and
 *   keeps the process-wide session store;
 * - `./entry/engine-wiring.ts` starts one engine and wires the command service
 *   over it, which is the only place an engine lifetime is created or ended;
 * - `./entry/reload-sync.ts` asks each verified binding's runtime to report
 *   itself, once per engine generation;
 * - `./entry/spawn.ts` builds the host port proxy and the spawn spec.
 *
 * Nothing here imports `vscode`: this file runs in the child, where that module
 * does not exist.
 */

import { runCoreMain } from "./main.js";
import { createWiring } from "./entry/wiring.js";

/** Cap on the idle wait of a hand-run; a host-forked child never reaches it. */
const IDLE_INTERVAL_MS = 1 << 30;

/**
 * Report a run that has no host, then stay idle.
 *
 * The extension host always forks this bundle with an IPC channel, so a missing
 * channel means somebody ran the artifact by hand. Exiting immediately with code
 * 0 is exactly the failure this entry exists to remove: a boot that did nothing
 * would be indistinguishable from a working one. The run therefore says what it
 * needs and keeps running, so an operator sees a live process and one line of
 * diagnostics instead of a silent success.
 */
function runWithoutHost(): void {
  process.stderr.write(
    "core entry: no IPC channel; this child is forked by the extension host and cannot serve a bare run\n",
  );

  setInterval(() => undefined, IDLE_INTERVAL_MS);
}

/** The process entry: a forked child runs the loop, a bare run explains itself. */
function main(): void {
  if (process.channel === undefined) {
    runWithoutHost();
    return;
  }

  runCoreMain(createWiring());
}

main();
