/**
 * Styles for the two settings bodies.
 *
 * Same mechanism as the page surface and the approval bar: one stylesheet
 * emitted as a string and injected once behind a fixed id, because the package
 * ships TypeScript source and cannot depend on a CSS loader. Every colour, size
 * and radius names an existing `--ui-*` slot, and no reference carries a
 * fallback -- a fallback would turn "this slot does not exist" into "this
 * renders roughly right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **A row is a definition list, not a table.** Each setting is a label and the
 *   value in force, in normal flow, so a long path wraps instead of pushing a
 *   column off the panel. A table would need a horizontal scrollbar for the one
 *   value that is always long -- a working directory -- and a scrolling settings
 *   panel hides the rows above it.
 * - **A secret field never shows a value.** The rule that makes it a password box
 *   is in the component, but the stylesheet keeps it out of reach of a host that
 *   overrides `input` attributes: the field has no `font` that reveals length
 *   cheaply and no autofill styling, so a filled box is never mistaken for a
 *   restored secret.
 * - **A verification badge is text, not a colour.** The three verification states
 *   differ by the words beside the row, and only the failure carries the danger
 *   edge. A green dot alone would be a claim a colour-blind reader cannot check.
 *
 * The classes are prefixed `hz-settings-main` so the page layer cannot collide
 * with the component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SETTINGS_MAIN_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings-main";

/** The two settings bodies' rules. */
export const SETTINGS_MAIN_CSS = `
.hz-settings-main {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-5);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  /* The body fills the bounded box the surface hands down, so the one scroller is
     the panel's own. A second overflow inside a row would trap a long path in a
     box with its own scrollbar, which is the state the reader cannot leave. */
  height: 100%;
  overflow-y: auto;
  padding: var(--ui-space-6);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-5);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-settings-main__section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  padding: var(--ui-space-5);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
}

.hz-settings-main__section-title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-settings-main__hint {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* One label/value pair. The label keeps a fixed measure so a column of rows lines
   up, and it may shrink: a narrow panel must not push the value out of view. */
.hz-settings-main__row {
  display: grid;
  grid-template-columns: minmax(var(--ui-space-0), 9rem) minmax(var(--ui-space-0), 1fr);
  gap: var(--ui-space-4);
  align-items: baseline;
  min-width: var(--ui-space-0);
}

.hz-settings-main__label {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* A path is machine text: the monospace family keeps separators visible and makes
   two similar directories distinguishable, which the body font does not. */
.hz-settings-main__value {
  min-width: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__value--text {
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
}

.hz-settings-main__value--absent {
  color: var(--ui-color-neutral-2);
  font-style: italic;
}

/* One provider's connect form. The name sits above the fields and is the form's
   accessible name; it is a heading rather than a label so several forms on one
   screen can be scanned by name without reading every field. */
.hz-settings-main__provider {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  min-width: var(--ui-space-0);
}

.hz-settings-main__provider-name {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The once-per-agent notice. It is set apart from the rows it describes by a
   warning edge and its own heading, because it is the one statement in this panel
   about a session that answers everything -- a reader skimming the rows must not
   take it for another row. */
.hz-settings-main__notice {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-4) var(--ui-space-5);
  border: 1px solid var(--ui-color-warning-1);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-3);
}

.hz-settings-main__notice-title {
  margin: var(--ui-space-0);
  color: var(--ui-color-warning-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__notice-body {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* "Once per agent" is a small qualifier, not a second paragraph: it explains why
   the notice is not expected to come back, and nothing else. */
.hz-settings-main__notice-once {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__rules {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-settings-main__rule {
  min-width: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__rule-scope {
  color: var(--ui-color-neutral-2);
}

/* Controls sit at the end of their row and wrap onto their own line when the
   panel is narrow, rather than compressing the field beside them to nothing. */
.hz-settings-main__controls {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-4);
  align-items: center;
  min-width: var(--ui-space-0);
}

/* The compact provider rows are bounded by a form-sized measure, and their action
   sits at the end of it. A settings card can be much wider than a form wants to
   be; a row stretched across the whole card would leave the action a screen away
   from the name it belongs to and turn the row into a mostly empty band. The
   measure is the row's own, so a narrow panel still fills it. The selector is the
   row's direct controls, not the connect form nested in the region below it. */
.hz-settings-main__section--provider-compact .hz-settings-main__list {
  gap: var(--ui-space-0);
}

.hz-settings-main__section--provider-compact .hz-settings-main__row {
  max-width: 40rem;
  padding-block: var(--ui-space-3);
  align-items: center;
}

.hz-settings-main__section--provider-compact .hz-settings-main__row + .hz-settings-main__row {
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-settings-main__section--provider-compact .hz-settings-main__label {
  color: var(--ui-color-neutral-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-settings-main__section--provider-compact .hz-settings-main__row > .hz-settings-main__value {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-2) var(--ui-space-4);
}

.hz-settings-main__section--provider-compact
  .hz-settings-main__row
  > .hz-settings-main__value
  > .hz-settings-main__controls {
  justify-content: flex-end;
  margin-inline-start: auto;
}

.hz-settings-main__section--provider-compact
  .hz-settings-main__row
  > .hz-settings-main__value
  > [data-testid^="settings-main-provider-region-"],
.hz-settings-main__section--provider-compact
  .hz-settings-main__row
  > .hz-settings-main__value
  > .hz-settings-main__warning,
.hz-settings-main__section--provider-compact
  .hz-settings-main__row
  > .hz-settings-main__value
  > [role="alert"],
.hz-settings-main__section--provider-compact
  .hz-settings-main__row
  > .hz-settings-main__value
  > .hz-settings-main__failure-detail {
  flex: 1 0 100%;
}

.hz-settings-main__section--provider-compact .hz-settings-main__provider {
  margin-top: var(--ui-space-2);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-settings-main__section--provider-compact .hz-settings-main__provider .hz-settings-main__controls {
  gap: var(--ui-space-3) var(--ui-space-4);
  align-items: flex-end;
}

.hz-settings-main__field {
  flex: 1 1 14rem;
  min-width: var(--ui-space-0);
}

.hz-settings-main__field-label {
  display: block;
  margin-bottom: var(--ui-space-2);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The preset fieldset has no border of its own: the browser default would draw a
   second frame inside the section frame, and a settings panel that looks like a
   group of groups is harder to scan. The legend keeps the label's measure. */
.hz-settings-main__fieldset {
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  border: none;
  min-width: var(--ui-space-0);
}

.hz-settings-main__fieldset[disabled] {
  color: var(--ui-color-neutral-2);
}

.hz-settings-main__list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
  min-width: var(--ui-space-0);
}

.hz-settings-main__choice {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-4);
  align-items: baseline;
  min-width: var(--ui-space-0);
}

.hz-settings-main__choice-handle {
  min-width: var(--ui-space-0);
  overflow-wrap: anywhere;
  color: var(--ui-color-neutral-2);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-1);
}

/* The verification badge: text, with the edge only on the failing state so a fault
   is visible without a colour-only signal. */
.hz-settings-main__verification {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__verification[data-tone="danger"] {
  border-color: var(--ui-color-danger-1);
  color: var(--ui-color-danger-1);
}

.hz-settings-main__verification[data-tone="success"] {
  border-color: var(--ui-color-success-1);
  color: var(--ui-color-success-1);
}

/* A warning about what disconnecting would change, shown before it is sent. It is
   a statement in the flow, not a floating prompt: the surface has no dialog of its
   own and adding one here would put an overlay in a page that must stay scrollable. */
.hz-settings-main__warning {
  margin: var(--ui-space-0);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-warning-1);
  border-radius: var(--ui-radius-1);
  color: var(--ui-color-warning-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

/* The status line under a write: transient confirmation or the reason it did not
   apply. Secondary colour, because none of it is a heading. */
.hz-settings-main__status {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-settings-main__status[data-tone="danger"] {
  color: var(--ui-color-danger-1);
}

.hz-settings-main__status[data-tone="warning"] {
  color: var(--ui-color-warning-1);
}

/* The host's own reason under a failure sentence. Smaller and neutral: it is a
   quotation, not a second heading, and an engine report often carries newlines
   that must stay readable instead of collapsing into one long line. */
.hz-settings-main__failure-detail {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}

/* A secret field: the component decides the type, this keeps a host stylesheet
   from making the value legible by widening the glyphs. Nothing here reveals a
   length beyond what a password box already does. */
.hz-settings-main__secret input {
  font-family: var(--ui-font-family-body);
  letter-spacing: normal;
}
`;

/**
 * Install the token sheet and the settings bodies' sheet, once each.
 *
 * Called from the bodies' render. Repeating the call is one `getElementById`
 * after the first, which is cheaper than requiring every host to remember a
 * setup call -- and a host that forgot it would draw an unstyled panel.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the rules
 */
export function ensureSettingsMainStyles(doc?: Document): HTMLStyleElement {
  const target = doc ?? globalThis.document;

  if (target === undefined) {
    throw new Error(
      "ensureSettingsMainStyles needs a Document; none was passed and none is ambient",
    );
  }

  installTokens(target);

  const existing = target.getElementById(SETTINGS_MAIN_STYLE_ELEMENT_ID);

  if (existing !== null) {
    return existing as HTMLStyleElement;
  }

  const style = target.createElement("style");
  style.id = SETTINGS_MAIN_STYLE_ELEMENT_ID;
  style.textContent = SETTINGS_MAIN_CSS;
  target.head.appendChild(style);

  return style;
}
