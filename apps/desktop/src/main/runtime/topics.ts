/**
 * One conversation's topic boundaries, read and parsed in the main process.
 *
 * Why the parse lives here
 *   `parseTopicIndex` is in `@haruyuki/core`, which is a Node package: its engine
 *   transport reaches `node:module`, so a renderer bundle that value-imports it
 *   throws while the module graph loads -- before React renders, which takes the
 *   whole window down rather than one page. The reading of a `topic_list` answer is
 *   the only value the renderer wants from that module, so the parse moves across
 *   the bridge and the renderer receives boundaries as data. This is the same
 *   division `conversation-history.ts` makes for a message page, and for the same
 *   reason.
 *
 * Why a request and not a subscribed view
 *   `topic.list` is a request/response capability, not a frame: the engine answers
 *   once and pushes nothing. A topic marker is written during a turn, so the
 *   renderer asks when a page opens and again when a turn ends -- asking on every
 *   delta would be one call per token of text the reader is already watching.
 *
 * Why the agent id is load-bearing
 *   `topic_list` takes `conversation_id` and an optional `agent_id`, and the wire
 *   accepts the pair without the agent. The engine's backend, though, resolves a
 *   *listed* conversation's owner itself while the implicit `default` conversation
 *   is keyed per agent (`default:<agent_id>`) and is never listed -- so a request
 *   naming only the conversation answers "Agent agent-local-default not found".
 *   The shell's conversation is that implicit one, which is why the id travels on
 *   every request from here rather than being left to resolution.
 *
 * Why the boundaries are narrowed before they cross
 *   The engine's answer carries a whole block per topic -- token estimates, index
 *   ranges, absorbed titles -- and a divider is drawn from two fields. Sending the
 *   rest would make the renderer narrow a payload it does not read, and would put
 *   the shape of a topic block in two places. The narrow shape is what the page's
 *   `topicBoundaries` prop already declares.
 */

import { parseTopicIndex } from "@haruyuki/core";
import { selectTopicBlock, type TopicIndexReading } from "@haruyuki/core/compaction";

import type { ConversationCommandInvoker } from "./conversation.js";
import {
  BRIDGE_CHANNEL_NAMES,
  type TopicBoundariesReply,
  type TopicBoundariesRequest,
} from "../../shared/bridge.js";

/**
 * The capability this module reads.
 *
 * Named here, in the one module that issues the call, so no other file in this
 * shell has to know it. `scripts/check-capabilities.mjs` allows exactly this file
 * to hold the literal, and still checks the name against the capability table.
 */
const TOPIC_LIST = "topic.list";

/** The refusal when the runtime was assembled without a command client. */
export const TOPICS_NO_COMMAND = "the command channel is not available" as const;

/** The refusal for a malformed IPC payload. */
export const TOPICS_BAD_REQUEST = "the topic request named no conversation" as const;

/** The slice of `ipcMain` the registrar needs, so a test can pass a fake. */
export interface TopicsIpcMain {
  handle(
    channel: string,
    listener: (event: unknown, request?: unknown) => Promise<unknown> | unknown,
  ): void;
  removeHandler(channel: string): void;
}

/** What the registrar takes. */
export interface TopicsIpcDeps {
  readonly ipc: TopicsIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: ConversationCommandInvoker | undefined;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read the two documented fields off an untrusted request.
 *
 * Both halves are required: half a conversation is not one, and completing it
 * with a default would be a second source of truth for an id the engine owns. The
 * agent half is required for the reason the module note gives -- the implicit
 * default conversation is resolved by it, not from the conversation id.
 *
 * @param raw the second IPC argument, untrusted
 * @returns the narrow request, or `null` when it is not one
 */
export function readTopicsRequest(raw: unknown): TopicBoundariesRequest | null {
  if (!isRecord(raw)) return null;

  const agentId = raw["agentId"];
  const conversationId = raw["conversationId"];

  if (!isNonEmptyString(agentId) || !isNonEmptyString(conversationId)) return null;

  return { agentId, conversationId };
}

/**
 * Ask the engine for one conversation's topic index and narrow it to boundaries.
 *
 * Every failure is a value: the reply's `error` carries the text, so the renderer
 * can show a refusal without catching anything, and "the engine refused" never
 * has to be spelled as "no topics" -- a page that drew that as an empty list
 * would say the conversation has no topic markers when nobody said so.
 *
 * @param invoke the command client, or `undefined` when none was injected
 * @param request the validated pair
 * @returns the boundaries, or a refusal carrying the reason
 */
export async function readTopicBoundaries(
  invoke: ConversationCommandInvoker | undefined,
  request: TopicBoundariesRequest,
): Promise<TopicBoundariesReply> {
  const reading = await readFullTopicIndex(invoke, request);
  if (reading.kind === "unavailable") return refused(reading.engineText ?? TOPICS_NO_COMMAND);
  return {
    boundaries: reading.blocks.map((block) => ({
      boundaryMessageId: block.boundaryMessageId,
      ...(block.anchorMessageId === null ? {} : { anchorMessageId: block.anchorMessageId }),
      title: block.title,
    })),
    error: null,
  };
}

export async function readTopicSelection(
  invoke: ConversationCommandInvoker,
  request: TopicBoundariesRequest,
  number: number,
) {
  return selectTopicBlock(await readFullTopicIndex(invoke, request), number);
}

async function readFullTopicIndex(
  invoke: ConversationCommandInvoker | undefined,
  request: TopicBoundariesRequest,
): Promise<TopicIndexReading> {
  if (invoke === undefined) return { kind: "unavailable", engineText: TOPICS_NO_COMMAND };

  let reply;

  try {
    reply = await invoke({
      capability: TOPIC_LIST,
      // The pair travels as the capability's own input fields rather than under a
      // `query` wrapper: `topic.list` declares `conversation_id` and `agent_id`
      // directly, and the parameter table is what the command layer validates
      // against.
      body: {
        conversation_id: request.conversationId,
        agent_id: request.agentId,
      },
    });
  } catch (error) {
    return { kind: "unavailable", engineText: messageOf(error, "the topic request failed") };
  }

  if (!reply.ok)
    return { kind: "unavailable", engineText: reply.engineText ?? reply.detail ?? reply.code };

  if (reply.completion !== "answered")
    return { kind: "unavailable", engineText: "the engine sent no topic index" };

  try {
    return { kind: "read", blocks: parseTopicIndex(reply.data).blocks };
  } catch (error) {
    return {
      kind: "unavailable",
      engineText: messageOf(error, "the topic index could not be read"),
    };
  }
}

/**
 * Register the topic-boundaries channel.
 *
 * Registered next to the history channel because both answer from the same
 * provider -- the command client the runtime already holds -- which exists before
 * the engine does. A request that arrives while the engine is still starting
 * therefore comes back as a refusal the page can show, not as a missing handler.
 *
 * @param deps the IPC registry and the command client
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerTopicIpc(deps: TopicsIpcDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.topicBoundaries, async (_event, raw) => {
    const request = readTopicsRequest(raw);

    if (request === null) return refused(TOPICS_BAD_REQUEST);

    return readTopicBoundaries(deps.invoke, request);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.topicBoundaries);
  };
}

/** A reply that carries no boundary and one reason. */
function refused(error: string): TopicBoundariesReply {
  return { boundaries: [], error };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}
