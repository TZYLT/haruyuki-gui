/**
 * Keeps the settings capabilities off the generic command channel.
 *
 * The settings page has a narrow route: one IPC channel, a strict request
 * decoder, a tracked sender, a scope check and a connection generation. The
 * command channel is older and deliberately generic: it forwards a capability
 * name and a body to the engine. Without this gate a renderer could name a
 * settings-owned capability on that generic channel and skip every check the
 * settings route added.
 *
 * What is blocked is the set of capabilities whose only owner is a settings
 * action. Conversation list, message history, message send and abort keep the
 * generic path they had, because the Composer and the history page already use
 * it and do not need a settings-shaped request to do their work.
 *
 * The gate runs before the pane-reload policy; a blocked call never reaches the
 * command dispatcher, and a call the gate allows is still subject to whatever
 * authorisation is behind it.
 */

import type { CommandReply } from "@haruyuki/core";
import { isCapabilityName, SETTINGS_ROUTE_CAPABILITIES } from "@haruyuki/core";

import type { CommandAuthorize } from "./register.js";

/**
 * Capabilities only the settings actions may invoke.
 *
 * The table lives in the core capability vocabulary, where the names are
 * already owned and checked against the generated contract. This module only
 * reads it: the desktop shell must not copy wire ids or capability names of its
 * own, and a new settings action extends the core classification instead.
 */
const SETTINGS_ONLY_CAPABILITIES = SETTINGS_ROUTE_CAPABILITIES;

/** The capability name on one untrusted call, when it has one. */
function capabilityOf(call: unknown): string | null {
  if (typeof call !== "object" || call === null) return null;

  const capability = (call as Record<string, unknown>)["capability"];

  return typeof capability === "string" && capability !== "" ? capability : null;
}

/**
 * Whether a generic list call is asking the hidden-record question.
 *
 * The history listing is otherwise a normal capability: the Composer's identity
 * read asks for one agent's rows and never sets this flag. `hidden_only` belongs
 * to the hidden transcript, so allowing it through the generic path would let a
 * renderer list the records a settings action owns without the settings route's
 * authorisation. The shape is checked rather than the capability name, because
 * the desktop gate must not copy wire ids of its own.
 *
 * @param call the untrusted call payload
 * @returns whether the body asks for hidden records
 */
function asksForHiddenRecords(call: unknown): boolean {
  if (typeof call !== "object" || call === null) return false;

  const record = call as Record<string, unknown>;
  const body = record["body"];

  if (typeof body !== "object" || body === null) return false;

  const query = (body as Record<string, unknown>)["query"];

  if (typeof query !== "object" || query === null) return false;

  const selector = query as Record<string, unknown>;

  // Only absent fields or explicit false values select normal history.
  return [selector["hidden_only"], selector["include_hidden"]].some(
    (value) => value !== undefined && value !== false,
  );
}

/**
 * Compose a guard in front of the command authorisation.
 *
 * @param next the authorisation that already exists for this shell
 * @returns an authorisation that refuses settings-only capabilities first
 */
export function createSettingsCapabilityGuard(next: CommandAuthorize): CommandAuthorize {
  return (question) => {
    const capability = capabilityOf(question.call);

    if (
      capability !== null &&
      isCapabilityName(capability) &&
      SETTINGS_ONLY_CAPABILITIES.has(capability)
    ) {
      const refusal: CommandReply = {
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        detail: "this capability is only available through the settings page",
      };

      return refusal;
    }

    if (asksForHiddenRecords(question.call)) {
      return {
        ok: false,
        code: "COMMAND_CAPABILITY_UNAVAILABLE",
        detail: "hidden conversations are only available through the settings page",
      };
    }

    return next(question);
  };
}
