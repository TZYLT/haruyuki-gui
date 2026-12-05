/**
 * The settings link's autostart verbs: the action names, the port seam and the
 * one dispatch.
 *
 * Why the port is installed rather than threaded through the controller
 *   The login item is a property of this process and this machine, not of one
 *   engine lifetime: it survives a child restart and it is readable before the
 *   first child starts. The composition root installs it once at activation, the
 *   same way it installs the panel opener, and the settings link reads the cell
 *   when an action actually arrives. A shell with no port (a test, a build
 *   without the route) answers the page's ordinary unavailable failure instead
 *   of inventing a reading.
 *
 * Why the dispatch validates the parameters here
 *   The webview is another process boundary. The host refuses a payload that is
 *   not the one write verb's shape rather than defaulting an `enabled` it did
 *   not read: a default would silently register or remove a login item.
 */

import type { AutostartActions } from "@haruyuki/ui";

import {
  isAutostartSettingsActionName,
  readAutostartSetParams,
  type AutostartSettingsActionName,
} from "../shared/autostart.js";

/** The sentence the page draws when this build has no autostart route. */
export const AUTOSTART_UNAVAILABLE_SENTENCE = "Autostart is not available in this build.";

/** The installed port, or `null` before the composition root installs one. */
let installed: AutostartActions | null = null;

/**
 * Install the one autostart port this process serves.
 *
 * @param actions the host route, or `null` to remove the seam (tests only)
 */
export function setAutostartActions(actions: AutostartActions | null): void {
  installed = actions;
}

/**
 * The installed port, read at call time so a late install is still honoured.
 *
 * @returns the port, or `null` when this build has none
 */
export function autostartActions(): AutostartActions | null {
  return installed;
}

/**
 * Whether an action name belongs to the autostart switch.
 *
 * @param value any settings action name
 * @returns whether it is one of this route's verbs
 */
export function isAutostartSettingsAction(value: unknown): value is AutostartSettingsActionName {
  return isAutostartSettingsActionName(value);
}

/**
 * Run one autostart action against the port.
 *
 * A read is answered with the machine's state; a write is answered with the
 * state the machine holds afterwards, which may disagree with the request when
 * the write was refused. Rejections are reserved for a broken payload, so the
 * settings section's own failure arm is what a wiring defect reaches.
 *
 * @param actions the installed port
 * @param action the validated action name
 * @param params the untrusted parameters
 * @returns the page's value for that action
 */
export async function runAutostartSettingsAction(
  actions: AutostartActions,
  action: AutostartSettingsActionName,
  params: unknown,
): Promise<unknown> {
  if (action === "readAutostartState") return actions.readAutostartState();

  const request = readAutostartSetParams(params);

  if (request === null) throw new TypeError("The autostart write has no boolean `enabled`.");

  return actions.setAutostart(request.enabled);
}
