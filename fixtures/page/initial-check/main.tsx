/**
 * Browser entry for the initial-check fixture.
 *
 * One page runs per load, chosen by the query string: `?scenario=<page>:<arm>`.
 * The entry mounts the real shared page body for that pair and nothing else --
 * no router, no shell chrome, no state restored from a previous run. A capture
 * therefore differs between two runs only if the product differs, which is what
 * makes the images usable as evidence.
 *
 * The scenario list is imported from the harness rather than repeated here: one
 * matrix feeds both sides, so the harness cannot photograph a page that its own
 * file name describes differently.
 *
 * An unknown or missing pair refuses to render and says so in the document,
 * because a typo that silently produced a blank page would be captured as a
 * blank page and read as a product defect.
 */

import { createRoot } from "react-dom/client";

import { installTokens } from "../../../packages/ui/src/tokens/index.js";
import { SCENARIOS } from "../../../scripts/ui-e2e/initial-check-scenarios.mjs";

import { renderScenario } from "./scenarios.js";

/** The element the document mounts the page into. */
const element = document.getElementById("root");

if (element === null) {
  throw new Error("the initial-check entry needs a #root element");
}

/** Non-null alias, so the helper below does not close over a nullable value. */
const host = element;

/**
 * Report a refused query string in the document and stop.
 *
 * @param message what went wrong, in English
 * @returns never; the throw is what a harness listens for
 */
function refuse(message: string): never {
  host.textContent = message;

  throw new Error(message);
}

const requested = new URLSearchParams(window.location.search).get("scenario");

if (requested === null || requested === "") {
  refuse("the initial-check entry needs ?scenario=<page>:<arm>");
}

const separator = requested.indexOf(":");
const page = separator === -1 ? "" : requested.slice(0, separator);
const arm = separator === -1 ? "" : requested.slice(separator + 1);

const known = SCENARIOS.some((scenario) => scenario.page === page && scenario.arm === arm);

if (!known) {
  refuse(`the initial-check matrix has no scenario "${requested}"`);
}

// The token layer selects a palette by attribute, so it is installed before the
// first render: a page painted before the sheet arrives would be drawn with
// browser defaults and photographed that way.
installTokens(document);

createRoot(host).render(renderScenario(page, arm));
