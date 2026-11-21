/**
 * The composer's rules.
 *
 * Same mechanism as the surface and message layers: one stylesheet, injected
 * once behind a fixed id, because the package ships TypeScript source and cannot
 * depend on a CSS loader. Every number is a token; a bare `0` or `14px` here
 * would be the one thing that makes the density switch ignore this control.
 *
 * The textarea grows with its content up to a bound rather than scrolling inside
 * itself. A composer that scrolls internally hides what the user already wrote,
 * which is the one thing an input cannot do; past the bound the whole page
 * scrolls, which keeps the send button in place.
 */

import { installTokens } from "../../tokens/index.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
export const COMPOSER_STYLE_ELEMENT_ID = "haruyuki-ui-page-composer";

/**
 * The composer rules.
 *
 * `--hz-composer-rows` is the only custom property here that is not a theme
 * token: it is the measured content height as a multiplier of the textarea's own
 * line height, written by the component on every input so the box grows by whole
 * lines rather than by a guessed pixel value.
 */
export const COMPOSER_CSS = `
.hz-composer {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  width: 100%;
  padding: var(--ui-space-3) var(--ui-space-4);
  border-top: 1px solid var(--ui-color-neutral-3);
  background-color: var(--ui-color-surface-1);
}

.hz-composer__field {
  display: flex;
  align-items: flex-end;
  gap: var(--ui-space-3);
}

.hz-composer__input {
  flex: 1 1 auto;
  min-width: 0;
  box-sizing: border-box;
  resize: none;
  overflow-y: auto;
  margin: var(--ui-space-0);
  padding: var(--ui-space-2) var(--ui-space-3);
  border: 1px solid var(--ui-color-neutral-3);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-1);
  line-height: var(--ui-font-lineHeight-2);
  field-sizing: content;
}

.hz-composer__input:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 1px;
}

.hz-composer__input:disabled {
  cursor: not-allowed;
  color: var(--ui-color-neutral-3);
}

.hz-composer__actions {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  flex: 0 0 auto;
}

.hz-composer__hint {
  margin: var(--ui-space-0);
  color: var(--ui-color-neutral-2);
  font-size: var(--ui-font-size-1);
  line-height: var(--ui-font-lineHeight-2);
}

.hz-composer__hint[data-tone="danger"] {
  color: var(--ui-color-danger-1);
}

.hz-composer__hint[data-tone="warning"] {
  color: var(--ui-color-warning-1);
}

/* The stop control is the one button that must not look like the send control:
   while a turn is running, the primary action is to end it, and a reader who
   clicks "send" twice should not start a second turn by accident. */
.hz-composer__stop {
  color: var(--ui-color-danger-1);
  border-color: var(--ui-color-danger-1);
}
`;

/** Inject the composer rules once per document; the id makes it idempotent. */
export function ensureComposerStyles(): void {
  installTokens();
  const document_ = document;
  const existing = document_.getElementById(COMPOSER_STYLE_ELEMENT_ID);

  if (existing !== null) return;

  const element = document_.createElement("style");
  element.id = COMPOSER_STYLE_ELEMENT_ID;
  element.textContent = COMPOSER_CSS;
  document_.head.appendChild(element);
}
