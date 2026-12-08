/**
 * Styles for the topic divider.
 *
 * Same mechanism as the tool-call sheet next door: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, font size,
 * space and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback turns "this slot does not exist" into "this renders
 * roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **The divider is a rule between two topics, not a heading.** It takes the
 *   caption step in the secondary ink and a hairline above it. A heading size
 *   would compete with the conversation and make a topic name look like a
 *   section the reader can rely on for navigation, which is a promise this
 *   component does not keep.
 * - **The hairline belongs to the line's own box.** The border is on the
 *   divider, so the mark occupies the same place whether it follows a paragraph
 *   or a tool card -- a margin-collapsed border on a neighbour would move
 *   depending on what came before it.
 * - **The label may wrap; it may not be clipped.** A topic name is the engine's
 *   own words and can be long in any language. `overflow-wrap` breaks an
 *   unbroken name rather than letting it push the reading column wider, and
 *   there is no ellipsis: a truncated topic name is a name the reader cannot
 *   recognise.
 *
 * The classes are prefixed `hz-topic-divider` rather than `ui-`: `hz-` keeps the
 * page layer out of the component layer's namespace, so "is this class styled?"
 * stays answerable from the class alone.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const TOPIC_STYLE_ELEMENT_ID = "haruyuki-ui-page-topic";

/**
 * The divider's rules.
 *
 * Two marks, two classes. `.hz-topic-divider` names a topic that ended and is
 * drawn as a full-width rule above the turn that begins the next one.
 * `.hz-topic-current` names the topic that is still open: it carries a leading
 * rule instead of a full-width one, so the two are told apart by shape as well as
 * by label -- a reader who has just marked a topic must not mistake the opening
 * mark for the closing one.
 *
 * Neither has a state attribute worth styling on: the divider is not collapsible
 * or pending, and the current mark exists in exactly one state.
 */
export const TOPIC_CSS = `
@keyframes hz-topic-enter {
  from {
    opacity: 0;
    transform: translateY(var(--ui-space-1));
  }
  to {
    opacity: 1;
    transform: translateY(var(--ui-space-0));
  }
}

.hz-topic-divider {
  display: block;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding-block: var(--ui-space-2);
  border-block-start: 1px solid var(--ui-color-border-subtle);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  animation: hz-topic-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

.hz-topic-current {
  display: block;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border-inline-start: 2px solid var(--ui-color-accent-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-accent-3);
  color: var(--ui-color-accent-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  font-variant-numeric: tabular-nums;
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  animation: hz-topic-enter var(--ui-motion-duration-2) var(--ui-motion-easing-1) both;
}

@media (prefers-reduced-motion: reduce) {
  .hz-topic-divider,
  .hz-topic-current {
    animation: none;
  }
}
`;

/**
 * Install the token sheet and the divider sheet, once each.
 *
 * The tokens are installed here rather than borrowed from the message sheet: a
 * divider is drawn between messages but is not itself a message block, and a
 * host may compose it into a list that never installs the message sheet. Its
 * rules name tokens directly, so a divider without them would render as
 * unstyled text with no rule above it.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the divider rules
 */
export function ensureTopicStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureTopicStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(TOPIC_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = TOPIC_STYLE_ELEMENT_ID;
  style.textContent = TOPIC_CSS;
  target.head.appendChild(style);

  return style;
}
