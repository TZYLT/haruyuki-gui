/**
 * The topic index, read for the panel.
 *
 * Why the capability name lives here
 *   A capability name may appear in exactly one module, and the repository's
 *   gate refuses one anywhere in `apps/vscode` that is not listed by path. The
 *   listed modules are the ones that issue the call, so the call is issued here:
 *   the panel names a message kind, and this module is the only place that knows
 *   the engine's own name for the question. Keeping the literal in a browser
 *   context is what the rule exists to prevent.
 *
 * Why the parse also lives here, and not in the panel
 *   `parseTopicIndex` is a value in `@haruyuki/core`, and that package is a Node
 *   package: its root reaches the engine transport, which reads
 *   `import.meta.url`, and other modules reach `node:fs`. A webview is a browser
 *   context and cannot take any of that, so the mapping runs in this process and
 *   the document receives plain data. This is the same split the conversation
 *   history already makes, and for the same reason -- the panel asks, the host
 *   reads.
 *
 * Why the owning agent is supplied
 *   The `default` conversation's id is keyed per agent (`default:<agent_id>`) and
 *   is never listed, so the backend cannot resolve its owner from the id alone.
 *   A request for that conversation without `agent_id` is refused rather than
 *   resolved to some other agent's conversation -- which would hand this panel a
 *   topic index belonging to a conversation the reader is not looking at.
 */

import { parseTopicIndex, type CommandReply, type TopicBlockView } from "@haruyuki/core";
import { selectTopicBlock, type TopicIndexReading } from "@haruyuki/core/compaction";

/** One boundary the page draws a divider from. */
export interface TopicBoundary {
  /** The first message of the block that begins here. */
  readonly boundaryMessageId: string;
  /**
   * Where the marker for this block was set, before the engine rewound the cut.
   *
   * Omitted when the engine named none, so the page falls back to the cut.
   */
  readonly anchorMessageId?: string;
  /** The topic that ended, or `null` when the engine named none. */
  readonly title: string | null;
}

/** One command, as this host issues it. The pipe answers failures as values. */
export type TopicInvoker = (call: {
  readonly capability: string;
  readonly body: Record<string, unknown>;
}) => Promise<CommandReply>;

/** What one topic read produced. */
export type TopicReading =
  | { readonly ok: true; readonly boundaries: readonly TopicBoundary[] }
  | { readonly ok: false; readonly reason: string };

/** The capability this module issues, spelled once. */
const TOPIC_LIST = "topic.list";

/**
 * Hand the engine's blocks to the page, one boundary per block.
 *
 * A block's title names that block and its boundary is that block's own first
 * message; the page's grouping is what pairs each title with the boundary that
 * follows it. So this host converts the wire view and does nothing else. Pairing
 * here as well would pair twice, and every divider would be drawn one topic late
 * -- or, on an index with two blocks, not drawn at all.
 *
 * Dropping the first block was tried and is wrong for the same reason. That block
 * gets no divider because grouping has no following boundary to place one at, and
 * because a divider above the conversation's first message would announce a topic
 * whose content is the whole conversation. Both of those are the page's rules, and
 * a host that pre-applied them left the page pairing an already-paired list.
 *
 * @param blocks the engine's blocks, oldest first
 * @returns every block, in order, with its own boundary, anchor and title
 */
export function topicBoundariesOf(blocks: readonly TopicBlockView[]): readonly TopicBoundary[] {
  return blocks.map((block) => ({
    boundaryMessageId: block.boundaryMessageId,
    ...(block.anchorMessageId === null ? {} : { anchorMessageId: block.anchorMessageId }),
    title: block.title,
  }));
}

/**
 * Read one conversation's topic index.
 *
 * A refusal and an empty index are different facts and are kept apart: the first
 * is "the engine would not answer", the second is "this conversation has no
 * topics yet". Collapsing them would draw a conversation with no dividers and no
 * way to tell whether the feature had worked.
 *
 * @param invoke the command route to the core
 * @param conversationId the conversation to read
 * @param agentId the agent that owns it, for the implicit `default` conversation
 * @returns the boundaries, or the reason none could be read
 */
export async function readTopicBoundaries(
  invoke: TopicInvoker,
  conversationId: string,
  agentId: string,
): Promise<TopicReading> {
  const index = await readFullTopicIndex(invoke, conversationId, agentId);
  return index.kind === "read"
    ? { ok: true, boundaries: topicBoundariesOf(index.blocks) }
    : { ok: false, reason: index.engineText ?? "the topic read failed" };
}

export async function readTopicSelection(
  invoke: TopicInvoker,
  conversationId: string,
  agentId: string,
  number: number,
) {
  return selectTopicBlock(await readFullTopicIndex(invoke, conversationId, agentId), number);
}

async function readFullTopicIndex(
  invoke: TopicInvoker,
  conversationId: string,
  agentId: string,
): Promise<TopicIndexReading> {
  let reply: CommandReply;

  try {
    reply = await invoke({
      capability: TOPIC_LIST,
      // The body is the capability's own input shape: the conversation, and the
      // owner, which the default conversation cannot be resolved without.
      body: { conversation_id: conversationId, agent_id: agentId },
    });
  } catch (error) {
    return {
      kind: "unavailable",
      engineText: error instanceof Error ? error.message : "the topic read failed",
    };
  }

  if (!reply.ok)
    return { kind: "unavailable", engineText: reply.engineText ?? reply.detail ?? reply.code };

  if (reply.completion !== "answered") {
    return { kind: "unavailable", engineText: "the engine sent no topic index" };
  }

  try {
    const index = parseTopicIndex(reply.data);

    return { kind: "read", blocks: index.blocks };
  } catch (error) {
    // `parseTopicIndex` throws with a sentence naming the field it could not
    // read, which is more useful to a log than any rephrasing here.
    return {
      kind: "unavailable",
      engineText: error instanceof Error ? error.message : "the topic index could not be read",
    };
  }
}
