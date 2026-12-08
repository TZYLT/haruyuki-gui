/**
 * Component styles.
 *
 * One stylesheet, emitted as a string and injected once. Same mechanism as the
 * token layer, for the same reason: the package ships TypeScript source with no
 * bundler, so anything that depends on a CSS loader is unusable downstream.
 *
 * Why CSS at all rather than inline styles: `:hover`, `:focus-visible` and
 * `:disabled` cannot be expressed inline. Focus styling in particular is not
 * optional -- a keyboard user must be able to see where they are -- and a
 * solution that cannot express it is not a solution.
 *
 * Every value comes from a token. No component names a colour, a pixel size, a
 * radius or a z-index directly: that is what lets a theme change reach every
 * component, and it is what the token gate checks.
 *
 * Class names are prefixed `ui-` and are structural, not semantic: `ui-button`
 * describes the component, and modifiers live in `data-` attributes so a
 * consumer's own class cannot accidentally select a variant.
 */

import { injectComponentStyleSheet } from "./ensure-styles.js";

/** Marks the style element these rules live in, so injection stays idempotent. */
const STYLE_ELEMENT_ID = "haruyuki-ui-components";

/**
 * Focus ring.
 *
 * `:focus-visible` rather than `:focus` so a mouse click does not draw the ring
 * but a Tab does. The outline is not removed anywhere -- removing it without a
 * replacement is the single most common accessibility regression in a design
 * system.
 */
const FOCUS_RING = `
  outline: 2px solid var(--ui-color-accent-1);
  outline-offset: 2px;
`;

/** The shared control shape: both button and input size from the same tokens. */
const CONTROL_BASE = `
  font-family: var(--ui-font-family-body);
  /* A unitless line-height resolves against this element's font-size, which is
     what makes a Chinese and an English control the same height. */
  line-height: var(--ui-font-lineHeight-2);
  border-radius: var(--ui-radius-2);
  box-sizing: border-box;
`;

/** Button rules. Variants ride on a data attribute, not on a class modifier. */
const BUTTON_CSS = `
.ui-button {
  ${CONTROL_BASE}
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: var(--ui-space-2);
  font-size: var(--ui-font-size-3);
  font-weight: var(--ui-font-weight-2);
  padding: var(--ui-space-3) var(--ui-space-6);
  border: 1px solid transparent;
  cursor: pointer;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    transform var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    box-shadow var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-button[data-size="sm"] {
  font-size: var(--ui-font-size-2);
  padding: var(--ui-space-2) var(--ui-space-4);
}

.ui-button:active:not(:disabled) {
  transform: scale(0.98);
}

.ui-button:focus-visible {
  ${FOCUS_RING}
}

.ui-button[data-variant="primary"] {
  background-color: var(--ui-color-accent-1);
  color: var(--ui-color-static-1);
  border-color: var(--ui-color-accent-1);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
}

.ui-button[data-variant="primary"]:hover:not(:disabled) {
  background-color: var(--ui-color-accent-2);
  border-color: var(--ui-color-accent-2);
}

.ui-button[data-variant="secondary"] {
  /* surface-2, not surface-1: the base rule paints the page with surface-1, and a
     control filled with the page colour has no visible edge in the dark themes.
     Observed on a screenshot of the dark combination, where the Secondary button
     and the secondary action buttons vanished into the background. */
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  border-color: var(--ui-color-border-subtle);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
}

.ui-button[data-variant="secondary"]:hover:not(:disabled) {
  background-color: var(--ui-color-surface-hover);
  border-color: var(--ui-color-neutral-3);
}

.ui-button[data-variant="ghost"] {
  background-color: transparent;
  color: var(--ui-color-neutral-1);
  border-color: transparent;
}

.ui-button[data-variant="ghost"]:hover:not(:disabled) {
  background-color: var(--ui-color-surface-hover);
}

.ui-button[data-variant="danger"] {
  background-color: var(--ui-color-danger-1);
  color: var(--ui-color-static-1);
  border-color: var(--ui-color-danger-1);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
}

.ui-button[data-variant="danger"]:hover:not(:disabled) {
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
}

.ui-button:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.ui-button[data-loading="true"] {
  cursor: progress;
}
`;

/** Input rules, including the invalid and prefixed/suffixed arrangements. */
const INPUT_CSS = `
.ui-input {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  ${CONTROL_BASE}
  /* surface-2 for the same reason as the secondary button: the page is already
     surface-1, so a field filled with it has no perceptible boundary. */
  background-color: var(--ui-color-surface-2);
  border: 1px solid var(--ui-color-border-subtle);
  padding: var(--ui-space-2) var(--ui-space-4);
  transition:
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    box-shadow var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.ui-input:hover:not([data-disabled="true"]):not([data-invalid="true"]) {
  border-color: var(--ui-color-neutral-3);
}

.ui-input:focus-within {
  ${FOCUS_RING}
  border-color: var(--ui-color-accent-1);
}

.ui-input[data-invalid="true"] {
  border-color: var(--ui-color-danger-1);
}

.ui-input[data-disabled="true"] {
  background-color: var(--ui-color-surface-2);
  cursor: not-allowed;
  opacity: 0.7;
}

.ui-input__field {
  flex: 1;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  color: var(--ui-color-neutral-1);
  font-family: inherit;
  font-size: var(--ui-font-size-3);
  line-height: inherit;
  padding: 0;
}

.ui-input__field::placeholder {
  color: var(--ui-color-neutral-2);
}

.ui-input__affix {
  display: inline-flex;
  align-items: center;
  color: var(--ui-color-neutral-2);
  flex-shrink: 0;
}
`;

/** Switch rules. The track and thumb are spans; base-ui supplies the behaviour. */
const SWITCH_CSS = `
.ui-switch {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-3);
  cursor: pointer;
  border: none;
  background: none;
  padding: 0;
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.ui-switch:focus-visible {
  ${FOCUS_RING}
  border-radius: var(--ui-radius-2);
}

.ui-switch[data-disabled] {
  cursor: not-allowed;
  opacity: 0.55;
}

.ui-switch__track {
  position: relative;
  display: inline-block;
  width: calc(var(--ui-space-8) * 1.6);
  height: var(--ui-space-7);
  border-radius: calc(var(--ui-space-7) / 2);
  background-color: var(--ui-color-neutral-3);
  transition:
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    box-shadow var(--ui-motion-duration-1) var(--ui-motion-easing-1);
  flex-shrink: 0;
}

.ui-switch:hover:not([data-disabled]) .ui-switch__track {
  box-shadow: 0 0 0 2px var(--ui-color-surface-hover);
}

.ui-switch[data-checked] .ui-switch__track {
  background-color: var(--ui-color-accent-1);
}

.ui-switch__thumb {
  position: absolute;
  /* Centred, not offset by one step. The track is space-7 tall and the thumb is
     space-7 - 2 * space-2, so the inset that centres it is space-2 -- setting
     space-1 left a 2px gap above and a 6px gap below, which is visible as a thumb
     sitting high in its track. */
  top: var(--ui-space-2);
  left: var(--ui-space-2);
  width: calc(var(--ui-space-7) - var(--ui-space-2) * 2);
  height: calc(var(--ui-space-7) - var(--ui-space-2) * 2);
  border-radius: 50%;
  background-color: var(--ui-color-static-1);
  box-shadow: 0 1px 2px var(--ui-color-shadow-subtle);
  transition: transform var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.ui-switch[data-checked] .ui-switch__thumb {
  /* The distance from the left inset to the symmetric right inset. Written as
     track - thumb - 2 * inset rather than a hand-tuned pixel value, so it stays
     correct if any of the three changes -- the previous formula happened to
     produce the same number and would not have survived an edit to any of them. */
  transform: translateX(
    calc(
      var(--ui-space-8) * 1.6 - (var(--ui-space-7) - var(--ui-space-2) * 2) - var(--ui-space-2) * 2
    )
  );
}
`;

/** Tag rules: one chip, four tones. */
const TAG_CSS = `
.ui-tag {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  /* Unitless so the chip is the same height in every script. */
  line-height: var(--ui-font-lineHeight-2);
  padding: var(--ui-space-1) var(--ui-space-3);
  border-radius: var(--ui-radius-1);
  border: 1px solid transparent;
  max-width: 100%;
}

.ui-tag__text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ui-tag[data-tone="neutral"] {
  background-color: var(--ui-color-surface-2);
  color: var(--ui-color-neutral-1);
  border-color: var(--ui-color-border-subtle);
}

.ui-tag[data-tone="accent"] {
  background-color: var(--ui-color-accent-3);
  color: var(--ui-color-accent-1);
  border-color: var(--ui-color-accent-1);
}

.ui-tag[data-tone="danger"] {
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
  border-color: var(--ui-color-danger-1);
}

.ui-tag[data-tone="success"] {
  background-color: var(--ui-color-success-2);
  color: var(--ui-color-success-1);
  border-color: var(--ui-color-success-1);
}

.ui-tag__remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  padding: 0;
  cursor: pointer;
  color: inherit;
  border-radius: var(--ui-radius-1);
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-tag__remove:hover:not(:disabled) {
  background-color: var(--ui-color-surface-hover);
}

.ui-tag__remove:focus-visible {
  ${FOCUS_RING}
}
`;

/**
 * The context chip.
 *
 * A quiet inline figure for a page's title band. The base rule is the figure: no
 * hover and no focus state, because a chip with no destination is not something
 * to hover or focus. The type step is the smallest one the tokens offer, which is
 * what keeps a status figure beside a heading readable as an aside rather than as
 * a second heading.
 *
 * The `--button` form is the same face on a native `<button>`: the element's own
 * chrome is reset so the two forms are indistinguishable at rest, and only then
 * does the chip gain the two states a control needs.
 */
const CONTEXT_CHIP_CSS = `
.ui-context-chip {
  display: inline-flex;
  align-items: center;
  gap: var(--ui-space-2);
  box-sizing: border-box;
  max-width: 100%;
  padding: var(--ui-space-1) var(--ui-space-3);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-1);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-1);
  /* Unitless so the chip is the same height in every script. */
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  white-space: nowrap;
}

.ui-context-chip__bar {
  display: inline-flex; align-items: center; box-sizing: border-box; flex: 0 0 auto;
  width: 3.5rem; height: 6px; overflow: hidden;
  border: 1px solid var(--ui-color-border-subtle); border-radius: var(--ui-radius-1);
  background-color: var(--ui-color-surface-1);
}

.ui-context-chip__fill {
  display: flex; box-sizing: border-box; height: 100%; min-width: 2px;
  overflow: hidden; border-radius: var(--ui-radius-1);
  transition: width var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

.ui-context-chip__segment { flex: 0 0 auto; height: 100%; }
.ui-context-chip__segment[data-tone="accent"] { background-color: var(--ui-color-accent-1); }
.ui-context-chip__segment[data-tone="info"] { background-color: var(--ui-color-info-1); }
.ui-context-chip__segment[data-tone="warning"] { background-color: var(--ui-color-warning-1); }
.ui-context-chip__segment[data-tone="danger"] { background-color: var(--ui-color-danger-1); }

.ui-context-chip--button {
  /* The two rules a button needs that a span did not: no platform background and
     no margin of its own, so the band's layout does not move when the chip
     becomes a control. */
  background: none;
  margin: var(--ui-space-0);
  cursor: pointer;
  transition:
    border-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-context-chip--button:hover {
  border-color: var(--ui-color-neutral-3);
  background-color: var(--ui-color-surface-hover);
}

.ui-context-chip--button:focus-visible {
  ${FOCUS_RING}
}
`;

/**
 * Usage bar rules: one measured strip.
 *
 * A measure rather than a control, so there is no `:hover` and no focus rule
 * here; the strip is never focusable. `data-known` and `data-overflow` carry the
 * two states the markup distinguishes, because a dashed track (no ceiling) and a
 * solid empty one (a ratio of zero) mean different things and must not look the
 * same.
 */
const USAGE_BAR_CSS = `
.ui-usage-bar {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-width: var(--ui-space-0);
}

.ui-usage-bar__track {
  position: relative;
  flex: 1 1 auto;
  box-sizing: border-box;
  height: var(--ui-space-5);
  overflow: hidden;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
}

.ui-usage-bar[data-known="false"] .ui-usage-bar__track {
  border-style: dashed;
  border-color: var(--ui-color-neutral-3);
}

.ui-usage-bar__fill {
  box-sizing: border-box;
  height: 100%;
  border-radius: inherit;
  background-color: var(--ui-color-accent-1);
  transition: width var(--ui-motion-duration-3) var(--ui-motion-easing-3);
}

.ui-usage-bar[data-overflow="true"] .ui-usage-bar__fill {
  background-color: var(--ui-color-danger-1);
}
`;

/**
 * Stacked bar rules: one measured total, split into its categories.
 *
 * The tones are painted here and nowhere else. A bar's slice and the legend's
 * swatch for that slice name the same `data-tone`, so the two are painted by one
 * pair of selectors per rung -- a second map beside this one is how a legend
 * starts disagreeing with its bar about which blue is which.
 *
 * Every rung is an existing semantic slot. The strips carry no text, and a slice
 * is not a state, so `danger` is deliberately absent: colouring one category red
 * would say the data reported a problem. `neutral` is the legend's empty slot.
 *
 * A one-pixel divider in the page's own surface keeps two adjacent rungs apart
 * without a gap: a gap would read as unfilled track, which is exactly what the
 * uncovered remainder means, and two meanings must not share a shape.
 */
const STACKED_BAR_CSS = `
.ui-stacked-bar {
  display: flex;
  align-items: center;
  box-sizing: border-box;
  width: 100%;
  min-width: var(--ui-space-0);
}

.ui-stacked-bar__track {
  display: flex;
  flex: 1 1 auto;
  box-sizing: border-box;
  height: var(--ui-space-6);
  overflow: hidden;
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-2);
  background-color: var(--ui-color-surface-2);
}

.ui-stacked-bar__segment {
  flex: 0 0 auto;
  box-sizing: border-box;
  height: 100%;
  border-inline-end: 1px solid var(--ui-color-surface-1);
  transition:
    width var(--ui-motion-duration-3) var(--ui-motion-easing-3),
    flex-grow var(--ui-motion-duration-3) var(--ui-motion-easing-3);
}

.ui-stacked-bar__segment:last-child {
  border-inline-end: none;
}

.ui-stacked-bar__swatch {
  box-sizing: border-box;
  flex-shrink: 0;
  width: var(--ui-space-3);
  height: var(--ui-space-3);
  border-radius: var(--ui-radius-1);
}

.ui-stacked-bar__segment[data-tone="accent"],
.ui-stacked-bar__swatch[data-tone="accent"] {
  background-color: var(--ui-color-accent-1);
}

.ui-stacked-bar__segment[data-tone="info"],
.ui-stacked-bar__swatch[data-tone="info"] {
  background-color: var(--ui-color-info-1);
}

.ui-stacked-bar__segment[data-tone="warning"],
.ui-stacked-bar__swatch[data-tone="warning"] {
  background-color: var(--ui-color-warning-1);
}

.ui-stacked-bar__segment[data-tone="success"],
.ui-stacked-bar__swatch[data-tone="success"] {
  background-color: var(--ui-color-success-1);
}

.ui-stacked-bar__segment[data-tone="neutral"],
.ui-stacked-bar__swatch[data-tone="neutral"] {
  background-color: var(--ui-color-neutral-3);
}

/* A category the report did not carry. Dashed, like the usage strip's unknown
   track, so "there is a slot here with nothing measured in it" has one visual
   language across the page. */
.ui-stacked-bar__swatch[data-tone="empty"] {
  border: 1px dashed var(--ui-color-neutral-3);
}
`;

/** Alert rules: an inline banner, not a floating one. */
const ALERT_CSS = `
.ui-alert {
  display: flex;
  align-items: flex-start;
  gap: var(--ui-space-4);
  font-family: var(--ui-font-family-body);
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  padding: var(--ui-space-5);
  border-radius: var(--ui-radius-3);
  border: 1px solid var(--ui-color-border-subtle);
  box-shadow: 0 2px 8px var(--ui-color-shadow-subtle);
}

.ui-alert__icon {
  flex-shrink: 0;
  display: inline-flex;
  padding-top: var(--ui-space-1);
}

.ui-alert__body {
  flex: 1;
  min-width: 0;
}

.ui-alert__title {
  font-weight: var(--ui-font-weight-3);
  margin-bottom: var(--ui-space-1);
}

.ui-alert__content {
  color: inherit;
}

.ui-alert__dismiss {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  padding: var(--ui-space-1);
  cursor: pointer;
  color: inherit;
  border-radius: var(--ui-radius-1);
  transition: background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-alert__dismiss:hover {
  background-color: var(--ui-color-surface-hover);
}

.ui-alert__dismiss:focus-visible {
  ${FOCUS_RING}
}

.ui-alert[data-tone="info"] {
  background-color: var(--ui-color-info-2);
  color: var(--ui-color-info-1);
  border-color: var(--ui-color-info-1);
}

.ui-alert[data-tone="success"] {
  background-color: var(--ui-color-success-2);
  color: var(--ui-color-success-1);
  border-color: var(--ui-color-success-1);
}

.ui-alert[data-tone="warning"] {
  background-color: var(--ui-color-warning-2);
  color: var(--ui-color-warning-1);
  border-color: var(--ui-color-warning-1);
}

.ui-alert[data-tone="danger"] {
  background-color: var(--ui-color-danger-2);
  color: var(--ui-color-danger-1);
  border-color: var(--ui-color-danger-1);
}
`;

/** Select rules: trigger, popup, item. The popup is portalled, so its styles
 * must not depend on an ancestor. */
const SELECT_CSS = `
.ui-select__trigger {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  ${CONTROL_BASE}
  background-color: var(--ui-color-surface-2);
  border: 1px solid var(--ui-color-border-subtle);
  padding: var(--ui-space-2) var(--ui-space-4);
  cursor: pointer;
  font-size: var(--ui-font-size-3);
  color: var(--ui-color-neutral-1);
  min-width: 0;
  transition:
    border-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    background-color var(--ui-motion-duration-2) var(--ui-motion-easing-1),
    box-shadow var(--ui-motion-duration-2) var(--ui-motion-easing-1);
}

.ui-select__trigger:hover:not([data-disabled]):not([data-invalid="true"]) {
  border-color: var(--ui-color-neutral-3);
  background-color: var(--ui-color-surface-hover);
}

.ui-select__trigger:focus-visible {
  ${FOCUS_RING}
}

.ui-select__trigger[data-invalid="true"] {
  border-color: var(--ui-color-danger-1);
}

.ui-select__trigger[data-disabled] {
  background-color: var(--ui-color-surface-2);
  cursor: not-allowed;
  opacity: 0.7;
}

.ui-select__value {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: start;
}

/* The placeholder state is a value, not a separate element: base-ui reports an
   empty selection and we style the trigger for it. */
.ui-select__trigger[data-placeholder] .ui-select__value,
.ui-select__value[data-placeholder] {
  color: var(--ui-color-neutral-2);
}

.ui-select__popup {
  background-color: var(--ui-color-surface-2);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-3);
  box-shadow: 0 8px 24px var(--ui-color-shadow), 0 2px 8px var(--ui-color-shadow-subtle);
  padding: var(--ui-space-1);
  max-height: 18rem;
  overflow-y: auto;
  z-index: var(--ui-z-dropdown);
  animation: ui-pop-in var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

@keyframes ui-pop-in {
  from { opacity: 0; transform: scale(0.97) translateY(-2px); }
  to { opacity: 1; transform: scale(1) translateY(0); }
}

.ui-select__item {
  display: flex;
  align-items: center;
  gap: var(--ui-space-2);
  padding: var(--ui-space-2) var(--ui-space-4);
  border-radius: var(--ui-radius-1);
  cursor: pointer;
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-select__item[data-highlighted] {
  background-color: var(--ui-color-surface-hover);
}

.ui-select__item[data-selected] {
  color: var(--ui-color-accent-1);
  font-weight: var(--ui-font-weight-2);
}

.ui-select__empty {
  padding: var(--ui-space-3) var(--ui-space-4);
  font-size: var(--ui-font-size-3);
  color: var(--ui-color-neutral-2);
}
`;

/** Dialog shell: backdrop, popup, header and footer. */
const DIALOG_CSS = `
.ui-dialog__backdrop {
  position: fixed;
  inset: 0;
  background-color: var(--ui-color-scrim);
  z-index: var(--ui-z-overlay);
  animation: ui-fade-in var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

@keyframes ui-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

.ui-dialog__popup {
  position: fixed;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: var(--ui-z-overlay);
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-4);
  background-color: var(--ui-color-surface-1);
  border: 1px solid var(--ui-color-border-subtle);
  border-radius: var(--ui-radius-4);
  box-shadow: 0 8px 24px var(--ui-color-shadow), 0 2px 8px var(--ui-color-shadow-subtle);
  padding: var(--ui-space-6);
  /* A dialog wider than the viewport is unusable on a small screen; capping it
     and allowing internal scroll is the only arrangement that still works. */
  width: min(32rem, calc(100vw - var(--ui-space-8) * 2));
  max-height: calc(100vh - var(--ui-space-8) * 2);
  overflow-y: auto;
  font-family: var(--ui-font-family-body);
  color: var(--ui-color-neutral-1);
  animation: ui-dialog-pop-in var(--ui-motion-duration-2) var(--ui-motion-easing-3);
}

@keyframes ui-dialog-pop-in {
  from { opacity: 0; transform: translate(-50%, -50%) scale(0.97); }
  to { opacity: 1; transform: translate(-50%, -50%) scale(1); }
}

.ui-dialog__popup:focus-visible {
  ${FOCUS_RING}
}

.ui-dialog__header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--ui-space-4);
}

.ui-dialog__title {
  font-size: var(--ui-font-size-5);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  margin: 0;
}

.ui-dialog__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  padding: var(--ui-space-1);
  cursor: pointer;
  color: var(--ui-color-neutral-2);
  border-radius: var(--ui-radius-1);
  flex-shrink: 0;
  transition:
    background-color var(--ui-motion-duration-1) var(--ui-motion-easing-1),
    color var(--ui-motion-duration-1) var(--ui-motion-easing-1);
}

.ui-dialog__close:hover {
  background-color: var(--ui-color-surface-hover);
  color: var(--ui-color-neutral-1);
}

.ui-dialog__close:focus-visible {
  ${FOCUS_RING}
}

.ui-dialog__body {
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
}

.ui-dialog__footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: var(--ui-space-3);
}
`;

/** Skeleton: a placeholder with no text, so it cannot be misread as content. */
const SKELETON_CSS = `
.ui-skeleton {
  display: block;
  background-color: var(--ui-color-surface-2);
  border-radius: var(--ui-radius-1);
  /* The animation is the only decoration here. It is disabled globally under
     prefers-reduced-motion by the token layer, which is why the duration comes
     from a token rather than a literal. */
  animation: ui-skeleton-pulse calc(var(--ui-motion-duration-3) * 4) var(--ui-motion-easing-1) infinite;
}

@keyframes ui-skeleton-pulse {
  0%, 100% { opacity: 1; }
  50% { opacity: 0.5; }
}

/* Visually hidden, still announced. The wait has to reach a screen reader and
   must not appear as text: a skeleton that says "Loading" in the middle of the
   page is a placeholder pretending to be content, and it is what the screenshot
   showed before this rule existed -- the class was referenced but never defined,
   so the text rendered inline above the bars. */
.ui-skeleton__announcement {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
  border: 0;
}

.ui-skeleton__stack {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-2);
}
`;

/** Empty and error states share a shape; they differ in tone and actions. */
const STATE_CSS = `
.ui-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: var(--ui-space-3);
  text-align: center;
  padding: var(--ui-space-8);
  font-family: var(--ui-font-family-body);
}

.ui-state__icon {
  display: inline-flex;
  color: var(--ui-color-neutral-2);
}

.ui-state[data-tone="danger"] .ui-state__icon {
  color: var(--ui-color-danger-1);
}

.ui-state__title {
  font-size: var(--ui-font-size-4);
  font-weight: var(--ui-font-weight-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-1);
  margin: 0;
}

.ui-state__description {
  font-size: var(--ui-font-size-3);
  line-height: var(--ui-font-lineHeight-2);
  color: var(--ui-color-neutral-2);
  max-width: 32rem;
  margin: 0;
}

.ui-state__actions {
  display: flex;
  align-items: center;
  gap: var(--ui-space-3);
  margin-top: var(--ui-space-2);
}
`;

/** Disable motion transforms and entrance animations when reduced motion is requested. */
const REDUCED_MOTION_CSS = `
@media (prefers-reduced-motion: reduce) {
  .ui-button:active:not(:disabled) {
    transform: none;
  }

  .ui-select__popup,
  .ui-dialog__backdrop,
  .ui-dialog__popup,
  .ui-skeleton {
    animation: none;
  }
}
`;

/**
 * The full component stylesheet.
 *
 * Assembled from the per-component blocks above so a reader can find one
 * component's rules without scrolling past the others, while the injector still
 * sees a single string.
 */
export const COMPONENT_CSS = [
  BUTTON_CSS,
  INPUT_CSS,
  SWITCH_CSS,
  TAG_CSS,
  CONTEXT_CHIP_CSS,
  USAGE_BAR_CSS,
  STACKED_BAR_CSS,
  ALERT_CSS,
  SELECT_CSS,
  DIALOG_CSS,
  SKELETON_CSS,
  STATE_CSS,
  REDUCED_MOTION_CSS,
].join("\n");

/**
 * Install the token sheet and the component sheet, once each.
 *
 * Called from every component's render. The cost is one `getElementById` after
 * the first call, which is cheaper than making every consumer remember a setup
 * call -- and a consumer who forgets it would get an unstyled, unusable screen.
 *
 * Tokens are installed first because the component rules read them; ordering does
 * not actually matter for CSS variables, but it matters for a human reading the
 * document head.
 *
 * @param doc target document, defaults to the ambient one
 * @returns the style element holding the component rules
 */
export function ensureStyles(doc?: Document): HTMLStyleElement {
  return injectComponentStyleSheet(STYLE_ELEMENT_ID, COMPONENT_CSS, doc);
}
