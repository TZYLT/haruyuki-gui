/**
 * The settings page's dependency record, assembled from what the controller owns.
 *
 * Why this is its own module
 *   The composition root is at the size this repository allows a file, and this
 *   record is the one place where three seams meet: the engine backend, the
 *   per-agent notice store and the native home picker. Kept beside the settings
 *   panel rather than inline, the two home verbs -- which are read at call time
 *   because the controller handle does not exist while this record is built --
 *   read as the small indirection they are instead of as three closures inside a
 *   hundred lines of assembly.
 *
 * Why the verbs are read through a function
 *   The settings link is created by a factory while the controller is still being
 *   built, and the panel host calls that factory only after the handle exists. A
 *   captured value would be `null` forever; reading the cell at the call keeps
 *   the refusal honest for the one moment it can still happen.
 */

import type { CompactionSettingsVerbs } from "./compaction-settings-dispatch.js";
import type { Controller, ControllerEditor } from "./controller-contract.js";
import type { ShellLog } from "./log.js";
import type {
  SettingsNoticeStore,
  SettingsPanelBackend,
  SettingsPanelDeps,
} from "./settings-panel.js";

/**
 * The pieces one record is built from; every member already exists.
 *
 * All of them belong to the controller, which is why this module takes them as
 * an argument rather than reaching for anything: a settings panel built over a
 * second instance of the notice store or the compaction verbs would answer with
 * facts the rest of the shell does not share.
 */
export interface ControllerSettingsDepsInput {
  /** The engine actions the panel dispatches through the child. */
  readonly settings: SettingsPanelBackend;
  /** The persistent per-agent notice store, shared with the child's answers. */
  readonly notices: SettingsNoticeStore;
  /** The compaction verbs, which run in this process. */
  readonly compaction: CompactionSettingsVerbs;
  /** The controller's home verbs, or `null` until the handle exists. */
  readonly actions: () => Pick<Controller, "inspectHomes" | "selectHome"> | null;
  /** The editor surfaces: the native picker and the confirmation, when present. */
  readonly editor: ControllerEditor | undefined;
  /** The diagnostic sink; never handed a directory or a message body. */
  readonly log: ShellLog;
}

/**
 * Build the settings panel's dependency record.
 *
 * @param input the backend, the stores, the home verbs and the editor surfaces
 * @returns the record the settings link reads
 */
export function createControllerSettingsDeps(
  input: ControllerSettingsDepsInput,
): SettingsPanelDeps {
  const pickHomeDirectory = input.editor?.pickHomeDirectory?.bind(input.editor);
  const confirmHome = input.editor?.confirmHome?.bind(input.editor);

  return {
    settings: input.settings,
    notices: input.notices,
    compaction: input.compaction,
    actions: {
      inspectHomes: (pickedHome) => {
        const actions = input.actions();

        if (actions === null) {
          return Promise.reject(new Error("the settings panel is not ready"));
        }

        return actions.inspectHomes(pickedHome);
      },
      selectHome: (home) => {
        const actions = input.actions();

        if (actions === null) {
          return Promise.reject(new Error("the settings panel is not ready"));
        }

        return actions.selectHome(home);
      },
    },
    ...(pickHomeDirectory === undefined ? {} : { pickDirectory: pickHomeDirectory }),
    ...(confirmHome === undefined ? {} : { confirmHome }),
    log: input.log,
  };
}
