/**
 * Boot: wire the runtime for this window, then hand the engine to it.
 *
 * This is the one place that orders the three things a window needs before it can
 * show anything: the channels the renderer asks about (registered first, so an
 * early question is answered rather than rejected), the verification that decides
 * which bundle runs, and the initial start itself. It was extracted from
 * `shell.ts` unchanged when that file reached the repository's size ceiling: the
 * controller is about what happens *after* the engine exists, and this function
 * is about the moment before.
 */

import { app } from "electron";
import path from "node:path";

import { startShellEngine, type ShellEngineDeps } from "../supervision/engine-lifecycle.js";
import { registerHomeConflictIpc } from "./home-conflict-wiring.js";
import { computeRuntimeLayout } from "./layout.js";
import { registerPageIpc } from "./page-ipc.js";
import type { RuntimeShellDeps } from "./runtime-deps.js";
import { RuntimeController } from "./shell.js";
import { prepareRuntime } from "./startup.js";

/**
 * Wire the runtime for this window: verify, register channels, start D4.
 *
 * @param deps the shell's facts and callbacks
 */
export async function startRuntimeShell(deps: RuntimeShellDeps): Promise<void> {
  const layout = computeRuntimeLayout({
    isPackaged: app.isPackaged,
    appPath: deps.appPath,
    resourcesPath: process.resourcesPath,
    here: deps.here,
    userData: deps.userData,
    logsDir: deps.logsDir,
  });
  const controller = new RuntimeController(layout, deps);
  registerHomeConflictIpc(deps.ipcMain, controller.conflict);
  registerPageIpc({
    ipc: deps.ipcMain,
    window: deps.window,
    runtime: controller,
    homes: controller.homes,
    commands: deps.commands,
    send: (text, target, files) => controller.send(text, target, files),
    log: deps.onLog,
    ...(deps.initializeConversation === undefined
      ? {}
      : { initializeConversation: deps.initializeConversation }),
    ...(deps.resolveApproval === undefined ? {} : { resolveApproval: deps.resolveApproval }),
    ...(deps.drafts === undefined ? {} : { drafts: deps.drafts }),
  });

  const plan = await prepareRuntime({ layout, appVersion: deps.appVersion });

  if (!plan.ok) {
    controller.fail(plan.failure);
    return;
  }

  controller.applyPlan(plan);

  // The initial start happens outside the controller, so its claim is read here
  // and reported through the same wiring a restart uses.
  await controller.conflict.inspectBeforeStart(
    plan.state.engineHomeDir ?? controller.homes.current(),
  );

  const started = await startShellEngine({
    userData: deps.userData,
    appVersion: deps.appVersion,
    appPath: deps.appPath,
    bundlePath: plan.bundlePath,
    watchdogPath: plan.watchdogPath,
    onLog: deps.onLog,
    onCrash: deps.onCrash,
    quitSupervisor: deps.quitSupervisor,
    ...(plan.state.engineHomeDir === undefined ? {} : { engineHomeDir: plan.state.engineHomeDir }),
    onHost: (host) => {
      // Publication order is load-bearing. The composition root owns the command
      // path -- it disposes the previous command service and builds the pool for
      // this engine -- and the pair the shell shows is resolved through that path,
      // so it has to learn about the host first. Resolving before that asks a
      // command service that does not exist yet; the pair resolution retries while
      // the channel reports no connection, so it would usually recover, but a first
      // launch should not depend on that retry.
      deps.onHost(host);
      controller.attach(
        host,
        plan.externalInvalid === undefined
          ? undefined
          : `External engine unavailable; using the bundled engine (${plan.externalInvalid.reason}).`,
      );
    },
  });

  if (!started.ok) {
    // A window on its way out is not shown a failure page for a process it
    // deliberately stopped. Every other outcome is published the same way a
    // restart's failure is, so a refused home looks identical however it was
    // reached.
    if (started.reason !== "abandoned") {
      await controller.reportStartFailure(started, path.dirname(plan.bundlePath));
    }

    deps.onHost(null);
    return;
  }
}

/** Re-export for `main.ts` typing without importing D4 twice. */
export type { ShellEngineDeps };
