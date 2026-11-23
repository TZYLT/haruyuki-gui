/**
 * Keeping a text selection across a re-render.
 *
 * The problem is narrow and the obvious fix is wrong. A streamed answer appends
 * text, the message re-renders, and the browser drops the selection the reader
 * was dragging over the part they wanted to copy. Re-applying the old `Range`
 * cannot repair it: the range holds references to nodes that no longer exist, so
 * it throws or silently selects nothing.
 *
 * What survives a re-render is the block identity and a character offset. Blocks
 * already carry a stable id, and an offset stays meaningful as long as the text
 * before it is unchanged. So the capture is plain data -- (block id, offset) for
 * both ends -- and a restore walks the block's text nodes to turn an offset back
 * into a DOM position.
 *
 * Four consequences drive the rest of this module.
 *
 * Why "nothing selected" is its own value
 *   A capture of nothing must not be represented as a collapsed range at offset
 *   zero. Restoring that would drop the caret at the start of the message and
 *   throw away the selection the reader had a moment earlier: a fix that destroys
 *   the thing it repairs. `{ kind: "none" }` is applied to nothing, and
 *   {@link restoreSelection} reports it as not restored without touching the DOM.
 *   A collapsed caret is a different value on purpose -- a click without a drag
 *   is a selection the reader made, and it round-trips.
 *
 * Why a restore can fail, and why it says so instead of clamping
 *   An offset is only meaningful against the text it was measured in. If the
 *   block is gone, shorter than the recorded offset, or now holds different
 *   characters there, placing the selection anyway would select text the reader
 *   never chose. Clamping is wrong for the same reason: a selection silently
 *   widened by a couple of words gets copied as the wrong sentence, and the
 *   reader does not find out until they paste. Every failure is therefore a
 *   value -- `not-restored` with a reason -- and never a throw, because this runs
 *   while a message is streaming: a selection that could not be kept costs one
 *   re-drag, a thrown error costs the page.
 *
 * Why the selected text is part of the capture
 *   Block id and offset alone cannot tell "the same text, still there" from "a
 *   different message that happens to have text at that offset", and a replaced
 *   block is the common case: a re-render can swap a Markdown surface for a plain
 *   one, or re-parse a block after more of it arrives. The captured characters
 *   are the fingerprint that separates the two. They are compared against the
 *   text between the *resolved* points, so an append after the selection -- the
 *   case this module exists for -- leaves the comparison intact.
 *
 * Why the port
 *   Nothing here reads a global. The document, the live selection, the tree walk
 *   and the write all arrive through {@link SelectionPort}, so the logic can be
 *   driven by a fake with no layout at all, which is what jsdom offers. The port
 *   is generic over its point type for the same reason: this module never has to
 *   know what a point is, only that the port can locate one, resolve one and
 *   compare the text between two of them.
 *
 * What a caller should not expect
 *   A selection with either end outside a block is not captured at all. Keeping
 *   the representable half would move the reader's selection to text they did not
 *   choose, and a capture cannot report that it narrowed -- so the honest value
 *   is "nothing", and the reader keeps whatever the browser does with it.
 */

/** The attribute that marks a block element on the rendered surface. */
export const BLOCK_ID_ATTRIBUTE = "data-block-id";

/**
 * A selection of nothing, used both as the capture of an empty selection and as
 * the answer to a selection this module cannot represent.
 */
export const NOTHING_SELECTED: SelectionCapture = Object.freeze({ kind: "none" });

/** One end of a selection, expressed against the block model. */
export interface TextAnchor {
  /** The stable id of the block the end sits in. */
  readonly blockId: string;
  /** Characters from the start of that block's text content. */
  readonly offset: number;
}

/**
 * What a capture keeps, in a form a re-render cannot invalidate.
 *
 * Three shapes rather than one: "nothing", a caret and a range are three
 * different answers, and collapsing them into a range loses the distinction
 * between a reader who selected nothing and one who clicked once.
 */
export type SelectionCapture =
  /** Nothing was selected; there is nothing to put back. */
  | { readonly kind: "none" }
  /** A caret: a click without a drag. A legitimate value that must round-trip. */
  | { readonly kind: "caret"; readonly at: TextAnchor }
  /** A non-collapsed selection between two anchors. */
  | {
      readonly kind: "range";
      readonly start: TextAnchor;
      readonly end: TextAnchor;
      /** The characters the reader had selected, used to detect replaced text. */
      readonly text: string;
    };

/**
 * The two ends of the browser's live selection.
 *
 * `start` must not be after `end` in document order: the DOM `Range` already
 * reports its boundaries that way, and a port that swapped them would make a
 * capture describe a selection nobody made.
 */
export interface SelectionSpan<P> {
  readonly start: P;
  readonly end: P;
}

/**
 * Everything capture and restore need from the rendered surface.
 *
 * Deliberately small, and deliberately free of layout: no rectangles, no pixel
 * maths, no `getBoundingClientRect`. Character offsets are the only geometry a
 * selection needs, which is also why this can be tested without a layout engine.
 */
export interface SelectionPort<P> {
  /** The live selection, or `null` when the document has none. */
  read(): SelectionSpan<P> | null;
  /**
   * The block and character offset a point sits at, or `null` when the point is
   * outside every block this surface owns.
   */
  locate(point: P): TextAnchor | null;
  /** The current character length of a block's text, or `null` when it is gone. */
  textLength(blockId: string): number | null;
  /** A point for a block-relative offset, or `null` when it cannot be placed. */
  pointAt(anchor: TextAnchor): P | null;
  /**
   * The characters between two points, as the reader would copy them.
   *
   * May throw when a point is stale; {@link captureSelection} and
   * {@link restoreSelection} treat that as "not representable" rather than
   * letting it escape.
   */
  textBetween(start: P, end: P): string;
  /** Replace the document's selection with this one. */
  apply(start: P, end: P): void;
}

/** A port that can also report selection changes, for a caller that observes. */
export interface ObservedSelectionPort<P> extends SelectionPort<P> {
  /** Observe selection changes; returns an unsubscribe. */
  observeSelection(listener: () => void): () => void;
}

/** How much of the message a restored selection covers. */
export type RestoreSpan = "caret" | "in-block" | "across-blocks";

/** Why a restore could not put the selection back. */
export type RestoreFailure =
  /** Nothing had been captured, so there was nothing to put back. */
  | "nothing-captured"
  /** A block the selection referred to is no longer rendered. */
  | "block-missing"
  /** The block is shorter than the recorded offset. */
  | "offset-out-of-range"
  /** The capture describes a backwards range inside one block. */
  | "anchor-order"
  /** The text at those offsets is not the text the reader had selected. */
  | "text-changed"
  /** The port could not place a point, or applying it threw. */
  | "unplaceable";

/** The result of one restore attempt. Never an exception. */
export type RestoreOutcome =
  | { readonly status: "restored"; readonly span: RestoreSpan }
  | { readonly status: "not-restored"; readonly reason: RestoreFailure };

/**
 * Why an anchor cannot be used against the surface as it is now.
 *
 * @param port the surface
 * @param anchor the anchor to check
 * @returns the failure, or `null` when the anchor still addresses text
 */
function anchorProblem<P>(port: SelectionPort<P>, anchor: TextAnchor): RestoreFailure | null {
  const length = port.textLength(anchor.blockId);

  if (length === null) return "block-missing";

  if (!Number.isInteger(anchor.offset) || anchor.offset < 0 || anchor.offset > length) {
    return "offset-out-of-range";
  }

  return null;
}

/**
 * Capture the live selection as data that survives a re-render.
 *
 * @param port the rendered surface
 * @returns the capture: `none`, a caret, or a range whose text is remembered
 */
export function captureSelection<P>(port: SelectionPort<P>): SelectionCapture {
  try {
    const span = port.read();

    if (span === null) return NOTHING_SELECTED;

    const start = port.locate(span.start);
    const end = port.locate(span.end);

    // An end outside every block cannot be expressed as (block id, offset), and
    // keeping only the end that can be expressed would move the reader's
    // selection onto text they did not choose. Not capturing is the honest
    // answer; the browser keeps whatever it had.
    if (start === null || end === null) return NOTHING_SELECTED;

    // A stale point -- a selection the browser has already invalidated -- can
    // locate outside its own block's text. Recording it would make every later
    // restore fail on an anchor that never addressed anything.
    if (anchorProblem(port, start) !== null || anchorProblem(port, end) !== null) {
      return NOTHING_SELECTED;
    }

    if (start.blockId === end.blockId && start.offset === end.offset) {
      return { kind: "caret", at: start };
    }

    return { kind: "range", start, end, text: port.textBetween(span.start, span.end) };
  } catch {
    // A capture happens on a selection event of a message that may be growing.
    // Nothing here is worth an exception: the worst case of giving up is that the
    // reader re-drags.
    return NOTHING_SELECTED;
  }
}

/**
 * Put a capture back on the surface as the document's selection.
 *
 * @param port the rendered surface, after the content update
 * @param capture what {@link captureSelection} recorded earlier
 * @returns whether it was restored, and how far it spans
 */
export function restoreSelection<P>(
  port: SelectionPort<P>,
  capture: SelectionCapture,
): RestoreOutcome {
  try {
    return restoreOrExplain(port, capture);
  } catch {
    return { status: "not-restored", reason: "unplaceable" };
  }
}

/**
 * The body of {@link restoreSelection}, with the outer guard doing the catching.
 *
 * @param port the rendered surface
 * @param capture the recorded selection
 * @returns the outcome
 */
function restoreOrExplain<P>(port: SelectionPort<P>, capture: SelectionCapture): RestoreOutcome {
  if (capture.kind === "none") {
    // Applying anything here -- even a collapsed range -- would move the caret
    // the reader put somewhere else.
    return { status: "not-restored", reason: "nothing-captured" };
  }

  const startAnchor = capture.kind === "caret" ? capture.at : capture.start;
  const endAnchor = capture.kind === "caret" ? capture.at : capture.end;

  for (const anchor of [startAnchor, endAnchor]) {
    const reason = anchorProblem(port, anchor);

    if (reason !== null) return { status: "not-restored", reason };
  }

  // A backwards range inside one block would be silently collapsed by the DOM:
  // setting a range's end before its start clamps the end onto the start, which
  // looks like a successful restore of a real selection. Capture cannot produce
  // this shape, so it only arrives from a hand-built capture -- and a hand-built
  // one deserves an answer rather than a guess.
  if (startAnchor.blockId === endAnchor.blockId && startAnchor.offset > endAnchor.offset) {
    return { status: "not-restored", reason: "anchor-order" };
  }

  const start = port.pointAt(startAnchor);
  const end = port.pointAt(endAnchor);

  if (start === null || end === null) {
    return { status: "not-restored", reason: "unplaceable" };
  }

  // The fingerprint check. Only a range has text to compare; a caret has none,
  // and the offset check above is the whole of what it promises.
  if (capture.kind === "range" && port.textBetween(start, end) !== capture.text) {
    return { status: "not-restored", reason: "text-changed" };
  }

  port.apply(start, end);

  return { status: "restored", span: spanOf(capture) };
}

/**
 * How much of the message a capture covers.
 *
 * @param capture a non-empty capture
 * @returns the span
 */
function spanOf(capture: SelectionCapture): RestoreSpan {
  if (capture.kind === "caret") return "caret";
  if (capture.kind === "none") return "caret";

  return capture.start.blockId === capture.end.blockId ? "in-block" : "across-blocks";
}
