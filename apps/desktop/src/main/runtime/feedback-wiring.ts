/**
 * The desktop's composition of the local feedback report.
 *
 * Why this module exists
 *   `registerFeedbackReportIpc` owns attribution, masking and the reply; it knows
 *   nothing about Electron's paths, the shell's version or its window opener.
 *   This module is that seam, so the command routes file names one function, and
 *   no user directory or product fact is written twice.
 *
 * Why the engine facts are projected here
 *   The live engine's facts reach the shell as the mod-command port: an
 *   `app_server_info` answer and a readiness flag. The report states exactly that
 *   -- the version, protocol and backend the engine itself published, and whether
 *   the connection is up -- and `null` for a degradation list the port cannot
 *   read. A guessed degradation list would be a claim about a crash nobody
 *   observed.
 *
 * What it never does
 *   It reads no transcript, writes no window state and names no capability.
 *   Everything user-visible about this route is either the shared declaration or
 *   the report the shared module builds.
 */

import { app, shell } from "electron";

import type { FeedbackAppFacts, FeedbackEngineFacts, ModCommandEngineFacts } from "@haruyuki/core";

import type { IpcMain } from "electron";

import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";
import { registerFeedbackReportIpc } from "./feedback-ipc.js";

/** The part of `ipcMain` registration needs. */
export type FeedbackIpcMain = Pick<IpcMain, "handle" | "removeHandler">;

/** Everything the desktop contributes to the route. */
export interface FeedbackWiringOptions {
  readonly ipc: FeedbackIpcMain;
  readonly bindings: PaneBindingRegistry;
  readonly ledger: SenderLedger;
  /** The lifecycle's engine port: readiness plus the published server info. */
  readonly engine: ModCommandEngineFacts;
  /** Diagnostic sink; codes and counters only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** @param value any value @returns a non-blank string, or `null` */
function textOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The app facts the report states.
 *
 * Read at export time, not cached: a report written after an update must name
 * the version that actually wrote it.
 *
 * @returns the version, the runtimes, the platform and the locale
 */
export function feedbackAppFacts(): FeedbackAppFacts {
  return {
    version: app.getVersion(),
    electron: process.versions.electron ?? "unknown",
    node: process.versions.node,
    platform: process.platform,
    arch: process.arch,
    locale: app.getLocale(),
  };
}

/**
 * The engine facts the report states, or `null` when none can be read.
 *
 * The `app_server_info` answer is untrusted: it crosses from the child, so every
 * field is read by type and a missing one stays `null` rather than becoming an
 * empty string a reader would take for a fact.
 *
 * @param engine the lifecycle's engine port
 * @returns the projected facts, or `null` when the port cannot answer
 */
export function feedbackEngineFacts(engine: ModCommandEngineFacts): FeedbackEngineFacts | null {
  let info: unknown;
  let connected: boolean;

  try {
    info = engine.appServerInfo();
    connected = engine.ready();
  } catch {
    return null;
  }

  const record = typeof info === "object" && info !== null ? (info as Record<string, unknown>) : {};

  return {
    version: textOf(record["engineVersion"]),
    protocolVersion: textOf(record["protocolVersion"]),
    backend: textOf(record["backend"]),
    watchdog: connected ? "connected" : "not connected",
    degradations: null,
  };
}

/**
 * Register the local feedback report route.
 *
 * @param options the route's deps, the window openers and the engine port
 * @returns an idempotent unregister
 */
export function registerFeedbackWiring(options: FeedbackWiringOptions): () => void {
  return registerFeedbackReportIpc({
    ipc: options.ipc,
    bindings: options.bindings,
    ledger: options.ledger,
    paths: () => ({ userData: app.getPath("userData"), logDir: app.getPath("logs") }),
    app: feedbackAppFacts,
    engine: () => feedbackEngineFacts(options.engine),
    openPath: (target) => shell.openPath(target),
    ...(options.log === undefined ? {} : { log: options.log }),
  });
}
