/**
 * Which conversation one page's params bind that page to.
 *
 * Why this rule has its own module
 *   The composition root builds the link a page speaks through, and that link has
 *   to know the pair the page is showing. The rule is small but has one
 *   counter-intuitive half -- a record that names only a conversation still gets
 *   a target, taking its agent from the window's served pair -- and the assembly
 *   is at the file-size ceiling. A named module also gives the rule one home that
 *   a test can drive without building a controller.
 *
 * Why a conversation with no agent takes the window's agent
 *   The request that names a conversation without its owner comes from a page
 *   inside a running window, so the window's served pair is the context it was
 *   made in and the only owner this process can name. Leaving the target empty
 *   instead is what made such a request share the window's feed: the panel then
 *   drew the primary conversation's figures under a tab labelled with another
 *   one, and a wrong number looks exactly like a right one.
 *
 * Why the pair is not guessed when the window has none
 *   A panel opened before any pair settled has nothing to take an agent from.
 *   Inventing one would bind the page to a stranger; leaving the target empty
 *   keeps the shared feed, and the page's own host decides what it may draw from
 *   it rather than showing another conversation's numbers.
 */

import {
  asPermissionMode,
  type ConversationTarget,
  type PermissionMode,
} from "@haruyuki/core";

/** The conversation a page is bound to, with an optional first-bind tier. */
export interface PageTarget extends ConversationTarget {
  /** The first-bind tier the opener asked for, when it named one. */
  readonly permissionMode?: PermissionMode;
}

/**
 * Read one params member as an id.
 *
 * An empty string is an id nobody has: the engine never mints one, and treating
 * it as a name would build a target for a conversation that cannot exist.
 *
 * @param value one untrusted params member
 * @returns the id, or `null` when the member names none
 */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * The pair one page's params bind it to.
 *
 * A record naming both halves is believed as written: that is the one form which
 * can pin a conversation belonging to an agent the window is not showing. A
 * record naming only the conversation takes the window's served agent, and one
 * naming no conversation names no target at all -- the page follows the window,
 * which is the launch mode the params contract describes.
 *
 * @param params the panel's params, possibly empty
 * @param served the window's served conversation, or `null` before one settles
 * @returns the target, or `null` when the params name no conversation
 */
export function pageTargetOf(
  params: Readonly<Record<string, unknown>> | undefined,
  served: ConversationTarget | null,
): PageTarget | null {
  const conversationId = idOf(params?.["conversationId"]);

  if (conversationId === null) return null;

  const agentId = idOf(params?.["agentId"]) ?? served?.agentId ?? null;

  if (agentId === null) return null;

  const permissionMode = asPermissionMode(params?.["permissionMode"]);

  return {
    agentId,
    conversationId,
    ...(permissionMode === null ? {} : { permissionMode }),
  };
}
