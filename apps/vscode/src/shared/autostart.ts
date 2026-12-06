/**
 * The autostart switch's wire: the action names, their parameters and the
 * reading the host answers with.
 *
 * Why this is its own shared module
 *   The settings page already speaks one narrow message family (see
 *   `./settings-panel.ts`). The two autostart verbs ride that family as two more
 *   action names, and this file is the one place that names them, reads the
 *   write's parameters and validates the answer. The extension host and the
 *   webview both import it, so a spelling cannot drift between the request and
 *   the handler.
 *
 * Why the reading is validated rather than cast
 *   The answer crosses a process boundary. A host build that reported a shape
 *   this page does not understand would otherwise have its fields read as
 *   `undefined` and drawn as "off"; the reader below refuses such an answer, and
 *   the section's failure arm is what the reader sees instead.
 *
 * Why no node builtin and no React
 *   This file is bundled into the webview as well as the extension host. It is
 *   the wire, not a machine boundary and not a renderer.
 */

import type { AutostartMachineState, AutostartReading } from "@haruyuki/ui";

/**
 * The two action names this switch sends.
 *
 * They are the shared page's own method names, so the host dispatch needs no
 * mapping table that could silently miss one verb.
 */
export const AUTOSTART_SETTINGS_ACTION_NAMES = ["readAutostartState", "setAutostart"] as const;

/** One autostart action name. */
export type AutostartSettingsActionName = (typeof AUTOSTART_SETTINGS_ACTION_NAMES)[number];

/** Longest sentence this family carries; the host quotes its own reasons. */
export const AUTOSTART_MAX_REASON = 2048;

/** Longest home path this family carries, independent of any filesystem limit. */
export const AUTOSTART_MAX_HOME = 4096;

/**
 * Whether a value is one of the autostart action names.
 *
 * @param value any value from the wire
 * @returns whether this switch owns it
 */
export function isAutostartSettingsActionName(
  value: unknown,
): value is AutostartSettingsActionName {
  return (
    typeof value === "string" &&
    (AUTOSTART_SETTINGS_ACTION_NAMES as readonly string[]).includes(value)
  );
}

/** Parameters of the one write verb: the state the reader asked for. */
export interface AutostartSetParams {
  readonly enabled: boolean;
}

/**
 * Read the write verb's parameters.
 *
 * The shared section only ever sends a boolean, so anything else is refused
 * rather than defaulted: guessing `true` would register a login item the reader
 * did not ask for.
 *
 * @param value the untrusted parameter record
 * @returns the parameters, or `null` when the payload is not this verb's
 */
export function readAutostartSetParams(value: unknown): AutostartSetParams | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const enabled = (value as Record<string, unknown>)["enabled"];

  return typeof enabled === "boolean" ? { enabled } : null;
}

/**
 * Read one reading off the wire.
 *
 * Only the declared members are checked: an extra field is ignored, because a
 * host that adds one is still answering the question this build asked.
 *
 * `state` is carried rather than dropped: `enabled` folds a missing task, a task
 * owned by another launcher and a failed query into the same `false`, so a page
 * that only saw the boolean would have to pick one of the three and be wrong
 * about the other two. A word this page does not draw is refused, like any other
 * unreadable member, so the section's failure arm speaks instead of a guess.
 *
 * @param value the untrusted answer
 * @returns the reading, or `null` when the shape is not one this page draws
 */
export function readAutostartReading(value: unknown): AutostartReading | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;

  const record = value as Record<string, unknown>;
  const enabled = record["enabled"];
  const home = record["home"];
  const supported = record["supported"];
  const reason = record["reason"];
  const state = record["state"];

  if (typeof enabled !== "boolean" || typeof supported !== "boolean") return null;
  if (typeof home !== "string" || home.length > AUTOSTART_MAX_HOME) return null;
  if (reason !== undefined) {
    if (typeof reason !== "string" || reason.length > AUTOSTART_MAX_REASON) return null;
  }
  if (state !== undefined && !isAutostartMachineState(state)) return null;

  return {
    enabled,
    home,
    supported,
    ...(state === undefined ? {} : { state }),
    ...(reason === undefined ? {} : { reason }),
  };
}

/**
 * Whether a value is one of the machine's own words.
 *
 * @param value any value from the wire
 * @returns whether the shared section can draw it
 */
function isAutostartMachineState(value: unknown): value is AutostartMachineState {
  return (
    typeof value === "string" &&
    (["registered", "absent", "stale", "unknown"] as readonly string[]).includes(value)
  );
}
