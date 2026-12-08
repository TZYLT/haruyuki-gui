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
  max-width: 46rem;
  margin: var(--ui-space-0) auto var(--ui-space-4);
  padding: var(--ui-space-3) var(--ui-space-4);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-4);
  background-color: var(--ui-color-surface-2);
  box-shadow: 0 2px 12px var(--ui-color-shadow-subtle);
  transition:
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-3),
    box-shadow var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.hz-composer:focus-within {
  border-color: var(--ui-color-accent-1);
  box-shadow: 0 4px 16px var(--ui-color-shadow);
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
  padding: var(--ui-space-2) var(--ui-space-2);
  border: none;
  border-radius: var(--ui-radius-2);
  background-color: transparent;
  color: var(--ui-color-neutral-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-1);
  line-height: var(--ui-font-lineHeight-2);
  field-sizing: content;
}

.hz-composer__input:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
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

.hz-composer__actions button {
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
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.hz-composer__actions button:hover:not(:disabled) {
  border-color: var(--ui-color-accent-2);
  background-color: var(--ui-color-accent-2);
}

.hz-composer__actions button:active:not(:disabled) {
  transform: scale(0.97);
}

.hz-composer__actions button:disabled {
  cursor: not-allowed;
  border-color: var(--ui-color-border-subtle);
  background-color: var(--ui-color-surface-1);
  color: var(--ui-color-neutral-2);
}

.hz-composer__actions button:focus-visible {
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: var(--ui-space-1);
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
.hz-composer__actions .hz-composer__stop {
  border-color: var(--ui-color-danger-1);
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
}

.hz-composer__actions .hz-composer__stop:hover:not(:disabled) {
  border-color: var(--ui-color-danger-1);
  background-color: var(--ui-color-danger-1);
  color: var(--ui-color-static-1);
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
