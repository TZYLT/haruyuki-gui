/**
 * Prose blocks: a user turn and an agent turn.
 *
 * Which rendering a block gets is decided by its `flavor` field, and only by it.
 * The block contract says the text is Markdown as written and never promises it
 * was sanitised, so a surface that draws it as text stays correct -- and a
 * surface that interprets it has to build the trust boundary itself. The
 * interpreter lives next door, in the Markdown renderer, and is reached only when
 * the block says its text is Markdown; everything else keeps the literal path
 * below, which cannot invent structure or lose a character.
 *
 * The two roles share one typographic scale. What separates them is placement
 * and weight, which is enough to answer "who said this" without introducing a
 * second set of sizes next to the page's.
 *
 * A long answer is drawn as a stub. The decision belongs to `collapse.ts`, which
 * measures the block's own source lines and knows nothing about React; this file
 * is only the renderer that asks it and draws the answer. Keeping the two apart
 * means the rule is testable without a DOM and the drawing has no opinion about
 * how many lines are too many.
 *
 * The stub is the first lines of the answer, not a clipped box: the hidden text
 * is not in the DOM at all, so find-in-page and a screen reader do not reach text
 * the reader has not opened. That is the choice `collapse.ts` documents at
 * length, and the reason the expanded body is a separate render rather than a
 * class the stylesheet toggles.
 */

import type { TextBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import { useT } from "../../i18n/index.js";

import { decideCollapse, type ExpandedMessageIds } from "./collapse.js";
import { ensureCollapseStyles } from "./collapse-styles.js";
import { MarkdownBlockView } from "./markdown/index.js";

import { ensureMessageStyles } from "./styles.js";

/** Props of {@link TextBlockView}. */
export interface TextBlockViewProps {
  /** The prose block to draw. */
  readonly block: TextBlock;
  /**
   * The messages this pane has opened, when the caller keeps such a set.
   *
   * Optional because not every caller has one: the subagent transcript composes
   * its own block list and shares no expansion state with the page. A list that
   * passes neither this nor {@link TextBlockViewProps.onToggleExpanded} draws
   * every answer whole, exactly as it did before this control existed.
   */
  readonly expandedMessageIds?: ExpandedMessageIds | undefined;
  /**
   * Record the reader's choice for one message.
   *
   * Required together with {@link TextBlockViewProps.expandedMessageIds}: a stub
   * with no way to open it would hide the rest of the answer permanently, so a
   * caller that cannot record a choice gets no stub at all.
   *
   * @param messageId the message the choice is about
   * @param expanded whether the reader wants it open
   */
  readonly onToggleExpanded?: ((messageId: string, expanded: boolean) => void) | undefined;
}

/** Props of the literal prose path, kept local because only this file draws it. */
interface LiteralProseProps {
  /** The characters to draw. */
  readonly text: string;
  /** Who said them, as the stylesheet's role attribute. */
  readonly role: string;
}

/**
 * Draw literal prose with the message scale.
 *
 * A separate component so its stylesheet is installed only when a literal block
 * is actually drawn: the Markdown path installs its own sheet, and mounting this
 * one eagerly would add a second sheet nobody reads.
 *
 * @param props prose props
 * @returns the paragraph
 */
function LiteralProse({ text, role }: LiteralProseProps): ReactElement {
  ensureMessageStyles();

  return (
    <p className="hz-message-text" data-role={role} data-testid="message-block-text">
      {text}
    </p>
  );
}

/**
 * Render one prose block.
 *
 * A missing `text` is drawn as empty rather than as an error: the parser may
 * hand over a thin object, and a blank turn is a smaller failure than a page
 * that stops rendering.
 *
 * The collapsed and expanded states draw a control; the inline state is today's
 * markup unchanged, so a short answer is not wrapped in a disclosure it never
 * needed.
 *
 * @param props block props
 * @returns the prose element
 */
export function TextBlockView({
  block,
  expandedMessageIds,
  onToggleExpanded,
}: TextBlockViewProps): ReactElement {
  const t = useT();

  const text = typeof block.text === "string" ? block.text : "";
  // `role` is a required field, but a thin object may omit it. Falling back to
  // the agent shape keeps the text readable; the role attribute still names the
  // known shape rather than a missing value the stylesheet cannot select.
  const role = typeof block.role === "string" ? block.role : "assistant";

  // `flavor` is typed as the literal "markdown", but a thin object may omit it,
  // and an object from a newer engine may carry a flavour this build does not
  // interpret. Both fall through to the literal path: drawing markup as text is
  // the degradation that stays truthful, while interpreting a flavour nobody
  // defined would be guessing at structure.
  const body =
    block.flavor === "markdown" ? (
      <MarkdownBlockView block={block} />
    ) : (
      <LiteralProse text={text} role={role} />
    );

  if (expandedMessageIds !== undefined && onToggleExpanded !== undefined) {
    const decision = decideCollapse({
      content: text,
      messageId: block.messageId,
      expandedMessageIds,
    });

    if (decision.kind === "collapsed") {
      ensureCollapseStyles();

      return (
        <div className="hz-message-collapse" data-state="collapsed">
          {/* The stub is the answer's own first lines, drawn at the prose scale
              rather than re-rendered as Markdown: the slice may end mid-fence or
              mid-emphasis, and interpreting a prefix would invent structure the
              author did not write in one piece. */}
          <p
            className="hz-message-collapse__body"
            data-role={role}
            data-testid="message-block-text"
          >
            {decision.previewText}
          </p>
          <button
            type="button"
            className="hz-message-collapse__toggle"
            aria-expanded={false}
            onClick={() => onToggleExpanded(block.messageId, true)}
          >
            {t("page.message.collapse.expand")}
            <span className="hz-message-collapse__count">
              {t("page.message.collapse.hidden", { count: decision.hiddenLines })}
            </span>
          </button>
        </div>
      );
    }

    if (decision.kind === "expanded") {
      ensureCollapseStyles();

      return (
        <div className="hz-message-collapse" data-state="expanded">
          {body}
          <button
            type="button"
            className="hz-message-collapse__toggle"
            aria-expanded={true}
            onClick={() => onToggleExpanded(block.messageId, false)}
          >
            {t("page.message.collapse.collapse")}
          </button>
        </div>
      );
    }
  }

  return body;
}
