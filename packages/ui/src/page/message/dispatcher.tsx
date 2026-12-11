/**
 * The message-block dispatcher.
 *
 * One parsed block in, one renderer out. The dispatcher is the only place that
 * knows the whole `Block` union, so the renderers can stay narrow and no page
 * has to repeat the `switch`.
 *
 * Two fallbacks matter:
 *
 * - A block whose `type` is not in this version's union still reaches the
 *   unknown renderer. TypeScript's exhaustive switch would call that case
 *   impossible; a runtime object from a newer engine does not care what the
 *   compiler believes.
 * - An image block has no renderer in this increment, so it takes the same
 *   placeholder path. Dropping it would be exactly the silent loss the unknown
 *   block exists to prevent, and inventing an image card here would decide a
 *   question that belongs to the increment that draws images.
 *
 * `data-block-type` carries the type the block actually arrived with, not the
 * renderer's name, so a test (or a support bundle) can count block kinds without
 * knowing which ones this page can draw.
 */

import type { Block, BlockBase, UnknownBlock } from "@haruyuki/protocol";
import type { ReactElement } from "react";

import type { ExpandedMessageIds } from "./collapse.js";
import { CodeBlockView } from "./code.js";
import { ErrorBlockView } from "./error.js";
import { NoticeBlockView } from "./notice.js";
import { ReasoningBlockView } from "./reasoning.js";
import { RecallBlockView } from "./recall.js";
import { TextBlockView } from "./text.js";
import { ToolCallBlockView } from "./tool-call.js";
import { SummaryBlockView } from "./summary.js";
import { UnknownBlockView } from "./unknown.js";

/**
 * The per-pane disclosure state, forwarded to the one renderer that draws it.
 *
 * Both fields are optional and passed together or not at all. The subagent
 * transcript composes its own block list and holds no expansion state, so a list
 * rendered without them must draw exactly what it drew before the feature
 * existed: every answer whole. See {@link TextBlockViewProps} for why a stub is
 * never drawn without a control.
 */
export interface MessageCollapseProps {
  /**
   * The messages this pane has opened.
   *
   * `| undefined` is written out because this package compiles both ways. Its own
   * build relaxes `exactOptionalPropertyTypes`, but the shells that consume this
   * source enable it, and there "absent" and "present and undefined" are different
   * types. The value is forwarded through several components, so every hop has to
   * accept the undefined a caller legitimately holds -- otherwise only the shell
   * that turns the option on fails, which is exactly how this was found.
   */
  readonly expandedMessageIds?: ExpandedMessageIds | undefined;
  /**
   * Record the reader's choice for one message.
   *
   * @param messageId the message the choice is about
   * @param expanded whether the reader wants it open
   */
  readonly onToggleExpanded?: ((messageId: string, expanded: boolean) => void) | undefined;
}

/** Props of {@link MessageBlock}. */
export interface MessageBlockProps extends MessageCollapseProps {
  /** The parsed block to draw. */
  readonly block: Block;
}

/** Props of {@link MessageBlockList}. */
export interface MessageBlockListProps extends MessageCollapseProps {
  /** One page of parsed blocks, in document order. */
  readonly blocks: readonly Block[];
}

/**
 * Read the discriminator as a string, even when it is not one this version
 * knows.
 *
 * @param block any parsed block, or an object claiming to be one
 * @returns the type string, or `unknown` when none was supplied
 */
function typeOf(block: Block): string {
  const type = (block as { readonly type?: unknown }).type;

  return typeof type === "string" && type.length > 0 ? type : "unknown";
}

/**
 * Build the placeholder for a block this increment does not draw.
 *
 * The identity fields are copied so the placeholder keeps the block's place and
 * accessibility data; `raw` keeps whatever the caller can still show.
 *
 * @param block the original block
 * @param rawType the type the block arrived with
 * @param raw the payload to display
 * @returns an unknown block shaped for {@link UnknownBlockView}
 */
function placeholderFor(block: BlockBase, rawType: string, raw: unknown): UnknownBlock {
  return {
    id: block.id,
    messageId: block.messageId,
    runId: block.runId,
    role: block.role,
    type: "unknown",
    rawType,
    raw,
  };
}

/**
 * Choose the renderer for one block.
 *
 * The collapse pair travels with the block rather than through a context: only
 * the prose renderer reads it, and a context would make every renderer in the
 * layer subscribe to state that one of them draws.
 *
 * @param block the parsed block
 * @param collapse the pane's disclosure state, or empty when there is none
 * @returns the renderer element
 */
function renderBlock(block: Block, collapse: MessageCollapseProps): ReactElement {
  switch (block.type) {
    case "text":
      return (
        <TextBlockView
          block={block}
          expandedMessageIds={collapse.expandedMessageIds}
          onToggleExpanded={collapse.onToggleExpanded}
        />
      );
    case "code":
      return <CodeBlockView block={block} />;
    case "notice":
      return <NoticeBlockView block={block} />;
    case "tool_call":
      return <ToolCallBlockView block={block} />;
    case "reasoning":
      return <ReasoningBlockView block={block} />;
    case "recall":
      return <RecallBlockView block={block} />;
    case "error":
      return <ErrorBlockView block={block} />;
    case "summary":
      return <SummaryBlockView block={block} />;
    case "unknown":
      return <UnknownBlockView block={block} />;
    case "image":
      // No image renderer in this increment. The source and alt text are still
      // shown through the placeholder instead of the block disappearing.
      return (
        <UnknownBlockView
          block={placeholderFor(block, "image", { source: block.source, alt: block.alt })}
        />
      );
    default:
      // A runtime value outside the compile-time union. `block` is `never` here;
      // the fallback still inspects the object that actually exists.
      return <UnknownBlockView block={placeholderFor(block, typeOf(block), block)} />;
  }
}

/**
 * Render one block with its raw type recorded on the wrapper.
 *
 * @param props block props
 * @returns the wrapper element around the chosen renderer
 */
export function MessageBlock({
  block,
  expandedMessageIds,
  onToggleExpanded,
}: MessageBlockProps): ReactElement {
  return (
    <div className="hz-message-block" data-block-type={typeOf(block)}>
      {renderBlock(block, { expandedMessageIds, onToggleExpanded })}
    </div>
  );
}

/**
 * Render one page of blocks in document order.
 *
 * Keys come from the block id, which the parser derives from source content, so
 * a streamed update replaces a block in place instead of remounting the list.
 *
 * @param props list props
 * @returns the list element
 */
export function MessageBlockList({
  blocks,
  expandedMessageIds,
  onToggleExpanded,
}: MessageBlockListProps): ReactElement {
  return (
    <div className="hz-message-list" data-testid="message-block-list">
      {blocks.map((block, index) => (
        <MessageBlock
          key={block.id ?? index}
          block={block}
          expandedMessageIds={expandedMessageIds}
          onToggleExpanded={onToggleExpanded}
        />
      ))}
    </div>
  );
}
