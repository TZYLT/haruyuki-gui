/**
 * Styles for the recall settings body and the hidden-record reader.
 *
 * Same mechanism as the compaction panel: one stylesheet emitted as a string and
 * injected once behind a fixed id, because the package ships TypeScript source
 * and cannot depend on a CSS loader. Every colour, size and radius names an
 * existing `--ui-*` slot, and no reference carries a fallback -- a fallback
 * would turn "this slot does not exist" into "this renders roughly right", which
 * is the case the token system exists to surface.
 *
 * Three decisions are worth reading before changing a rule:
 *
 * - **Neither surface is a card.** They are page bodies, so they carry no border,
 *   no fill and no shadow of their own: a second card inside the settings page
 *   would read as a nested container, and the page already owns its frame. The
 *   only separator is a hairline between sections, in the neutral family.
 * - **The recall sections are stacked, never tabbed.** Enablement and the build
 *   are two independent facts. Tabs would imply one is hidden while the other is
 *   read, and a reader who sees "vector recall on" but not the running build is
 *   exactly the confusion the split exists to prevent.
 * - **The two hidden-record columns are one list and one record.** On a narrow
 *   window they stack; the record keeps its own scroll-free reading column so the
 *   transcript can use the message renderer's full width without the list
 *   squeezing it.
 *
 * The classes are prefixed `hz-recall` and `hz-hidden` so the page layer cannot
 * collide with the component layer's `ui-` namespace.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const SETTINGS_RECALL_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings-recall";

/** The two settings bodies' rules. */
export const SETTINGS_RECALL_CSS = `
.hz-recall-panel,
.hz-hidden-records {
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

.hz-recall-panel__header,
.hz-hidden-records__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-recall-panel__heading,
.hz-hidden-records__heading {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-recall-panel__description,
.hz-hidden-records__description {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-recall-panel__scope,
.hz-hidden-records__scope {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2) var(--ui-space-5);
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
}

.hz-recall-panel__scope-item,
.hz-hidden-records__scope-item {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-recall-panel__scope-term,
.hz-hidden-records__scope-term {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-recall-panel__scope-value,
.hz-hidden-records__scope-value {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
}

.hz-recall-panel__state {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-recall-panel__working,
.hz-hidden-records__working {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-recall-panel__summary {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2) var(--ui-space-4);
}

.hz-recall-panel__status {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-1) var(--ui-space-3);
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-recall-panel__section {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding-block-start: var(--ui-space-4);
  border-top: 1px solid var(--ui-color-border-subtle);
}

.hz-recall-panel__section-title,
.hz-hidden-records__section-title {
  margin: var(--ui-space-0);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-recall-panel__grid {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2) var(--ui-space-6);
  margin: var(--ui-space-0);
}

.hz-recall-panel__field {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: var(--ui-space-0);
}

.hz-recall-panel__field-term {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
}

.hz-recall-panel__field-value {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  font-variant-numeric: tabular-nums;
}

.hz-recall-panel__build {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2) var(--ui-space-4);
}

.hz-recall-panel__phase {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-2);
}

.hz-recall-panel__reported {
  margin: var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-recall-panel__failure {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  color: var(--ui-color-danger-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
}

.hz-recall-panel__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}

.hz-recall-panel__cancel-confirm {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
}

.hz-recall-panel__cancel-title {
  margin: var(--ui-space-0);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-3);
}

.hz-recall-panel__cancel-body {
  margin: var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-recall-panel__cancel-actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}

.hz-hidden-records__layout {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: var(--ui-space-4);
}

@media (min-width: 720px) {
  .hz-hidden-records__layout {
    grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
  }
}

.hz-hidden-records__list {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-hidden-records__items {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  list-style: none;
}

.hz-hidden-records__item {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  box-sizing: border-box;
  width: 100%;
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  text-align: start;
  cursor: pointer;
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-hidden-records__item:hover {
  background-color: var(--ui-color-surface-hover);
}

.hz-hidden-records__item:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
}

.hz-hidden-records__item[aria-pressed="true"] {
  border-color: var(--ui-color-accent-1);
  background-color: var(--ui-color-accent-3);
}

.hz-hidden-records__item-title {
  overflow-wrap: anywhere;
  font-weight: var(--ui-font-weight-2);
}

.hz-hidden-records__item-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-variant-numeric: tabular-nums;
}

.hz-hidden-records__filters {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-2);
}

.hz-hidden-records__paging {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  align-items: flex-start;
}

.hz-hidden-records__record {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  min-width: var(--ui-space-0);
}

.hz-hidden-records__prompt {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
}

.hz-hidden-records__readonly {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}
`;

/**
 * Inject the stylesheet once.
 *
 * @returns nothing; the style element is a side effect
 */
export function ensureSettingsRecallStyles(): void {
  installTokens();

  if (typeof document === "undefined") {
    return;
  }

  if (document.getElementById(SETTINGS_RECALL_STYLE_ELEMENT_ID) !== null) {
    return;
  }

  const element = document.createElement("style");
  element.id = SETTINGS_RECALL_STYLE_ELEMENT_ID;
  element.textContent = SETTINGS_RECALL_CSS;
  document.head.append(element);
}
