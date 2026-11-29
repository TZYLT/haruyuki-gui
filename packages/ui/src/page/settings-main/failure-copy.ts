/**
 * The wording for one failed operation, chosen by the phase that failed.
 *
 * Three sentences rather than one, because the three phases lead a reader to
 * different next steps: a read failure is worth retrying, a save failure means the
 * request was refused, and an effect failure means the change may or may not have
 * landed and should not be repeated blind. Both bodies and the connect form share
 * this function so the same phase cannot be described two ways on one screen.
 */

import type { SettingsFailure, SettingsMainCopy } from "./contract.js";

/**
 * The sentence for a failure.
 *
 * @param failure the failure the host reported
 * @param copy the injected wording
 * @returns the sentence for its phase
 */
export function failureSentence(failure: SettingsFailure, copy: SettingsMainCopy): string {
  switch (failure.phase) {
    case "read":
      return copy.readFailed;
    case "save":
      return copy.saveFailed;
    case "effect":
      return copy.effectUnconfirmed;
  }
}
