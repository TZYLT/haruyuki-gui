/**
 * The page identity one webview document carries.
 *
 * This is the one value the host writes and the document reads before any
 * message can arrive. Keeping the attribute name and the fallback together
 * means the writer and the reader cannot drift: a document written without it
 * is not "the conversation by accident", it is a document the panel failed to
 * label, and that is what the regression test has to be able to see.
 */

/**
 * The page a panel shows when its document names no other.
 *
 * The conversation is the page the panel exists for: a caller that opens the
 * panel without naming a page wants the conversation, not a blank shell.
 */
export const DEFAULT_PAGE_ID = "conversation";

/** The document attribute a host writes to choose the page. */
export const PAGE_ID_ATTRIBUTE = "data-page-id";
