/**
 * Whether an unowned `default` draft may be handed to an agent.
 *
 * Why a decision function and not an implementation
 *   Drafts written before this pair existed live on disk under the bare
 *   conversation key `default`, with no owner recorded next to them. Reading one
 *   back into a pair is only safe when the answer is unambiguous: exactly one
 *   real agent exists, and it is the agent the page is showing. With two agents
 *   the same key holds a sentence that could belong to either, and choosing one
 *   would silently move a reader's text into a conversation they did not type
 *   it into. Zero agents has nothing to attribute to at all.
 *
 *   The disk mapping belongs to the host, not to the store: the page only ever
 *   calls `readDraft(conversationId)` and `writeDraft(conversationId, text)`,
 *   and a host that scopes its own on-disk key decides what those mean. This
 *   module therefore decides nothing about files. It is the one judgement that
 *   mapping needs, written once, so the desktop and any other host cannot
 *   answer it two different ways.
 *
 * Why it lives in core rather than beside the page
 *   The desktop shell's main process applies this verdict when it answers a
 *   draft read, and the renderer package is the wrong dependency for that
 *   process: a value import of `@haruyuki/ui` pulls the page tree -- React,
 *   dockview and the page stylesheet -- into the main bundle to run one string
 *   comparison. The judgement reads no DOM, no clock and no file, so it belongs
 *   next to the draft store it speaks about, where both hosts can reach it
 *   without importing a renderer. A copy per host would be the second answer
 *   this module exists to prevent.
 *
 * Why the verdict is a word rather than a boolean
 *   `leave` covers three different reasons (not the legacy key, not one agent,
 *   not *this* agent) and a reader of a call site should not have to guess which
 *   one produced `false`. A one-word answer keeps the mapping's logs honest
 *   without carrying prose through a pure function.
 */

/**
 * The conversation key drafts were stored under before the pair existed.
 *
 * The engine's implicit conversation is named `default`; this is the string the
 * old store already used, and it must not be "improved" here or the old file
 * becomes unreachable.
 */
export const UNOWNED_DEFAULT_CONVERSATION = "default";

/** What a host should do with an unowned draft it found. */
export type LegacyDefaultDraftVerdict =
  /** Only one agent exists and it is the one asking: the draft is that agent's. */
  | "adopt"
  /** Ambiguous, empty, or about another key: leave the entry where it is. */
  | "leave";

/** The facts the judgement reads. */
export interface LegacyDefaultDraftQuestion {
  /** The conversation the page is showing. */
  readonly conversationId: string;
  /** The agent the page is showing. */
  readonly agentId: string;
  /** Every real agent the host knows about, by id. */
  readonly agents: readonly string[];
  /** The old unowned key, when a host spells it differently. */
  readonly unownedConversationId?: string;
}

/**
 * The one real agent an unowned draft could belong to, or `null`.
 *
 * `null` covers both "no agents" and "more than one": neither can attribute a
 * sentence that has no owner, and the verdict below treats them the same. The
 * rule lives here rather than at each call site because a host that already
 * knows how many agents it has would otherwise restate it -- and the two copies
 * would disagree the first time one of them changed.
 *
 * @param agentCount how many real agents the host knows about
 * @param candidate the agent the host would name, or `null` when it names none
 * @returns the candidate only when it is the sole agent, otherwise `null`
 */
export function soleLegacyDefaultDraftAgent(
  agentCount: number,
  candidate: string | null,
): string | null {
  return agentCount === 1 && candidate !== null && candidate !== "" ? candidate : null;
}

/**
 * Decide whether an unowned `default` draft belongs to the asking agent.
 *
 * Three conditions, all required: the conversation is the old unowned key, there
 * is exactly one real agent, and that agent is the one asking. Anything else is
 * `leave` -- the entry stays on disk untouched and is never copied, because a
 * copy would resurrect text the reader did not write in this conversation.
 *
 * @param question the conversation, the agent, and the host's real agent list
 * @returns `adopt` only for the exactly-one-matching-agent case
 */
export function legacyDefaultDraftVerdict(
  question: LegacyDefaultDraftQuestion,
): LegacyDefaultDraftVerdict {
  const unowned = question.unownedConversationId ?? UNOWNED_DEFAULT_CONVERSATION;

  if (question.conversationId !== unowned) return "leave";

  const sole = soleLegacyDefaultDraftAgent(question.agents.length, question.agents[0] ?? null);

  return sole !== null && sole === question.agentId ? "adopt" : "leave";
}
