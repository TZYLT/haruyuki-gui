/**
 * The topic data plane as a command reads it: one marker's rebuilt span, paid for
 * by the same command layer the topic page pays with.
 *
 * ## Why the ports are built here and not in the page link
 *
 * The page link composes its ports around a panel's document: a request id, a post
 * back to one webview, a binding read from that panel's lifetime. A command has
 * none of those, and reusing the link would mean handing it a document that does
 * not exist. What the two share is the data plane itself -- the shared service that
 * resolves a selector, reads the transcript pages and the title index, and
 * assembles the span -- so this module builds the same five ports over the host's
 * own command invoker and nothing else.
 *
 * ## Why every port is real
 *
 * The four topic words need four of the five ports: the registered list
 * capability, the write, the agent-wide enumerator and the preview's two
 * readers. The write and the enumerator are imported from the page link rather
 * than written a second time, so a command and the page cannot disagree about
 * how a marker is sent or which conversations an agent-wide read covers.
 *
 * ## Why a command failure becomes a client failure here
 *
 * The shared ports speak the engine client's failure vocabulary; the command layer
 * answers its own codes for the same facts. Each command code is mapped to the
 * client code that means it, the command layer's sentence is kept as the detail,
 * and the engine's own words travel beside it untouched, so the surface above
 * prints the engine's sentence rather than a paraphrase.
 */

import {
  createTopicService,
  createTopicTitleIndexReader,
  createTopicTranscriptReader,
  type CommandCall,
  type CommandReply,
  type CommandRequest,
  type CommandResult,
  type EngineClientError,
  type TopicPorts,
  type TopicService,
} from "@haruyuki/core";

import { createConversationEnumerator, createMarkPort } from "./topic-page-link.js";

/** What this module needs from the extension host. */
export interface TopicCommandDataDeps {
  /** One command, answered by the live child. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Classify one failed command reply for the shared ports.
 *
 * @param reply the failed reply
 * @returns the client failure the data plane sees
 */
function failureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? "the command channel has no engine");
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the topic",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the topic request");
    default:
      return withText(reply.code, reply.detail ?? "the command layer refused the topic request");
  }
}

/** The failure for a command layer that accepted a request and answered nothing. */
const NO_ANSWER: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the topic command reported acceptance where an answer was owed",
};

/** The failure for a request body the shared action never builds. */
const UNREADABLE_BODY: EngineClientError = {
  code: "MALFORMED_RESPONSE",
  detail: "the topic request body is not a record",
};

/**
 * Build the data plane over the host's command invoker.
 *
 * @param deps the command route
 * @returns the service this dispatcher reads through
 */
export function createTopicCommandService(deps: TopicCommandDataDeps): TopicService {
  /**
   * The registered list capability, sent through the command envelope.
   *
   * The capability name comes from the shared action's own request, so this module
   * names no wire string.
   */
  const send: TopicPorts["send"] = async (request: CommandRequest): Promise<CommandResult> => {
    const body = isRecord(request.body) ? request.body : null;

    if (body === null) return { ok: false, error: UNREADABLE_BODY };

    const reply = await deps.invoke({ capability: request.capability, body });

    if (!reply.ok) return { ok: false, error: failureOf(reply) };

    // The command route hands back the decoded payload, which is the same value the
    // page link puts in `raw`; the data plane never decodes it a second time.
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : { ok: false, error: NO_ANSWER };
  };

  /**
   * The ports every topic word shares.
   *
   * The write port and the agent-wide enumerator are the page link's own, reused
   * rather than rebuilt: the page writes markers and fans a read out over the
   * same listing helper, and a second copy here is how a command and the page
   * would come to disagree about which conversations a reading covers.
   */
  const service = createTopicService({
    send,
    mark: createMarkPort(deps.invoke),
    listConversations: createConversationEnumerator(deps.invoke),
    readTranscriptPage: createTopicTranscriptReader(send),
    readTitleIndex: createTopicTitleIndexReader(send),
  });

  return service;
}
