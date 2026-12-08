/**
 * Styles for the secrets and experiments surfaces, and the field anchors the
 * working-directory row mounts.
 *
 * Same mechanism as the other settings bodies: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, size and
 * radius names an existing `--ui-*` slot, and no reference carries a fallback --
 * a fallback would turn "this slot does not exist" into "this renders roughly
 * right", which is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **A section, not a card.** These surfaces are mounted inside a settings
 *   route that already owns its frame, so they carry no border, fill or shadow of
 *   their own. The only separator is the spacing between rows.
 * - **A secret row shows a name and a state.** There is no rule here for a value
 *   because there is no value: the list draws a key name and the word that says
 *   one is stored. A rule that styled a "hidden value" would invite a later
 *   change to fill it.
 * - **An anchor is invisible until focused.** The anchor exists so a command can
 *   put a reader on one field. It must not add a heading, a box or a gap that the
 *   page would then have to style around; the focus ring is drawn only when the
 *   element is focused from the keyboard.
 *
 * The classes are prefixed `hz-gap` so the page layer cannot collide with the
 * component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SETTINGS_GAP_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings-gap";

/** The two surfaces' rules and the field anchor's. */
export const SETTINGS_GAP_CSS = `
.hz-gap-panel {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  box-sizing: border-box;
  min-width: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-gap-panel__heading {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__description {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__scope {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2) var(--ui-space-5);
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
}

.hz-gap-panel__scope-item {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-gap-panel__scope-term {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-gap-panel__scope-value {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
}

.hz-gap-panel__state {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-gap-panel__working {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
}

.hz-gap-panel__list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-gap-panel__row {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--ui-space-2) var(--ui-space-4);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
}

.hz-gap-panel__row-main {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-gap-panel__row-title {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
}

.hz-gap-panel__row-meta {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1) var(--ui-space-3);
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-gap-panel__row-description {
  margin: var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__tag {
  display: inline-flex;
  align-items: center;
  padding: var(--ui-space-0) var(--ui-space-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
}

.hz-gap-panel__row-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-1) var(--ui-space-2);
}

.hz-gap-panel__form {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
}

.hz-gap-panel__form-title {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
  font-weight: var(--ui-font-weight-2);
}

.hz-gap-panel__fields {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2) var(--ui-space-4);
}

.hz-gap-panel__field {
  display: flex;
  flex: 1 1 16rem;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-gap-panel__field-label {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-gap-panel__hint {
  margin: var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__notice {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-gap-panel__notice--danger {
  border-color: var(--ui-color-danger-1);
}

.hz-gap-panel__notice-detail {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  color: var(--ui-color-neutral-2);
}

.hz-gap-panel__mismatch {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1) var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-gap-panel__mismatch-key {
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
}

.hz-gap-anchor {
  display: block;
}

.hz-gap-anchor:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
  border-radius: var(--ui-radius-1);
}

.hz-gap-anchor__target {
  scroll-margin-top: var(--ui-space-6);
}
`;

/**
 * Inject the styles once per document.
 *
 * @returns nothing; the style element is idempotent behind its fixed id
 */
export function ensureSettingsGapStyles(): void {
  installTokens();

  if (typeof document === "undefined") {
    return;
  }

  if (document.getElementById(SETTINGS_GAP_STYLE_ELEMENT_ID) !== null) {
    return;
  }

  const element = document.createElement("style");
  element.id = SETTINGS_GAP_STYLE_ELEMENT_ID;
  element.textContent = SETTINGS_GAP_CSS;
  document.head.append(element);
}
