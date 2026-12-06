/**
 * What a page's persisted params pin, read in one place.
 *
 * ## Why this is a module
 *
 * Two hosts read the same two params for the same reason: a tab may be opened
 * for one conversation of one agent, and the host that mounts it must present
 * that pair rather than whatever the window happens to show. The context page
 * already did this for its scope; the domain host now does it so a page opened
 * from a conversation keeps that conversation's claim even while the page is the
 * active tab. A second copy of "is this half a non-empty string" would be a
 * second answer to what a pinned pair is, and the two would drift on the first
 * edge case either one got wrong.
 *
 * ## Why an absent half is `null` and never a fallback
 *
 * The readers answer only what the params state. They never substitute the
 * window's pair, an empty string, or a default id: a caller that wants a
 * fallback decides that itself, in the open, and a caller that must not fall
 * back (a claim, which the main process verifies against a real bind) gets the
 * honest `null` and refuses instead of presenting a pair nobody pinned.
 */

/** The params a page tab carries, as the frame hands them to a page. */
export type PageParams = Readonly<Record<string, unknown>>;

/**
 * The id of a conversation these params pin, or `null` when they pin none.
 *
 * @param params the instance's persisted params
 * @returns the pinned conversation id, or `null`
 */
export function pinnedConversationOf(params: PageParams): string | null {
  const named = params["conversationId"];

  return typeof named === "string" && named !== "" ? named : null;
}

/**
 * The agent these params name, or `null` when they name none.
 *
 * @param params the instance's persisted params
 * @returns the pinned agent id, or `null`
 */
export function pinnedAgentOf(params: PageParams): string | null {
  const named = params["agentId"];

  return typeof named === "string" && named !== "" ? named : null;
}

/**
 * The pair these params pin, or `null` unless they pin both halves.
 *
 * Both halves are required: an owner without a conversation names no page to
 * read, and a conversation without an owner names no one who may read it. A tab
 * that pins only one of them is a tab that follows the window for the other, and
 * that decision belongs to the caller that knows which half it can supply.
 *
 * @param params the instance's persisted params
 * @returns the pinned pair, or `null` when either half is absent
 */
export function pinnedPairOf(
  params: PageParams,
): { readonly agentId: string; readonly conversationId: string } | null {
  const agentId = pinnedAgentOf(params);
  const conversationId = pinnedConversationOf(params);

  if (agentId === null || conversationId === null) return null;

  return { agentId, conversationId };
}
