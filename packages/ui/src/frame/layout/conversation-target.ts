/**
 * Conversation identity, and where a conversation view goes.
 *
 * A conversation is named by an agent and a conversation id, never by the title
 * a list happens to show. Two agents can each own a conversation called
 * "default", and they are two conversations: a rule that matched a title, or
 * that matched only half the pair, would focus one agent's tab for the other.
 * The pair is therefore the identity, and the comparison is exact.
 *
 * The rules live here rather than in the frame host because none of them is
 * about pixels. They are decisions over a small read-only view of the dock, so
 * they can be tested against a realistic layout without a browser, and the host
 * stays a translation layer between dockview and this module.
 *
 * A request flows through four layers:
 *
 * 1. **Identity** ({@link conversationScopeOf}, {@link sameScope}). What target a
 *    set of page params names.
 * 2. **Resolution** ({@link resolveConversationTarget}). Which of three things a
 *    plain open should do: focus a view that already shows the target, open in
 *    the main group the user last used, or open in the default main group. The
 *    order matters, because "open it again" must not create a second view of a
 *    conversation the user can already see.
 * 3. **Actions** ({@link openConversation}, {@link openConversationSplit},
 *    {@link planConversationClose}, {@link applyConversationClose}). An explicit
 *    split is its own action and never consults the resolution above; closing a
 *    view closes the view only.
 * 4. **Focus constraints** ({@link planSelectionWriteBack},
 *    {@link applySelectionWriteBack}). Applying a saved layout, or writing back a
 *    layout somebody else saved, must not move the user.
 *
 * The dock is reached through {@link ConversationDockAdapter}, which declares
 * four members: reading the dock, activating a tab, adding a tab, closing a tab.
 * There is deliberately no member that could delete a conversation, and no
 * dockview type reaches this file, so the frame host can hand its own API over
 * without this module depending on a container library or its version.
 */

import type { LayoutDoc } from "@haruyuki/protocol";

import { tabsToActivate } from "./map.js";

/** The page id a conversation tab carries. */
export const CONVERSATION_PAGE_ID = "conversation";

/**
 * One agent's one conversation.
 *
 * Both halves are required and non-empty: a params set that names only one of
 * them names no target, and this module refuses to guess the other. That is what
 * keeps a list row for agent A from focusing the view agent B opened.
 */
export interface ConversationScope {
  readonly agentId: string;
  readonly conversationId: string;
}

/** @param value any value @returns it as a string-keyed record, or an empty one */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * The target a set of page params names.
 *
 * @param params a tab's params, with or without the tab's routing key
 * @returns the scope, or null when either half is missing or empty
 */
export function conversationScopeOf(params: unknown): ConversationScope | null {
  const record = asRecord(params);
  const agentId = record["agentId"];
  const conversationId = record["conversationId"];

  if (typeof agentId !== "string" || agentId === "") return null;
  if (typeof conversationId !== "string" || conversationId === "") return null;

  return { agentId, conversationId };
}

/**
 * Whether two scopes name the same target.
 *
 * `null` (a request that names no target) is never equal to anything, including
 * itself: "no target" means "cannot be matched", not "matches every tab that
 * also names none".
 *
 * @param left one scope, or none
 * @param right another scope, or none
 * @returns whether both halves are present and equal
 */
export function sameScope(
  left: ConversationScope | null,
  right: ConversationScope | null,
): boolean {
  if (left === null || right === null) return false;

  return left.agentId === right.agentId && left.conversationId === right.conversationId;
}

/** One tab as the dock shows it, in the terms this module needs. */
export interface ConversationTabView {
  readonly panelId: string;
  /** The group the tab sits in. */
  readonly groupId: string;
  /** The page the tab shows; only {@link CONVERSATION_PAGE_ID} tabs are candidates. */
  readonly pageId: string;
  readonly params: Readonly<Record<string, unknown>>;
}

/** One tab-strip group. */
export interface ConversationGroupView {
  readonly groupId: string;
  /** Whether a conversation may land here: a main-area group, not a rail. */
  readonly main: boolean;
}

/**
 * The dock as it stands, read through the adapter.
 *
 * `tabs` is in dock order, which is also the reading order a focus decision uses
 * when a scope is somehow shown more than once.
 */
export interface ConversationDockView {
  readonly groups: readonly ConversationGroupView[];
  /** Every open tab, in dock order. */
  readonly tabs: readonly ConversationTabView[];
  /**
   * The main group the user last focused, as the host remembers it.
   *
   * The host's memory outlives the group: closing the group's last tab removes
   * the group but not the remembered id, which is why the resolution below
   * re-checks the id against the open groups instead of trusting it.
   */
  readonly lastMainGroupId: string | null;
  /** The main group to fall back to; null when the dock has no main group yet. */
  readonly defaultMainGroupId: string | null;
}

/**
 * The open view of a target, if one is open.
 *
 * Three rules decide it:
 *
 * - the tab must be a conversation tab, because a panel titled with a
 *   conversation is not one until its page says so;
 * - the pair must match exactly, so one agent's "default" is not the other's;
 * - a tab that follows the window does not claim the pair it carries. The page
 *   contract says so itself: the pair on such a tab is what the shell stamped
 *   there, not the tab's identity, and the page's own `instanceKey` gives that
 *   tab the window's key rather than the conversation's. Focusing it for an
 *   explicit request would therefore focus an instance the page considers
 *   different, and would show the window's conversation rather than the one the
 *   request named.
 *
 * @param view the dock as it stands
 * @param scope the target to find
 * @returns the view that shows it, or null when no open tab does
 */
export function conversationViewOf(
  view: ConversationDockView,
  scope: ConversationScope | null,
): ConversationTabView | null {
  if (scope === null) return null;

  for (const tab of view.tabs) {
    if (tab.pageId !== CONVERSATION_PAGE_ID) continue;
    if (tab.params["followsWindow"] === true) continue;
    if (!sameScope(conversationScopeOf(tab.params), scope)) continue;

    return tab;
  }

  return null;
}

/**
 * What a plain open should do.
 *
 * Three outcomes, in the order they are tried:
 *
 * - `focus`: a view already shows the target; focus it and add nothing. The tab
 *   id and its group are both returned so the caller can assert what is in front
 *   without looking the tab up again.
 * - `open-last`: nothing shows the target, and the main group the user last used
 *   is still open. A new tab lands there, which is where the user was working.
 * - `open-default`: the main group to fall back to, or `null` when the dock has
 *   no main group at all and the caller has to create the first one.
 */
export type ConversationOpenPlan =
  | { readonly kind: "focus"; readonly panelId: string; readonly groupId: string }
  | { readonly kind: "open-last"; readonly groupId: string }
  | { readonly kind: "open-default"; readonly groupId: string | null };

/**
 * The id of an open main group.
 *
 * @param view the dock as it stands
 * @param groupId a group id, or null
 * @returns the id when it names an open main group, otherwise null
 */
function openMainGroupId(view: ConversationDockView, groupId: string | null): string | null {
  if (groupId === null) return null;

  const group = view.groups.find((candidate) => candidate.groupId === groupId);

  return group !== undefined && group.main ? group.groupId : null;
}

/**
 * Decide what a plain open of one target should do.
 *
 * This is the whole precedence rule, and it is a pure function of the dock as it
 * stands: a view that already shows the target wins over any idea about where
 * the user was, because opening a second view of something already on screen is
 * the failure the rule exists to prevent.
 *
 * @param view the dock as it stands
 * @param scope the target to open, or null for a request that names none
 * @returns the decision; `open-default` with a null group means "no main group"
 */
export function resolveConversationTarget(
  view: ConversationDockView,
  scope: ConversationScope | null,
): ConversationOpenPlan {
  const open = conversationViewOf(view, scope);

  if (open !== null) {
    return { kind: "focus", panelId: open.panelId, groupId: open.groupId };
  }

  const remembered = openMainGroupId(view, view.lastMainGroupId);

  if (remembered !== null) return { kind: "open-last", groupId: remembered };

  return { kind: "open-default", groupId: openMainGroupId(view, view.defaultMainGroupId) };
}

/** One tab to add, in the terms the dock needs to place it. */
export interface ConversationOpenRequest {
  readonly scope: ConversationScope;
  /**
   * The group the tab lands in.
   *
   * `null` means the dock has no group yet, so the tab becomes the first panel
   * and `direction` has nothing to relate to.
   */
  readonly groupId: string | null;
  /** `within` adds a tab to the group; `right` splits a second view beside it. */
  readonly direction: "within" | "right";
}

/**
 * What this module needs from the dock, and nothing else.
 *
 * The four members are the whole surface: reading the dock, activating an open
 * tab, adding a tab, closing a tab. There is no member that could delete a
 * conversation, so closing a view cannot reach the conversation entity even by
 * mistake; there is no member that reaches a dockview type, so the host can wrap
 * whatever its container library offers.
 *
 * The host supplies the dockview specifics behind `addPanel` and `setActive`
 * (which group to reference, what page params a tab carries); this module only
 * says which of them to call.
 */
export interface ConversationDockAdapter {
  /** The dock as it stands now. */
  read(): ConversationDockView;
  /** Bring an open tab, and therefore its group, to the front. */
  setActive(panelId: string): void;
  /** Open one conversation tab and return its new panel id. */
  addPanel(request: ConversationOpenRequest): string;
  /** Close one tab's view. The conversation it showed is untouched. */
  closePanel(panelId: string): void;
}

/**
 * Open a target the way a plain request does.
 *
 * The decision comes from {@link resolveConversationTarget}, so a target that is
 * already on screen is focused and nothing is added.
 *
 * @param adapter the dock
 * @param scope the target to open
 * @returns the panel id that now shows the target
 */
export function openConversation(
  adapter: ConversationDockAdapter,
  scope: ConversationScope,
): string {
  const plan = resolveConversationTarget(adapter.read(), scope);

  if (plan.kind === "focus") {
    adapter.setActive(plan.panelId);

    return plan.panelId;
  }

  return adapter.addPanel({ scope, groupId: plan.groupId, direction: "within" });
}

/**
 * Open a second view of a target beside a group.
 *
 * This is a separate action on purpose: the user asked for another view of the
 * same conversation, so it never consults {@link resolveConversationTarget} and
 * never focuses the view that already exists. It does not activate the new tab
 * either; the dock puts a newly added tab in front by itself, and a second
 * `setActive` from here would be this module moving the user.
 *
 * @param adapter the dock
 * @param scope the target to show again
 * @param referenceGroupId the group the second view splits from
 * @returns the new panel id
 */
export function openConversationSplit(
  adapter: ConversationDockAdapter,
  scope: ConversationScope,
  referenceGroupId: string,
): string {
  return adapter.addPanel({ scope, groupId: referenceGroupId, direction: "right" });
}

/**
 * The view close, and what it is not.
 *
 * A plan describes a view being closed; the conversation it showed is named here
 * only so a caller can label it as reopenable from the list. There is no field
 * and no action that removes the conversation, which is the rule stated in the
 * type rather than in a comment: closing a tab is not deleting a session.
 */
export interface ConversationClosePlan {
  readonly kind: "close-view";
  readonly panelId: string;
  /** The target the closed view showed, or null when the tab names none. */
  readonly scope: ConversationScope | null;
}

/**
 * Plan the close of one tab, if it is a conversation view.
 *
 * A tab that is not a conversation is not this module's to close: returning null
 * leaves the ordinary tab close in the host, so the host does not have to
 * special-case which pages route here.
 *
 * @param view the dock as it stands
 * @param panelId the tab the user closed
 * @returns the plan, or null when the tab shows no conversation page
 */
export function planConversationClose(
  view: ConversationDockView,
  panelId: string,
): ConversationClosePlan | null {
  const tab = view.tabs.find((candidate) => candidate.panelId === panelId);

  if (tab === undefined || tab.pageId !== CONVERSATION_PAGE_ID) return null;

  return { kind: "close-view", panelId, scope: conversationScopeOf(tab.params) };
}

/**
 * Close one view.
 *
 * Only the view: the conversation stays in the shell's list, so the list can
 * open it again through {@link openConversation}, which will find no view and
 * open one.
 *
 * @param adapter the dock, reduced to the one member this needs
 * @param plan the close from {@link planConversationClose}
 */
export function applyConversationClose(
  adapter: Pick<ConversationDockAdapter, "closePanel">,
  plan: ConversationClosePlan,
): void {
  adapter.closePanel(plan.panelId);
}

/** Why a layout is being written back to the dock. */
export type WriteBackReason =
  /** A save echo, or another writer's layout: background work. */
  | "echo"
  /** A layout the user confirmed, such as a restore offered by a banner. */
  | "confirmed";

/** What the user is looking at now. */
export interface ConversationFocus {
  /** The tab in front, or null when the dock reports no focus yet. */
  readonly panelId: string | null;
}

/** The inputs of a layout write-back. */
export interface ConversationWriteBackInput {
  /** The document being applied. */
  readonly doc: LayoutDoc;
  /** The tab the user is looking at now. */
  readonly focus: ConversationFocus;
  readonly reason: WriteBackReason;
  /**
   * Whether this frame is the dock's only writer for this document.
   *
   * A second window, or a background save echo, is not: applying its idea of the
   * selection would move a user who is working here.
   */
  readonly soleWriter: boolean;
}

/**
 * What a write-back may activate, and what it must leave alone.
 *
 * `activate` is empty in every case but one, because a write-back is a document
 * update, not a navigation. The single exception is a confirmed layout applied
 * by the dock's only writer while the user has not focused anything yet: there
 * the document's own selection is the only statement about what should be in
 * front, and nothing of the user's is displaced by applying it.
 *
 * `hold` names the tabs the write-back must not activate. It holds the tab the
 * user is looking at, which is what "do not move me" means concretely: a
 * background echo never takes the front tab away, however old the document it
 * carries is.
 */
export interface ConversationWriteBack {
  /** Tab ids to activate, in order. Empty unless the caller may move focus. */
  readonly activate: readonly string[];
  /** Tab ids the write-back must not activate: the user's own front tab. */
  readonly hold: readonly string[];
  /** Whether the caller is the dock's only writer for this document. */
  readonly solo: boolean;
}

/**
 * Plan how a layout write-back keeps the user's focus.
 *
 * The rule, in one sentence: a write-back never activates a tab while the user is
 * looking at one, and a background write (`echo`) never activates one at all.
 *
 * @param input the document, the focus, why it is being applied and who is writing
 * @returns the activation and hold sets, plus the sole-writer flag
 */
export function planSelectionWriteBack(input: ConversationWriteBackInput): ConversationWriteBack {
  const focused = input.focus.panelId;
  const hold = focused === null ? [] : [focused];
  const mayActivate = input.soleWriter && input.reason === "confirmed" && focused === null;

  return {
    activate: mayActivate ? tabsToActivate(input.doc) : [],
    hold,
    solo: input.soleWriter,
  };
}

/**
 * Apply a write-back through the one member it is allowed to use.
 *
 * The sole-writer check is repeated here rather than trusted from the plan, so a
 * caller that assembles a plan by hand - a restore path, a test, a future
 * consumer - still cannot move the user from a background write.
 *
 * @param adapter anything that can activate a tab
 * @param writeBack the plan from {@link planSelectionWriteBack}
 */
export function applySelectionWriteBack(
  adapter: Pick<ConversationDockAdapter, "setActive">,
  writeBack: ConversationWriteBack,
): void {
  if (!writeBack.solo) return;

  for (const panelId of writeBack.activate) adapter.setActive(panelId);
}
