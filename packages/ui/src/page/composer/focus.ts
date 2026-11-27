/**
 * Handing the keyboard back to the box after a surface above it is dismissed.
 *
 * Why this exists
 *   A control that goes away while it holds the focus leaves the document with
 *   nothing focused: the browser drops the focus to the body. The reader's next
 *   keystroke is then delivered to the body, so the box in front of them appears
 *   not to accept input until they click it -- and because clicking is the cure,
 *   the fault reads as an intermittent one rather than as a lost focus. The
 *   reader's next act after dismissing a surface is almost always typing, so the
 *   box takes the keyboard back at the moment that surface disappears.
 *
 * When it must not
 *   A running turn, or a pane another instance has locked: the box refuses
 *   keystrokes in both, and pulling the focus into a control that cannot accept
 *   one is a further surprise rather than a courtesy. A reader with text
 *   selected: they are reading or copying, and focusing the box collapses the
 *   selection they made. A control elsewhere that accepts typing: the reader is
 *   already writing somewhere, and moving the caret would swallow the next word.
 *
 *   Nothing here runs on a timer either. The only moment known to be safe is the
 *   moment the surface left, so that is the only moment this is called.
 */

/** What the page has to know about the moment the surface disappeared. */
export interface RefocusOptions {
  /** Whether a turn is running, which makes the box refuse keystrokes. */
  readonly streaming: boolean;
  /** Whether another instance holds the focus, which makes it read-only. */
  readonly locked: boolean;
}

/**
 * Whether the box may take the focus at this moment.
 *
 * Exported for the decision itself: a caller that acts on it and a test that
 * checks "it did not steal the focus" need the same answer, and re-deriving the
 * guards at the call site is how the two drift apart.
 *
 * @param input the box, or `null` when it is not mounted
 * @param options what the page knows about the moment
 * @returns whether focusing the box is the right thing to do now
 */
export function shouldReturnFocusToComposer(
  input: HTMLTextAreaElement | null,
  options: RefocusOptions,
): boolean {
  if (input === null) return false;

  // A disabled box cannot take the focus at all -- calling `focus()` on it is a
  // silent no-op -- and a read-only one would swallow the next word in silence.
  if (input.disabled || options.streaming || options.locked) return false;

  const doc = input.ownerDocument;
  const active = doc.activeElement;

  if (active === input) return true;

  // A non-collapsed selection means the reader selected text, which is a reading
  // act this must not interrupt. A collapsed one is where the browser leaves the
  // caret after a click, so it is not a selection anybody made.
  const selection = doc.getSelection();

  if (selection !== null && selection.rangeCount > 0 && !selection.isCollapsed) return false;

  if (active === null) return true;

  // Anywhere else that swallows a keystroke: the reader is already typing.
  return !takesTyping(active);
}

/**
 * Whether a keystroke would land in an element.
 *
 * Spelled out as tags rather than asked of the element's behaviour, because the
 * question is "would moving the focus eat the reader's next word" and the
 * answers that matter are the three editable controls the platform provides.
 *
 * @param element the element that currently has the focus
 * @returns whether a keystroke would land in it
 */
function takesTyping(element: Element): boolean {
  const tag = element.tagName.toLowerCase();

  if (tag === "textarea") return true;

  if (tag === "input") {
    // A checkbox or a button is focusable but types nothing; only a text-ish
    // input is a place a keystroke goes.
    const type = (element.getAttribute("type") ?? "text").toLowerCase();

    return TEXT_INPUT_TYPES.has(type);
  }

  return nearestEditable(element) !== null;
}

/** The input types that accept text. */
const TEXT_INPUT_TYPES = new Set([
  "text",
  "search",
  "url",
  "tel",
  "email",
  "password",
  "number",
  "date",
  "datetime-local",
  "month",
  "time",
  "week",
]);

/**
 * The nearest element that declares itself editable.
 *
 * `getAttribute` rather than `isContentEditable`: the property is not present on
 * every implementation this code runs on, and an absent property reads as "not
 * editable", which would silently weaken the guard.
 *
 * @param element the element to inspect, and its ancestors
 * @returns the editable element, or `null`
 */
function nearestEditable(element: Element | null): Element | null {
  let node: Element | null = element;

  while (node !== null) {
    if (node.getAttribute("contenteditable") === "true") return node;

    node = node.parentElement;
  }

  return null;
}

/**
 * Give the box the focus, when the moment allows it.
 *
 * @param input the box, or `null` when it is not mounted
 * @param options what the page knows about the moment
 * @returns whether the focus landed in the box
 */
export function returnFocusToComposer(
  input: HTMLTextAreaElement | null,
  options: RefocusOptions,
): boolean {
  if (!shouldReturnFocusToComposer(input, options)) return false;

  input?.focus();

  return input !== null && input.ownerDocument.activeElement === input;
}
