/**
 * The settings page's engine-home views: the two pure translations from the
 * host's model into the browser-safe shapes the document draws.
 *
 * ## Why this is its own module
 *
 * These are the only two functions in the settings link that read no message,
 * open no dialog and touch no webview: they map one host-side value onto the
 * shape the page draws. Keeping them beside the link made that file carry a
 * concern it does not use, and the link is at the source-file size limit; the
 * translation is small, pure and worth naming on its own.
 *
 * ## What is deliberately dropped
 *
 * A candidate's `origin` and the discovery's `picked` field are host bookkeeping:
 * the page never chooses by origin, and a candidate that is adoptable is offered
 * by path. The current status is kept because "the directory you are in is no
 * longer usable" is a fact the page must draw.
 */

import type { HomeDiscovery } from "@haruyuki/core/engine";

import type { HomeSelectionOutcome } from "./controller-contract.js";
import type { SettingsHomeSelectionOutcome, SettingsHomeState } from "../shared/settings-panel.js";

/**
 * Translate the shared discovery into the webview's view.
 *
 * @param discovery the read-only model answer
 * @returns the browser-safe state
 */
export function settingsHomeStateOf(discovery: HomeDiscovery): SettingsHomeState {
  const standard = discovery.standard;

  return {
    current: { path: discovery.current.path, status: discovery.current.status },
    standard:
      standard === null
        ? null
        : {
            path: standard.path,
            status: standard.status,
            isCurrent: standard.isCurrent,
            adoptable: standard.adoptable,
          },
  };
}

/**
 * Translate a selection outcome into the webview's answer.
 *
 * @param outcome what the controller did
 * @returns the browser-safe outcome
 */
export function settingsHomeOutcomeOf(outcome: HomeSelectionOutcome): SettingsHomeSelectionOutcome {
  if (outcome.kind === "adopted") {
    return { kind: "adopted", home: outcome.home };
  }

  return {
    kind: "kept",
    reason: outcome.reason,
    home: outcome.home,
    ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
  };
}
