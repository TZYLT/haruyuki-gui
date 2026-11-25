/**
 * The topic read, answered over the page's own channel.
 *
 * Why a channel of its own
 *   The conversation channel answers about the conversation the shell settled
 *   on; a topic read names one explicitly and carries the agent that owns it, so
 *   it cannot ride on that channel's single settled pair. It is also not a
 *   session request: a `session.select` is answered by the core's own session
 *   wiring, and the topic index is a capability, which only this process may
 *   name. So it is a third small direction, and it lives beside the two that
 *   already exist rather than inside either.
 *
 * Why the answer is posted even when the read failed
 *   A page that asked and heard nothing cannot tell "still working" from "there
 *   is no engine". Both send the reader to the same blank conversation, so the
 *   difference has to be said: every branch posts, and the failure branch carries
 *   the engine's own sentence.
 */

import { readTopicBoundaries, type TopicInvoker } from "./topic-commands.js";
import type { ShellLog } from "./log.js";

/** What a page posts to read one conversation's topics. */
interface TopicReadMessage {
  readonly kind: "topic.read";
  readonly conversationId: string;
  readonly agentId: string;
}

/** What this channel answers with. */
interface TopicReadAnswer {
  readonly kind: "topic.read.result";
  readonly conversationId: string;
  readonly boundaries?: readonly {
    readonly boundaryMessageId: string;
    /** Where the marker was set, when the engine named one. */
    readonly anchorMessageId?: string;
    readonly title: string | null;
  }[];
  readonly error?: string;
}

/** What the channel is built from. */
export interface TopicChannelOptions {
  /** Where the capability's call goes. */
  readonly invoke: TopicInvoker;
  /** The three fields a channel answers on. */
  readonly post: (message: unknown) => void;
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** One page's topic route. */
export interface TopicChannel {
  /** Answer this message when it is a topic read, and ignore anything else. */
  receive(raw: unknown): void;
}

/**
 * Read a topic request out of one raw message.
 *
 * @param raw whatever the document posted
 * @returns the request, when the message is one this channel answers
 */
function readRequest(raw: unknown): TopicReadMessage | null {
  if (typeof raw !== "object" || raw === null) return null;

  const record = raw as Record<string, unknown>;

  if (record["kind"] !== "topic.read") return null;

  const conversationId = record["conversationId"];
  const agentId = record["agentId"];

  // Both are required, and neither has a fallback. The conversation is what was
  // asked about; the agent is what makes the implicit `default` conversation
  // resolvable at all. Substituting the panel's own pair would answer a question
  // nobody asked about a conversation somebody is reading.
  if (typeof conversationId !== "string" || conversationId === "") return null;
  if (typeof agentId !== "string" || agentId === "") return null;

  return { kind: "topic.read", conversationId, agentId };
}

/**
 * Build one page's topic route.
 *
 * @param options where the call goes and where the answer leaves
 * @returns the channel the page's link drives
 */
export function createTopicChannel(options: TopicChannelOptions): TopicChannel {
  return {
    receive(raw: unknown): void {
      const request = readRequest(raw);

      if (request === null) return;

      void readTopicBoundaries(options.invoke, request.conversationId, request.agentId).then(
        (reading) => {
          if (!reading.ok) {
            // Logged as well as posted: the page draws "no dividers" for the
            // same shape a successful empty index produces, so the log is the
            // only place a real failure stays visible after the fact.
            options.log("TOPIC_READ_FAILED", { reason: reading.reason });

            const failed: TopicReadAnswer = {
              kind: "topic.read.result",
              conversationId: request.conversationId,
              error: reading.reason,
            };

            options.post(failed);

            return;
          }

          const answer: TopicReadAnswer = {
            kind: "topic.read.result",
            conversationId: request.conversationId,
            boundaries: reading.boundaries,
          };

          options.post(answer);
        },
      );
    },
  };
}
