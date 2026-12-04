/**
 * The isolated engine probe for the mod command send path.
 *
 * Why it is a test file even though it reports rather than asserts
 *   The repository has no second TypeScript runner for a script: vitest is the
 *   one that can import the source tree without a build. The probe is therefore
 *   skipped by default and runs only when `HARUYUKI_MOD_PROBE_BUNDLE` names an
 *   engine bundle. That keeps the ordinary suite free of a child process while
 *   making the probe reproducible with one environment variable.
 *
 * What it proves, and what it cannot
 *   It starts the real engine bundle in a throw-away directory (a fresh
 *   `HARUYUKI_HOME` and token directory, no user data), reads the untouched
 *   handshake frame, and reports whether `app_server_info.capabilities`
 *   advertises `mod_command_receipts`. The production gate only sends when that
 *   flag is exactly `true`, so the probe is the direct evidence for whether a
 *   send can be exercised against this bundle at all. A bundle that predates the
 *   flag is reported as such; the probe never fakes a send through the gate.
 *
 *   The wire half of the send path is exercised separately against a synthetic
 *   server in `send.test.ts`; this file is the real-bundle half.
 *
 * No Electron: the engine is a Node program, and the probe spawns it with the
 * Node executable that runs this test. No window is opened, and nothing outside
 * the temporary directory is written.
 */

import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Engine, modCommandReceiptsAdvertised } from "@haruyuki/core";
import { describe, expect, it } from "vitest";

/** The bundle the caller named, or nothing (which skips this file). */
const BUNDLE = process.env["HARUYUKI_MOD_PROBE_BUNDLE"];

/**
 * Read the capability flags from the handshake's untouched frame.
 *
 * @param info what `appServerInfo` reported, or `null`
 * @returns the flags map, or `null` when the frame carried none
 */
function capabilitiesOf(info: unknown): Record<string, unknown> | null {
  if (typeof info !== "object" || info === null) return null;

  const raw = (info as { readonly raw?: unknown }).raw;
  const record = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : null;
  const capabilities = record?.["capabilities"];

  return typeof capabilities === "object" && capabilities !== null
    ? (capabilities as Record<string, unknown>)
    : null;
}

describe.skipIf(BUNDLE === undefined || !existsSync(BUNDLE ?? ""))(
  "mod command engine probe (opt-in)",
  () => {
    it("starts the real bundle in isolation and reports its receipt capability", async () => {
      const bundle = BUNDLE as string;
      const root = await mkdtemp(join(tmpdir(), "haruyuki-mod-probe-"));
      const home = join(root, "home");
      const tokenDir = join(root, "tokens");
      const engine = new Engine();

      await mkdir(home, { recursive: true });
      await mkdir(tokenDir, { recursive: true });

      try {
        const info = await engine.start({
          spawnSpec: {
            exePath: process.execPath,
            bundlePath: bundle,
            argvPrefix: ["server", "--ws-auth", "capability-token", "--ws-token-file"],
            cwd: root,
            env: {
              ...(process.env as Record<string, string>),
              HARUYUKI_HOME: home,
            },
            stdio: "pipe",
            windowsHide: true,
            detached: false,
          },
          tokenDir,
        });

        const capabilities = capabilitiesOf(info);
        const advertised = modCommandReceiptsAdvertised(info);

        // Printed as one machine-readable line so the report can quote the run
        // rather than paraphrase it.
        console.log(
          `MOD_PROBE ${JSON.stringify({
            state: engine.state,
            engineVersion: info.engineVersion,
            protocolVersion: info.protocolVersion,
            backend: info.backend,
            receiptCapability: capabilities?.["mod_command_receipts"] ?? null,
            advertised,
          })}`,
        );

        expect(engine.state).toBe("ready");
        expect(info.engineVersion).toBeTypeOf("string");
      } finally {
        try {
          await engine.stopGraceful();
        } catch {
          // A stop failure is teardown noise; the process is killed by the
          // temporary directory's removal below in the worst case.
        }

        await rm(root, { recursive: true, force: true });
      }
    }, 120_000);
  },
);
