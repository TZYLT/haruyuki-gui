/**
 * The one question the picker asks about an engine's version.
 *
 * Why this is a module
 *   Choosing an engine is a directory question, but trusting it is a version
 *   question: the bundled lock says which engine this app was verified against,
 *   and a different one may write state it cannot read. Reading that lock,
 *   comparing it and asking the user is one self-contained exchange with the
 *   window -- no engine lifecycle, no controller state -- and keeping it here is
 *   what keeps `shell.ts`, already at the repository's size ceiling, from
 *   carrying dialog copy it uses once.
 *
 * Why an unreadable lock means "no warning"
 *   A missing or malformed lock is a packaging fault, not evidence about the
 *   chosen engine, and refusing every pick because the app cannot read its own
 *   file would make the picker useless for the case it exists for. The version
 *   the lock names is the only fact worth warning about.
 */

import { readFile } from "node:fs/promises";

import { dialog, type BrowserWindow } from "electron";

/**
 * Read the engine version the lock file names, when it names one.
 *
 * @param lockPath the bundled lock's path
 * @returns the version, or `undefined` when the file is absent or says nothing
 */
async function readLockVersion(lockPath: string): Promise<string | undefined> {
  try {
    const text = await readFile(lockPath, "utf8");
    const parsed: unknown = JSON.parse(text);

    if (typeof parsed === "object" && parsed !== null) {
      const version = (parsed as Record<string, unknown>)["engineVersion"];

      return typeof version === "string" ? version : undefined;
    }
  } catch {
    return undefined;
  }

  return undefined;
}

/**
 * Warn about an engine whose version differs from the lock's.
 *
 * A matching version, an engine that reports none, or a lock that is unreadable
 * all mean there is nothing to warn about, and the pick goes ahead without a
 * dialog. The dialog is only for a combination this app was not verified against.
 *
 * @param window the window the dialog belongs to
 * @param lockPath the bundled lock's path
 * @param engineVersion the chosen engine's version, when it reported one
 * @returns whether the pick may go ahead
 */
export async function confirmUntestedVersion(
  window: BrowserWindow,
  lockPath: string,
  engineVersion: string | undefined,
): Promise<boolean> {
  const lockVersion = await readLockVersion(lockPath);

  if (lockVersion === undefined || engineVersion === undefined || engineVersion === lockVersion) {
    return true;
  }

  const confirm = await dialog.showMessageBox(window, {
    type: "warning",
    buttons: ["Cancel", "Use anyway"],
    defaultId: 0,
    cancelId: 0,
    title: "Untested engine version",
    message: `This engine is ${engineVersion}; the bundled engine is ${lockVersion}.`,
    detail: "It may write state this app cannot read. Use it only if you trust the directory.",
  });

  return confirm.response === 1;
}
