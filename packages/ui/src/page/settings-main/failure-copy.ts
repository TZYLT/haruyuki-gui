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

/**
 * The host's own reason for a failure, or `null` when it sent none.
 *
 * The phase sentence says what to do next; it cannot say *why*. A refused create
 * that reported only "the engine refused the change" left a measured page with
 * nothing to act on, while the reply carried a concrete reason the reader could
 * have used. The reason is returned verbatim -- it is the engine's or the host's
 * own words, already redacted by the layer that received them -- and the sentence
 * that frames it belongs to the catalogue, so this function never composes copy.
 *
 * An all-whitespace reason is `null`: a detail line holding nothing but spaces
 * would draw as an empty row under the phase sentence.
 *
 * @param failure the failure the host reported
 * @returns the trimmed reason, or `null`
 */
export function failureDetailOf(failure: SettingsFailure): string | null {
  const detail = failure.detail?.trim() ?? "";

  return detail === "" ? null : detail;
}
