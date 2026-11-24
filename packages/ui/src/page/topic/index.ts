/**
 * Public surface of the topic divider.
 *
 * A page imports the divider and its stylesheet from here rather than reaching
 * into one file, so the way a topic break is drawn is a thing somebody chose.
 * The placement rule that decides *where* a divider goes lives with the grouping
 * that owns the page's blocks; this layer only draws the mark it is handed.
 *
 * The layer constant is local on purpose: a module that only forwards other
 * modules owns no behaviour, which is what the repository's ownership rule
 * rejects.
 */

/** Identifies the topic divider in diagnostics. */
export const TOPIC_LAYER = "page/topic" as const;

export { TopicDivider } from "./divider.js";
export type { TopicDividerProps } from "./divider.js";

export { ensureTopicStyles, TOPIC_CSS, TOPIC_STYLE_ELEMENT_ID } from "./styles.js";
