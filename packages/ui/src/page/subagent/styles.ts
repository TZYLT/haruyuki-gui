/**
 * Styles for the subagent anchor and its transcript panel.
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
 * - **The anchor and the panel share one sheet.** They are two halves of one
 *   feature and are always drawn together, so a second `ensure*` function and a
 *   second element id would only add a way for the two halves to be styled
 *   differently. The id names the pair, not one component.
 * - **The panel sits above the page and dims what it covers.** The transcript is
 *   a read-only excursion: the reader leaves the conversation for a moment and
 *   comes back to exactly where they were, which is why the panel is an overlay
 *   rather than a route. `z-overlay` and `scrim` are the existing slots for that
 *   relationship; a hard-coded layer or a translucent literal would put this
 *   sheet outside the theme system.
 * - **Read-only is a layout fact as well as an absence of controls.** The body
 *   scrolls, the header and the footer do not, and no rule here reserves space
 *   at the bottom for a composer. A sheet that left room for one would invite
 *   the next change to fill it.
 *
 * The classes are prefixed `hz-subagent` rather than `ui-`: `hz-` is the page
 * layer's namespace and `ui-` belongs to the component layer, so "is this class
 * styled?" stays answerable from the class alone.
 */

import { ensureMessageStyles } from "../message/styles.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SUBAGENT_STYLE_ELEMENT_ID = "haruyuki-ui-page-subagent";

/**
 * The anchor and transcript rules.
 *
 * The anchor is a single flex row whatever element it is drawn as; the two
 * variants differ in treatment, not in geometry, so a line does not move when a
 * host starts or stops supplying `onOpen`.
 */
export const SUBAGENT_CSS = `
.hz-subagent-anchor {
  display: flex;
  align-items: baseline;
  gap: var(--ui-space-3);
  box-sizing: border-box;
  width: 100%;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  padding: var(--ui-space-1) var(--ui-space-4);
  border: none;
  background: transparent;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  text-align: start;
  white-space: nowrap;
}

/* The ellipsis lives on the sentence, not on the row: a child that relied on the
   parent to clip would push the row wider than the column and defeat it. */
.hz-subagent-anchor__text {
  flex: 1 1 auto;
  min-width: var(--ui-space-0);
  overflow: hidden;
  text-overflow: ellipsis;
}

/* Only the actionable form is a control, and its affordance has to be visible:
   a pointer, the accent tone the other disclosures in this layer use, and a
   focus ring. The plain form keeps the neutral tone and no pointer at all. */
.hz-subagent-anchor[data-clickable="true"] {
  cursor: pointer;
  color: var(--ui-color-accent-1);
}

.hz-subagent-anchor[data-clickable="true"]:hover {
  color: var(--ui-color-accent-2);
}

.hz-subagent-anchor[data-clickable="true"]:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

/* The overlay is the excursion itself. It covers the reading area rather than
   the whole desktop, so the frame around it stays where the reader left it. */
.hz-subagent-transcript {
  position: fixed;
  inset: var(--ui-space-0);
  z-index: var(--ui-z-overlay);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: var(--ui-space-6);
  box-sizing: border-box;
}

/* The dimmed ground. It is a sibling of the panel rather than its parent so the
   scrim cannot swallow the panel's own scroll area, and it carries no colour of
   its own beyond the overlay slot. */
.hz-subagent-transcript__scrim {
  position: absolute;
  inset: var(--ui-space-0);
  background-color: var(--ui-color-scrim);
}

/* The panel rises off the scrim on the surface step the other floating surfaces
   in this package use, and it clips its own rounded corners. It is height-bounded
   by the viewport, never by a literal, so a short window gets a shorter panel
   instead of a sheet that runs off the bottom. */
.hz-subagent-transcript__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  box-sizing: border-box;
  width: min(56rem, calc(100vw - var(--ui-space-6) * 2));
  max-height: calc(100vh - var(--ui-space-6) * 2);
  overflow: hidden;
  padding: var(--ui-space-6);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
}

/* The header is the panel's fixed top: the run's label and the one way out. */
.hz-subagent-transcript__header {
  display: flex;
  align-items: baseline;
  gap: var(--ui-space-4);
  min-width: var(--ui-space-0);
}

.hz-subagent-transcript__title {
  flex: 1 1 auto;
  min-width: var(--ui-space-0);
  margin: var(--ui-space-0);
  overflow: hidden;
  text-overflow: ellipsis;
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  white-space: nowrap;
}

/* Leaving the panel is the panel's most important control, so it is a real
   button: no bare glyph, no unlabelled icon, and a focus ring. */
.hz-subagent-transcript__close {
  flex: 0 0 auto;
  padding: var(--ui-space-2) var(--ui-space-4);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition: background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-subagent-transcript__close:hover {
  background-color: var(--ui-color-surface-3);
}

.hz-subagent-transcript__close:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

/* The chooser exists only when there is more than one run, so it is a row of
   tabs rather than a list: the reader switches between runs, they do not start
   anything. The selected one is marked with the accent frame. */
.hz-subagent-transcript__chooser {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
  padding-block-end: var(--ui-space-3);
  border-block-end: 1px solid var(--ui-color-neutral-3);
}

.hz-subagent-transcript__pick {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-subagent-transcript__option {
  max-width: 100%;
  overflow: hidden;
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

/* The selected run is marked structurally, not only by weight: the accent frame
   survives at a glance and in a theme where a bolder label reads the same as its
   neighbours. */
.hz-subagent-transcript__option[aria-current="true"] {
  border-color: var(--ui-color-accent-1);
  color: var(--ui-color-accent-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-subagent-transcript__option:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}

/* The body is the only scrolling region, and it is the transcript itself. It has
   no reserved bottom band: nothing in this panel is composed.
 */
.hz-subagent-transcript__body {
  flex: 1 1 auto;
  min-width: var(--ui-space-0);
  min-height: var(--ui-space-0);
  overflow: auto;
}

/* The run's label, in the code family: the engine names runs, so the name is read
   as a token rather than as a sentence, and it may be clipped. */
.hz-subagent-transcript__label {
  margin: var(--ui-space-0);
  overflow: hidden;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* The four states that are not a transcript are one sentence each. They share a
   geometry so stepping between them does not move the panel, and they read in the
   body family because they are the panel speaking, not the engine. */
.hz-subagent-transcript__state {
  margin: var(--ui-space-0);
  padding: var(--ui-space-6) var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  text-align: center;
  overflow-wrap: anywhere;
}

/* A failure is the engine's own sentence, passed through untouched, so it is
   drawn as pre-wrapped text: collapsing its whitespace would rewrite the message
   the engine chose. */
.hz-subagent-transcript__error {
  margin: var(--ui-space-0);
  color: var(--ui-color-danger-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.hz-subagent-transcript__retry {
  align-self: flex-start;
  margin-block-start: var(--ui-space-4);
  padding: var(--ui-space-2) var(--ui-space-4);
  border: 1px solid var(--ui-color-accent-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-accent-1);
  color: var(--ui-color-static-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
  cursor: pointer;
  transition: background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.hz-subagent-transcript__retry:hover {
  border-color: var(--ui-color-accent-2);
  background-color: var(--ui-color-accent-2);
}

.hz-subagent-transcript__retry:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
}
`;

/**
 * Install the token sheet, the message sheet and the subagent sheet, once each.
 *
 * Delegates the token sheet to {@link ensureMessageStyles} rather than installing
 * it here: the transcript body is a message-block list, so the tokens and the
 * block rules reach it through the sheet that list already needs. Repeating the
 * call is one `getElementById` after the first.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the subagent rules
 */
export function ensureSubagentStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error("ensureSubagentStyles needs a Document; none was passed and none is ambient");
  }

  ensureMessageStyles(target);

  const existing = target.getElementById(SUBAGENT_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SUBAGENT_STYLE_ELEMENT_ID;
  style.textContent = SUBAGENT_CSS;
  target.head.appendChild(style);

  return style;
}
