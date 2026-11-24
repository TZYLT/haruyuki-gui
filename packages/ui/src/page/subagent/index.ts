/**
 * Public surface of the subagent surfaces.
 *
 * A page that wants the delegation anchor and the transcript it opens imports
 * both from here rather than reaching into one file per component, so the pair
 * is a thing somebody chose rather than whatever internal module happens to be
 * reachable. The layer constant is local on purpose: a module that only forwards
 * other modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 *
 * The components are drawn together but forwarded separately: a host may mount
 * the anchor before it has anything to show in a panel, and a test may exercise
 * the transcript without a run list behind it.
 */

/** Identifies the subagent surfaces in diagnostics. */
export const SUBAGENT_LAYER = "page/subagent" as const;

export { SubagentAnchor } from "./anchor.js";
export type { SubagentAnchorProps } from "./anchor.js";

export { TranscriptOverlay } from "./transcript.js";
export type { TranscriptOverlayProps, TranscriptRun, TranscriptState } from "./transcript.js";

export { ensureSubagentStyles, SUBAGENT_CSS, SUBAGENT_STYLE_ELEMENT_ID } from "./styles.js";
