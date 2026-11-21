/**
 * Public surface of the message-block renderers.
 *
 * A page imports the dispatcher from here rather than reaching into one file per
 * block family, so the way a block becomes a renderer is a thing somebody chose
 * rather than whatever internal module happens to be reachable. The layer
 * constant is local on purpose: a module that only forwards other modules owns
 * no behaviour, which is what the repository's ownership rule rejects.
 */

/** Identifies the message-block renderers in diagnostics. */
export const MESSAGE_BLOCKS_LAYER = "page/message" as const;

export { MessageBlock, MessageBlockList } from "./dispatcher.js";
export type { MessageBlockListProps, MessageBlockProps } from "./dispatcher.js";
