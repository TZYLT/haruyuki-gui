/**
 * Styles for the message-block renderers.
 *
 * Same mechanism as the surface and component layers: one stylesheet emitted as
 * a string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, font size,
 * padding and radius comes from a token; no token reference carries a fallback,
 * because a fallback would hide the missing-slot case the token system exists to
 * surface.
 *
 * The code block is the one place that reads the code slots rather than the
 * neutral family: a fenced block is a distinct surface, and the palette layer
 * already owns its foreground, background, border and selection colours.
 *
 * Class names are prefixed `hz-message-` (the page layer's own namespace) rather
 * than `ui-`: the component layer owns `ui-`, and a page that painted with the
 * component namespace would make "is this class styled?" impossible to answer
 * from the class name alone.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const MESSAGE_STYLE_ELEMENT_ID = "haruyuki-ui-page-message";

/**
 * The message-block rules.
 *
 * The reading column is not set here: the page that composes the list owns the
 * measure, and a block that imposed its own width would disagree with the page
 * around it. What each block does own is how its content behaves when the column
 * is narrow.
 */
export const MESSAGE_CSS = `
.hz-message-list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  min-width: 0;
}

@keyframes hz-message-enter {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-message-block {
  min-width: 0;
  animation: hz-message-enter var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

/* Prose is the body step of the existing scale, not a new one. The only
   difference between the two roles is weight and placement, so a user turn and
   an agent turn read as one typographic system. */
.hz-message-text {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* A user turn is inset from the start and sits at the end of the column: the
   bubble is the speaker signal, so no second label is needed. */
.hz-message-text[data-role="user"] {
  width: fit-content;
  max-width: 100%;
  margin-inline-start: auto;
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-4);
  background-color: var(--ui-color-surface-2);
  font-weight: var(--ui-font-weight-2);
}

.hz-message-code {
  margin: var(--ui-space-0);
  overflow: hidden;
  border: 1px solid var(--ui-code-border);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-code-bg);
  color: var(--ui-code-fg);
  box-shadow: 0 1px 4px var(--ui-color-shadow-subtle);
}

.hz-message-code__info {
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-bottom: 1px solid var(--ui-code-border);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* Wrapping rather than horizontal scrolling is deliberate: a nested horizontal
   scroller inside the page's vertical scroller hides code to the right of the
   fold, and ordinary 80-100 column code already fits the reading column at this
   size. anywhere keeps a single long token from forcing the width. */
.hz-message-code__pre {
  margin: var(--ui-space-0);
  padding: var(--ui-space-4);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-3);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-message-code__pre::selection {
  background-color: var(--ui-code-selection);
}

/* Dense type marks a notice as metadata rather than a turn. The system variant
   is centred; a task notification is inset and tinted because its body is
   usually longer and benefits from a start-aligned measure. */
.hz-message-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-message-notice[data-category="system"] {
  justify-content: center;
  text-align: center;
}

.hz-message-notice[data-category="task-notification"] {
  border-color: var(--ui-color-info-1);
  background-color: var(--ui-color-info-2);
  color: var(--ui-color-info-1);
}

.hz-message-notice__label {
  font-weight: var(--ui-font-weight-2);
}

/* Reasoning is secondary content, so it takes the secondary text tone and a
   rule at the start: visually present, visually quieter than an answer. */
.hz-message-reasoning {
  padding-inline-start: var(--ui-space-4);
  border-inline-start: 2px solid var(--ui-color-border-subtle);
}

.hz-message-reasoning__toggle {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-1) var(--ui-space-2);
  border: none;
  border-radius: var(--ui-radius-2);
  background: transparent;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-message-reasoning__toggle:hover {
  background-color: var(--ui-color-surface-hover);
  color: var(--ui-color-neutral-1);
}

@keyframes hz-reasoning-open {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.hz-message-reasoning__text {
  margin: var(--ui-space-2) var(--ui-space-0) var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  animation: hz-reasoning-open var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-message-recall {
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
  overflow: hidden;
}

.hz-message-recall__toggle {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  width: 100%;
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: none;
  background: transparent;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  text-align: start;
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-message-recall__toggle:hover {
  background-color: var(--ui-color-surface-hover);
  color: var(--ui-color-neutral-1);
}

.hz-message-recall__chevron {
  display: inline-flex;
  flex-shrink: 0;
  transform: rotate(-90deg);
  transition: transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-message-recall[data-expanded="true"] .hz-message-recall__chevron {
  transform: rotate(0deg);
}

.hz-message-recall__summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.hz-message-recall__body {
  padding: var(--ui-space-2) var(--ui-space-3) var(--ui-space-3);
  border-top: 1px solid var(--ui-color-border-subtle);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  animation: hz-reasoning-open var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

/* An error keeps the danger tone for the frame and the original wording for
   the body. The detail is monospace because it is usually a stack or a wire
   payload, where proportional text destroys the thing being read. */
.hz-message-error {
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-danger-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-message-error__label {
  margin: var(--ui-space-0);
  font-weight: var(--ui-font-weight-2);
}

.hz-message-error__text {
  margin: var(--ui-space-2) var(--ui-space-0) var(--ui-space-0);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-message-error__type {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-message-error__detail {
  margin: var(--ui-space-2) var(--ui-space-0) var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* The placeholder a future engine's block lands in. It is a warning tone, not a
   neutral one: content that could not be interpreted is something the reader
   should notice rather than scroll past. */
.hz-message-unknown {
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px dashed var(--ui-color-warning-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-message-unknown__label {
  margin: var(--ui-space-0);
  font-weight: var(--ui-font-weight-2);
}

.hz-message-unknown__payload {
  margin: var(--ui-space-2) var(--ui-space-0) var(--ui-space-0);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* A compaction's summary: the heading, the counts the engine recorded, and the
   disclosure holding the text. It is drawn as a quiet card rather than an alert,
   because it is not a failure -- it is what the reader has instead of the
   history above it. The fill is a surface step and the words take the text
   steps: the neutral family is solved as text on a surface, so a fill taken from
   it would be a dark slab behind dim text in the light theme, while this card
   has to read as a light card where the page is light and a dark one where it is
   dark. The border is the one place the non-text step belongs. */
.hz-message-summary {
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  box-shadow: 0 1px 4px var(--ui-color-shadow-subtle);
}

.hz-message-summary__title {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
}

.hz-message-summary__counts {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  color: var(--ui-color-neutral-2);
}

.hz-message-summary__toggle {
  margin-block-start: var(--ui-space-2);
  padding: var(--ui-space-1) var(--ui-space-2);
  border: none;
  border-radius: var(--ui-radius-2);
  background: none;
  color: var(--ui-color-accent-1);
  font: inherit;
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-message-summary__toggle:hover {
  background-color: var(--ui-color-surface-hover);
  color: var(--ui-color-accent-2);
}

.hz-message-summary__toggle:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

/* The text is plain prose with its own paragraph breaks: the summariser wrote
   them, so pre-wrap keeps them and nothing re-parses the string. */
.hz-message-summary__text {
  margin: var(--ui-space-2) var(--ui-space-0) var(--ui-space-0);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

/* A compaction's cut point. It sits in the same family as the topic divider, so
   a reader meets one kind of rule between stretches of a conversation rather
   than two competing marks, but it is drawn with a heavier rule and the body
   step: a fold removed content, and a mark that recedes like a topic name would
   understate what happened above it. */
.hz-message-boundary {
  display: block;
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding-block-start: var(--ui-space-2);
  padding-block-end: var(--ui-space-2);
  border-block-start: 2px solid var(--ui-color-neutral-3);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

/* The two disclosures are real controls, so a keyboard user must be able to see
   where focus is. The ring matches the component layer's focus treatment; it is
   not removed without a replacement. */
.hz-message-reasoning__toggle:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}
`;

/**
 * Install the token sheet and the message sheet, once each.
 *
 * Called from a renderer's render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every page to remember a
 * setup call -- and a page that forgot it would draw unstyled prose.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the message rules
 */
export function ensureMessageStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureMessageStyles needs a Document; none was passed and none is ambient");
  }

  installTokens(target);

  const existing = target.getElementById(MESSAGE_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = MESSAGE_STYLE_ELEMENT_ID;
  style.textContent = MESSAGE_CSS;
  target.head.appendChild(style);

  return style;
}
