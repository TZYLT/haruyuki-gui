/**
 * Public surface of the composer.
 *
 * A page imports the control from here rather than reaching into the component
 * file, so the way a composer is spelled is a thing somebody chose. The layer
 * constant is local on purpose: a module that only forwards other modules owns
 * no behaviour, which is what the repository's ownership rule rejects.
 *
 * The focus helper is published beside the control because it acts on that
 * control's element and on nothing else: the question "may the box take the
 * keyboard now" belongs to the box's own layer, not to each surface that can
 * disappear from above it.
 */

/** Identifies the composer in diagnostics. */
export const COMPOSER_LAYER = "page/composer" as const;

export { Composer, COMPOSER_MAX_ROWS, type ComposerProps, type ComposerState } from "./Composer.js";
export {
  returnFocusToComposer,
  shouldReturnFocusToComposer,
  type RefocusOptions,
} from "./focus.js";
