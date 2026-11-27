// @vitest-environment jsdom
/**
 * When the box may take the keyboard back.
 *
 * The page hands the focus over when a surface above the box disappears. That is
 * the courteous move in the ordinary case and an intrusion in three others, and
 * all three are decided here rather than at the call site: a caller that
 * re-derived them would drift from the one that writes the markup.
 *
 * These cases check the decision, not the geometry. What a browser does with a
 * disabled control or a live selection is not something jsdom lays out, so the
 * assertions are about what this module answers and about whether the focus
 * actually moved.
 */

import { describe, expect, it } from "vitest";

import {
  returnFocusToComposer,
  shouldReturnFocusToComposer,
  type RefocusOptions,
} from "./focus.js";

/** A box, the way the composer builds one, with the states the guards read. */
function box(attributes: { readonly disabled?: boolean; readonly readOnly?: boolean } = {}): {
  readonly element: HTMLTextAreaElement;
  readonly remove: () => void;
} {
  const element = document.createElement("textarea");

  if (attributes.disabled === true) element.disabled = true;
  if (attributes.readOnly === true) element.readOnly = true;

  document.body.append(element);

  return { element, remove: () => element.remove() };
}

/** The options for a quiet page holding the focus. */
const QUIET: RefocusOptions = { streaming: false, locked: false };

describe("the decision to return the focus to the box", () => {
  it("says yes for a box the reader could type into", () => {
    const { element, remove } = box();

    expect(shouldReturnFocusToComposer(element, QUIET)).toBe(true);

    remove();
  });

  it("says no while a turn is running", () => {
    const { element, remove } = box();

    // The box is disabled for the length of a turn, so a focus that landed in it
    // would swallow the next word in silence.
    expect(shouldReturnFocusToComposer(element, { streaming: true, locked: false })).toBe(false);

    remove();
  });

  it("says no for a disabled box even when no turn is reported", () => {
    const { element, remove } = box({ disabled: true });

    expect(element.disabled).toBe(true);
    expect(shouldReturnFocusToComposer(element, QUIET)).toBe(false);

    remove();
  });

  it("says no for a pane another instance owns", () => {
    const { element, remove } = box({ readOnly: true });

    // Read-only accepts focus but no text: the reader would type into a box that
    // ignores them, which is worse than leaving the focus where it was.
    expect(shouldReturnFocusToComposer(element, { streaming: false, locked: true })).toBe(false);

    remove();
  });

  it("says no when the reader has text selected", () => {
    const { element, remove } = box();
    const range = document.createRange();

    range.selectNodeContents(document.body);

    const selection = document.getSelection();

    selection?.removeAllRanges();
    selection?.addRange(range);

    // Selecting text is reading or copying. Moving the focus collapses the
    // selection and loses what they were about to copy.
    expect(selection?.isCollapsed).toBe(false);
    expect(shouldReturnFocusToComposer(element, QUIET)).toBe(false);

    selection?.removeAllRanges();
    remove();
  });

  it("says no when the reader is already typing somewhere else", () => {
    const { element, remove } = box();
    const elsewhere = document.createElement("input");

    document.body.append(elsewhere);
    elsewhere.focus();

    // The caret is mid-word in another control; taking it would swallow the
    // rest of what they are typing.
    expect(shouldReturnFocusToComposer(element, QUIET)).toBe(false);

    elsewhere.remove();
    remove();
  });

  it("says no when there is no box at all", () => {
    expect(shouldReturnFocusToComposer(null, QUIET)).toBe(false);
  });
});

describe("giving the focus back", () => {
  it("moves the focus into the box and says it did", () => {
    const { element, remove } = box();

    expect(returnFocusToComposer(element, QUIET)).toBe(true);
    expect(document.activeElement).toBe(element);

    remove();
  });

  it("leaves the focus alone and says it did not", () => {
    const { element, remove } = box();
    const elsewhere = document.createElement("input");

    document.body.append(elsewhere);
    elsewhere.focus();

    expect(returnFocusToComposer(element, QUIET)).toBe(false);
    expect(document.activeElement).toBe(elsewhere);

    elsewhere.remove();
    remove();
  });
});
