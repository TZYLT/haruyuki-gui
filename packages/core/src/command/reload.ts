import type { RuntimeScope } from "../engine/client/types.js";

import type { CommandCall } from "./types.js";

const RELOAD_CAPABILITY = "slash.exec";
const RELOAD_COMMAND_ID = "reload";

/** Build a reload call for a conversation binding resolved by its host. */
export function createReloadCommand(runtime: RuntimeScope): CommandCall {
  return {
    capability: RELOAD_CAPABILITY,
    body: { command_id: RELOAD_COMMAND_ID },
    runtime,
  };
}

/** Identify the call that requires the host's reload authorization. */
export function isReloadCommand(call: CommandCall): boolean {
  return call.capability === RELOAD_CAPABILITY && call.body?.["command_id"] === RELOAD_COMMAND_ID;
}

/** Ask the engine to report device state for an already verified conversation. */
export function createReloadAvailabilitySync(runtime: RuntimeScope): CommandCall {
  return {
    capability: "conversation.sync",
    body: {
      force_device_status: true,
      recover_approvals: false,
      resume_interrupted_turn: false,
    },
    runtime,
  };
}
