/**
 * Styles for the vector-index settings sub-page.
 *
 * Every colour, spacing, typography and radius value references `--ui-*` tokens
 * with no fallbacks, matching the rest of the settings surface.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const EMBEDDING_SETTINGS_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings-embedding";

/** The vector-index settings stylesheet. */
export const EMBEDDING_SETTINGS_CSS = `
.hz-embedding-panel {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
}

.hz-embedding-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--ui-space-3);
}

.hz-embedding-toolbar__lead {
  margin: var(--ui-space-0);
  max-width: 68ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-embedding-card {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  background-color: var(--ui-color-surface-2);
}

.hz-embedding-card--danger {
  border-color: var(--ui-color-danger-2);
}

.hz-embedding-card__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: var(--ui-space-2);
}

.hz-embedding-card__title {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-embedding-card__hint {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-embedding-card__divider {
  border-top: 1px solid var(--ui-color-border-subtle);
  padding-block-start: var(--ui-space-3);
}

.hz-embedding-facts {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(13rem, 1fr));
  gap: var(--ui-space-3);
  margin: var(--ui-space-0);
}

.hz-embedding-fact {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: 0;
}

.hz-embedding-fact dt {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-embedding-fact dd {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
  overflow-wrap: anywhere;
}

.hz-embedding-form {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}

.hz-embedding-form__grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(14rem, 1fr));
  gap: var(--ui-space-3);
  align-items: start;
}

.hz-embedding-field {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-1);
  min-width: 0;
}

.hz-embedding-field__label {
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  line-height: var(--ui-font-lineHeight-1);
}

.hz-embedding-select {
  width: 100%;
  min-height: 2rem;
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-embedding-select:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 1px;
}

.hz-embedding-select:disabled {
  opacity: 0.6;
  cursor: not-allowed;
}

.hz-embedding-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--ui-space-2);
}

.hz-embedding-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-embedding-table {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-embedding-table caption {
  padding: var(--ui-space-2) var(--ui-space-3);
  text-align: start;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  border-bottom: 1px solid var(--ui-color-border-subtle);
}

.hz-embedding-table th {
  padding: var(--ui-space-2) var(--ui-space-3);
  text-align: start;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
  border-bottom: 1px solid var(--ui-color-border-subtle);
  white-space: nowrap;
}

.hz-embedding-table td {
  padding: var(--ui-space-2) var(--ui-space-3);
  color: var(--ui-color-neutral-1);
  border-bottom: 1px solid var(--ui-color-border-subtle);
  vertical-align: middle;
}

.hz-embedding-table tbody tr:last-child td {
  border-bottom: 0;
}

.hz-embedding-table tbody tr[data-selected="true"] {
  background-color: var(--ui-color-accent-3);
}

.hz-embedding-table__mono {
  font-family: var(--ui-font-family-code);
  overflow-wrap: anywhere;
}

.hz-embedding-table__tags {
  display: flex;
  flex-wrap: wrap;
  gap: var(--ui-space-1);
}

.hz-embedding-table__actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: var(--ui-space-1);
}

.hz-embedding-fieldset {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  padding: var(--ui-space-0);
  border: 0;
}

.hz-embedding-fieldset legend {
  margin-block-end: var(--ui-space-1);
  padding: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  font-weight: var(--ui-font-weight-2);
}

.hz-embedding-radio-row {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-1);
  font-size: var(--ui-font-size-2);
  cursor: pointer;
}

.hz-embedding-confirm-box {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-3);
  border: 1px solid var(--ui-color-warning-2);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-1);
}

.hz-embedding-skeleton-stack {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
}
`;

/** Inject the vector-index settings stylesheet once per document. */
export function ensureEmbeddingSettingsStyles(): void {
  installTokens();

  if (typeof document === "undefined") {
    return;
  }

  if (document.getElementById(EMBEDDING_SETTINGS_STYLE_ELEMENT_ID) !== null) {
    return;
  }

  const element = document.createElement("style");
  element.id = EMBEDDING_SETTINGS_STYLE_ELEMENT_ID;
  element.textContent = EMBEDDING_SETTINGS_CSS;
  document.head.append(element);
}
