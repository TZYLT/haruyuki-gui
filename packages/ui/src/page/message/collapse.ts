/**
 * When a long answer is drawn collapsed, and what the stub shows instead.
 *
 * The rule is one sentence: an answer of more than {@link COLLAPSE_LINE_THRESHOLD}
 * content lines is drawn as a short stub with an explicit expand control, and any
 * shorter answer is drawn whole with no control at all. Everything else in this
 * module follows from two decisions about how that sentence is measured.
 *
 * **A "line" is one line of the block's own text, not a wrapped line on screen.**
 * This module runs in a unit test and in a renderer on its first frame, and
 * neither has a layout: no element has been measured, no width is known, and no
 * font has resolved. A rendered-line count would therefore be either
 * unavailable or a second guess at what the browser will do when it wraps. So a
 * line here is a segment of the content string between two `\n` terminators,
 * exactly as the author wrote it -- a Markdown source line, a code line, a blank
 * line. That number is stable while the string is, which is what makes the
 * decision testable and, more importantly, what makes it the same decision
 * before and after the browser has measured anything.
 *
 * **A character count is deliberately not a second threshold.** One enormous
 * paragraph -- a wall of prose with no line breaks, or a single 5,000-character
 * line -- is long by every reading measure and is still one line here, so it
 * stays open. Adding "or more than N characters" would be a different product
 * rule ("answers longer than this collapse") smuggled in as a safety net; it
 * would also make the two numbers contradict each other, because the paragraph
 * that a character rule collapses is exactly the one the line rule draws whole.
 * A reader who wants that rule should change this constant's neighbour on
 * purpose, not find one already present.
 *
 * **The constant lives here and nowhere else.** The dispatcher, the renderer that
 * draws the stub, its stylesheet and the tests all read
 * {@link COLLAPSE_LINE_THRESHOLD}; none of them repeats the number. One place to
 * change is what makes "the product rule is N lines" a statement the code can be
 * checked against instead of a comment that a literal in five files has quietly
 * outgrown.
 *
 * The stub is a content slice, not a clipped box. Clipping to a pixel height
 * needs a measurement this module does not have, and it would leave the hidden
 * text in the DOM where find-in-page can reach it and a screen reader will read
 * it as though it were visible. Slicing at a line boundary also means the stub
 * never cuts a line in half.
 */

/**
 * How many content lines an answer may show before it is collapsed by default.
 *
 * The rule is "more than this many", so an answer of exactly this many lines is
 * still drawn open: the boundary belongs to the readable side.
 *
 * The same number is the stub length. A collapsed answer shows its first
 * {@link COLLAPSE_LINE_THRESHOLD} lines -- as much as the longest answer that is
 * not collapsed at all -- and reports the remainder as a count. Reusing the one
 * constant rather than inventing a second "preview lines" value keeps the two
 * halves of the rule from drifting apart, and it is why the hidden count is
 * always at least one.
 */
export const COLLAPSE_LINE_THRESHOLD = 40;

/**
 * The messages a reader has explicitly expanded, by message id.
 *
 * A set of ids rather than one boolean because the grouping is per message: two
 * long answers in a row are two independent decisions, and expanding the first
 * must not open the second. Holding the choice here, as a value a caller owns and
 * passes in, is also what keeps it out of a module-level closure or a `useState`
 * inside one renderer: the decision function below stays pure, so a test can ask
 * what it would do without mounting anything.
 *
 * The reader's choice is a one-way latch in practice -- once expanded, a message
 * stays expanded while its content keeps arriving -- but the type does not
 * enforce that; {@link withExpanded} is how a caller records the choice.
 */
export type ExpandedMessageIds = ReadonlySet<string>;

/** Everything {@link decideCollapse} reads. */
export interface CollapseQuery {
  /** The block's own content, exactly as it arrived. */
  readonly content: string;
  /** The message the content belongs to; the unit the expansion choice is keyed by. */
  readonly messageId: string;
  /** The messages the reader has explicitly expanded. */
  readonly expandedMessageIds: ExpandedMessageIds;
}

/**
 * What the renderer should draw for one answer.
 *
 * Three cases, not two, because "no control in the DOM" and "a control that says
 * collapse" are different states a test should be able to tell apart:
 *
 * - `inline` the whole content, no toggle. Short answers, and long answers with
 *   fewer than the threshold of lines.
 * - `collapsed` a stub plus the count of hidden lines, and an expand control.
 * - `expanded` the whole content and a collapse control.
 *
 * In both open cases `text` is the content unchanged -- the same string, not a
 * re-joined or trimmed copy -- which is what makes expanding and collapsing
 * lossless by construction rather than by careful slicing.
 */
export type CollapseDecision =
  | {
      /** Drawn whole, with no control. */
      readonly kind: "inline";
      /** The content's line count under this module's definition of a line. */
      readonly totalLines: number;
      /** The content, unchanged. */
      readonly text: string;
    }
  | {
      /** Drawn as a stub with an expand control. */
      readonly kind: "collapsed";
      /** The content's line count under this module's definition of a line. */
      readonly totalLines: number;
      /**
       * How many lines the stub does not show.
       *
       * At least one whenever this case is reached, which is what lets the stub
       * report a real count rather than silently stopping mid-answer.
       */
      readonly hiddenLines: number;
      /** The first {@link COLLAPSE_LINE_THRESHOLD} lines, terminators removed. */
      readonly previewText: string;
    }
  | {
      /** Drawn whole, with a collapse control. */
      readonly kind: "expanded";
      /** The content's line count under this module's definition of a line. */
      readonly totalLines: number;
      /** The content, unchanged. */
      readonly text: string;
    };

/**
 * The offset at which each content line starts.
 *
 * Scanning rather than `split("\n")` because the preview needs the original
 * offsets: a split throws away the terminators, and re-joining the pieces with
 * `"\n"` would turn `\r\n` content into LF content and drop the trailing
 * newline's exact shape. The count and the slice must agree about where a line
 * ends, so they are both derived from this one scan.
 *
 * A terminator at the very end of the content opens no line. `"a\n"` is one line,
 * not two: the empty segment after the final `\n` is not a line the author wrote,
 * and counting it would collapse an answer exactly at the limit one line early. A
 * terminator followed by anything at all does open a line, so `"a\n\n"` is two
 * lines -- the blank line is real, and blank lines are part of what a stub must
 * count.
 *
 * `\r` is not a terminator on its own. It is left attached to the line before it
 * by this scan because it belongs to the line's bytes, and the preview slice
 * below strips it only as part of a `\r\n` pair.
 *
 * @param content the block's own text
 * @returns the 0-based offset of every line's first character, in document order
 */
function lineStarts(content: string): number[] {
  if (content.length === 0) return [];

  const starts = [0];

  for (let index = 0; index < content.length; index += 1) {
    if (content[index] !== "\n") continue;

    // The newline at `index` terminates the line that started at the previous
    // start. A following character is the next line's first character; nothing
    // following it means the content simply ended after a terminator.
    if (index + 1 < content.length) starts.push(index + 1);
  }

  return starts;
}

/**
 * Count the content lines in a block's text.
 *
 * Exported because the count is the rule's unit, and a test that has to
 * re-derive it would be testing its own copy of the definition. See
 * {@link COLLAPSE_LINE_THRESHOLD} for why a line is a source line and not a
 * rendered one.
 *
 * @param content the block's own text
 * @returns the number of lines; an empty string has none
 */
export function countContentLines(content: string): number {
  return lineStarts(content).length;
}

/**
 * The first `lineCount` lines of `content`, without their final terminator.
 *
 * The slice ends at the start of the next line and then drops one `\r?\n` pair,
 * so the last shown line keeps its own trailing spaces and the stub has no blank
 * last line. Nothing inside the slice is normalised: blank lines, trailing
 * whitespace and indentation are the author's and the reader compares the stub
 * with the body they expand.
 *
 * @param content the block's own text
 * @param lineCount how many lines to show; must be fewer than the content has
 * @returns the prefix covering exactly those lines
 */
function previewOf(content: string, lineCount: number): string {
  const next = lineStarts(content)[lineCount];

  // Fewer lines than asked for. The decision function only asks for a preview of
  // content it has already counted as longer, so this is the defensive branch.
  if (next === undefined) return content;

  return content.slice(0, next).replace(/\r?\n$/, "");
}

/**
 * Decide how one answer should be drawn.
 *
 * Pure: the answer is a function of the content, the message id and the set of
 * ids the reader has expanded. Nothing is remembered between calls, so a caller
 * that is streaming content in can call this on every frame and get the right
 * answer without noticing that it is doing so -- the message crosses the
 * threshold at the frame where its line count does, and expanding it afterwards
 * keeps it open because the set carries the choice.
 *
 * A message that has been expanded and then grows past every threshold again
 * stays expanded: the reader has taken control of that message, and re-collapsing
 * it under them would be the page arguing with a decision they made explicitly.
 * A message whose content later shrinks back under the threshold draws inline
 * regardless, because there is nothing hidden to control.
 *
 * @param query the content, its message id and the explicit expansion choices
 * @returns what to draw, including the counts the stub's label reports
 */
export function decideCollapse(query: CollapseQuery): CollapseDecision {
  const totalLines = countContentLines(query.content);

  if (totalLines <= COLLAPSE_LINE_THRESHOLD) {
    return { kind: "inline", totalLines, text: query.content };
  }

  if (query.expandedMessageIds.has(query.messageId)) {
    return { kind: "expanded", totalLines, text: query.content };
  }

  return {
    kind: "collapsed",
    totalLines,
    hiddenLines: totalLines - COLLAPSE_LINE_THRESHOLD,
    previewText: previewOf(query.content, COLLAPSE_LINE_THRESHOLD),
  };
}

/**
 * Record the reader's choice for one message, returning a new set.
 *
 * A new set on every call so a caller can hold the value in component state
 * without mutating what it handed to a render. The input is never modified: two
 * messages expanded from the same starting value cannot see each other's change,
 * which is the property that makes the per-message grouping real.
 *
 * Collapsing a message the reader never expanded is a no-op on the value's
 * meaning -- the id is simply absent -- and is allowed rather than rejected,
 * because a control that only works in one direction is not a control.
 *
 * @param expandedMessageIds the current choices
 * @param messageId the message the choice is about
 * @param expanded whether the reader wants it open
 * @returns a copy with that one id added or removed
 */
export function withExpanded(
  expandedMessageIds: ExpandedMessageIds,
  messageId: string,
  expanded: boolean,
): ExpandedMessageIds {
  const next = new Set(expandedMessageIds);

  if (expanded) next.add(messageId);
  else next.delete(messageId);

  return next;
}
