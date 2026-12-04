/**
 * Styles for the compaction settings surface.
 *
 * Same mechanism as the other settings bodies: one stylesheet emitted as a
 * string and injected once behind a fixed id, because the package ships
 * TypeScript source and cannot depend on a CSS loader. Every colour, size and
 * radius names an existing `--ui-*` slot, and no reference carries a fallback --
 * a fallback would turn "this slot does not exist" into "this renders roughly
 * right", which is the case the token system exists to surface.
 *
 * The surface is a section, not a card: it is mounted inside a settings route
 * that already owns its frame, so it carries no border, fill or shadow of its
 * own. The two rules that exist beyond the shared section classes are the ones
 * a stored value needs and a section cannot express: a prompt keeps its line
 * breaks and wraps without widening the panel, and one selectable mode is drawn
 * as a radio row rather than a dropdown of one entry.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const COMPACTION_SETTINGS_STYLE_ELEMENT_ID = "haruyuki-ui-page-settings-compaction";

/** The surface's rules. */
export const COMPACTION_SETTINGS_CSS = `
.hz-compaction__prompt {
  margin: var(--ui-space-0);
  max-height: 11em;
  overflow-y: auto;
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-compaction__value {
  margin: var(--ui-space-0);
  overflow-wrap: anywhere;
  font-family: var(--ui-font-family-code);
  font-size: var(--ui-font-size-2);
}

.hz-compaction__choice {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  margin: var(--ui-space-0);
  cursor: pointer;
}

.hz-compaction__choice-description {
  margin: var(--ui-space-1) var(--ui-space-0) var(--ui-space-0);
  max-width: 72ch;
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-2);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-compaction__mode-word {
  font-family: var(--ui-font-family-code);
}
`;

/**
 * Inject the styles once per document.
 *
 * @returns nothing; the style element is idempotent behind its fixed id
 */
export function ensureCompactionSettingsStyles(): void {
  installTokens();

  if (typeof document === "undefined") {
    return;
  }

  if (document.getElementById(COMPACTION_SETTINGS_STYLE_ELEMENT_ID) !== null) {
    return;
  }

  const element = document.createElement("style");
  element.id = COMPACTION_SETTINGS_STYLE_ELEMENT_ID;
  element.textContent = COMPACTION_SETTINGS_CSS;
  document.head.append(element);
}
