/**
 * The engine home this editor shell persists, and the default it falls back to.
 *
 * Why this is a setting rather than a file of our own
 *   A home is an absolute directory on this machine. The editor already owns
 *   the place a machine-scoped directory belongs, its settings tree, and a user
 *   who wants to know why the engine reads another directory can open that
 *   setting and see it. A private file under the storage root would be a second
 *   place to look with no UI of its own.
 *
 * Scope
 *   `haruyuki.home` is declared `machine` in the extension manifest and written
 *   to the Global configuration target. A home is local to one machine, so
 *   syncing it to another would point the engine at a directory that is not
 *   there; a workspace-scoped value would make two folders in one window use two
 *   different homes. The Global target is also where a machine-scoped setting is
 *   stored, so the declaration and the write agree.
 *
 * What this module deliberately does not do
 *   It reads and writes one setting and nothing else. It does not inspect a
 *   directory, start an engine, or decide that a stored path may be adopted:
 *   `discoverHomes` reports what a candidate is, `decideHomeSelection` requires
 *   an explicit confirm, and the composition root only calls {@link
 *   HomeSettingsPort.write} after a child started in the candidate. A read-only
 *   browse therefore has no write path at all.
 */

import { isAbsolute } from "node:path";

import { GLOBAL_CONFIGURATION_TARGET, type ConfigurationLike } from "./engine-source.js";

/** The configuration section both this shell's settings live in. */
export const HOME_SETTING_SECTION = "haruyuki";

/** The setting key, after {@link HOME_SETTING_SECTION}. */
export const HOME_SETTING_KEY = "home";

/**
 * What the shell needs to persist an engine home.
 *
 * `write("")` restores the shell's own default rather than naming it: the
 * default is composed from the storage root, which can move between editor
 * profiles, so an empty value is the only spelling of "use the default" that
 * survives a profile change.
 */
export interface HomeSettingsPort {
  /** @returns the stored absolute directory, or `undefined` when none is set */
  read(): Promise<string | undefined>;
  /**
   * Persist one home.
   *
   * @param home an absolute directory, or the empty string for the shell default
   */
  write(home: string): Promise<void>;
}

/**
 * Bind the home setting to the editor's configuration API.
 *
 * The reader trims, because a value pasted with a trailing newline is not a
 * different directory. A relative value is returned unchanged: deciding that it
 * is unusable belongs to the caller that can log which setting was ignored and
 * fall back, while hiding it here would make the setting look empty.
 *
 * @param getConfiguration `vscode.workspace.getConfiguration`, bound by the
 *   composition root so this module needs no runtime VS Code import
 * @returns the port the start path reads and the adoption path writes
 */
export function createVSCodeHomeSettings(
  getConfiguration: (section: string) => ConfigurationLike,
): HomeSettingsPort {
  return {
    async read(): Promise<string | undefined> {
      const configured = getConfiguration(HOME_SETTING_SECTION).get<string>(HOME_SETTING_KEY, "");
      const trimmed = typeof configured === "string" ? configured.trim() : "";

      return trimmed === "" ? undefined : trimmed;
    },

    async write(home: string): Promise<void> {
      const trimmed = home.trim();

      // A relative home would resolve against the extension host's working
      // directory here and against the core child's cwd at spawn. The two can
      // differ, and a setting that means one directory in one process and
      // another elsewhere is worse than a refused write.
      if (trimmed !== "" && !isAbsolute(trimmed)) {
        throw new TypeError(`an engine home must be absolute: ${trimmed}`);
      }

      await getConfiguration(HOME_SETTING_SECTION).update(
        HOME_SETTING_KEY,
        trimmed,
        GLOBAL_CONFIGURATION_TARGET,
      );
    },
  };
}
