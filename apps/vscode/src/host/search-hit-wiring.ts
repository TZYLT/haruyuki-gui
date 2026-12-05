/**
 * The one object the shell builds so a search result can open at its message.
 *
 * ## Why the composition lives here rather than in the window assembly
 *
 * The window assembly is where every panel, every channel and the engine pipe are
 * made, and it is at its file-size ceiling: four more lines of wiring there is the
 * kind of growth that gets fixed by deleting something else in a hurry. The five
 * ports this feature needs are all reads and one pointer hand-off, so they are
 * assembled in one module and handed over as a single value.
 *
 * ## Why the pointer channel is shared, not per page
 *
 * The search page holds a pointer and a conversation document consumes it, and those
 * are two different panels. A channel built per page would be two channels, and the
 * pointer would be published into the one nobody reads. The wiring therefore owns
 * the window's single channel, and every link attaches its own document to it.
 *
 * ## What the shell still supplies
 *
 * The engine home and command route (the pair a result is proved against), the
 * activation every read belongs to (what makes a late answer stale), the native
 * confirmation (the reader's decision to cross agents), and the panel open verb (the
 * one way this shell shows a conversation). None of those is derived here: each is a
 * decision this module has no business making twice.
 */

import {
  createConversationRevealChannel,
  type ConversationRevealChannel,
} from "./conversation-reveal.js";
import type { SearchHitLog, SearchHitOpenPorts } from "./search-hit-open.js";
import type { ConversationActionRuntime } from "./workspace-conversation-action-io.js";
import {
  createSearchHitReader,
  createSearchHitVerifier,
  type SearchHitReaderOptions,
} from "./search-hit-verify.js";

/** The pair a conversation page is opened for. */
export interface SearchHitConversationTarget {
  /** The agent that owns the conversation. */
  readonly agentId: string;
  /** The conversation the pointer belongs to. */
  readonly conversationId: string;
}

/** What the shell hands the wiring. */
export interface SearchHitWiringOptions {
  /** The home-fenced runtime the conversation and agent records are read through. */
  readonly workspace: ConversationActionRuntime;
  /** The home the running child serves, read at call time. */
  readonly home: () => string;
  /** One command to the child serving that home. */
  readonly invoke: SearchHitReaderOptions["invoke"];
  /** The activation every read belongs to. */
  readonly generation: () => number;
  /**
   * Ask the reader to confirm opening another agent's conversation.
   *
   * The text already names the target agent, conversation and message; this port
   * decides only how the question is shown.
   */
  readonly confirm: (text: string) => Promise<boolean>;
  /** Show one conversation in this window, through the panel host. */
  readonly openConversation: (target: SearchHitConversationTarget) => void;
  /** Diagnostic sink. */
  readonly log?: SearchHitLog;
}

/** What one wiring offers the page links and the teardown. */
export interface SearchHitWiring {
  /**
   * The window-level open ports.
   *
   * The bound pair is missing on purpose: it belongs to the document that received
   * the search request, so the page link adds it when it composes the opener.
   */
  readonly ports: Omit<SearchHitOpenPorts, "binding">;
  /** The window's single pointer channel. */
  readonly reveal: ConversationRevealChannel;
  /** Release the channel. Idempotent. */
  dispose(): void;
}

/**
 * Assemble the wiring one window uses for search-result opens.
 *
 * @param options the runtime, the command route, the activation, the dialog and the
 *   panel open verb
 * @returns the ports and the pointer channel
 */
export function createSearchHitWiring(options: SearchHitWiringOptions): SearchHitWiring {
  const reveal = createConversationRevealChannel({
    generation: options.generation,
    ...(options.log === undefined ? {} : { log: options.log }),
  });

  const ports: Omit<SearchHitOpenPorts, "binding"> = {
    generation: options.generation,
    verify: createSearchHitVerifier({
      runtime: options.workspace,
      home: options.home,
      ...(options.log === undefined ? {} : { log: options.log }),
    }),
    confirm: (question) => options.confirm(question.text),
    readPage: createSearchHitReader({
      invoke: options.invoke,
      generation: options.generation,
      ...(options.log === undefined ? {} : { log: options.log }),
    }),
    openConversation: options.openConversation,
    holdPointer: (pointer) => {
      reveal.hold(pointer);
    },
  };

  return {
    ports,
    reveal,
    dispose(): void {
      reveal.dispose();
    },
  };
}
