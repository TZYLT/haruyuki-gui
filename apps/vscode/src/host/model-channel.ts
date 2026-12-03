/**
 * The panel's model family, answered by the extension host.
 *
 * Why the scope comes from the link and not from the request
 *   The page states a message kind and nothing else. Which agent and
 *   conversation this document is allowed to act on was resolved when the host
 *   bound the page's feed, and it is the only scope a model reading or write may
 *   carry. A request that named ids would make the host compare an unverified
 *   claim with a verified one, and the first disagreement would be a write to a
 *   conversation the reader is not looking at.
 *
 * Why the activation is read before and after every engine call
 *   A child restart changes the home or the connection generation without moving
 *   the page. A reading that was already in flight then answers about an engine
 *   that is gone, and a write started against it must not be reported as this
 *   pane's. The link's activation is the fence: read once when the request
 *   arrives, compared again before any answer is posted, and handed to the shared
 *   write as its `stillCurrent` check so the read-back never belongs to another
 *   binding either.
 *
 * Why a duplicate write is answered rather than dropped
 *   The page waits for the answer that names its request id; silence would leave
 *   its picker disabled with no reason. A second write on the same binding is
 *   refused with a sentence, and the first one's answer is the only one that
 *   carries a reading.
 */

import {
  listConversationModels,
  modelSelectionOf,
  readConversationModel,
  writeConversationModel,
  type ConversationModelResult,
} from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";
import type { ConversationTarget } from "@haruyuki/protocol";

import {
  MODEL_RESULT_KIND,
  readModelRequest,
  type ModelResult,
  type PanelModelMessage,
} from "../shared/model-messages.js";
import type { DraftActivation } from "./draft-sync.js";
import type { PanelModelSync } from "./model-sync.js";

/** What one document's model channel needs. */
export interface ModelChannelDeps {
  /** The command path this host issues engine calls on. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** The pair this document is bound to, from the link that was built for it. */
  readonly target: () => ConversationTarget | null;
  /** The home and connection generation the link belongs to, when it has a fence. */
  readonly activation?: () => DraftActivation | null;
  /** The window's one model write table, shared with every mirror. */
  readonly sync: PanelModelSync;
  /** Post one message into this document. */
  readonly post: (message: PanelModelMessage) => void;
  /** Diagnostic sink: codes and ids only, never a selection. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One document's answerer for the model family. */
export interface ModelChannel {
  /** Take one message from the page. Every other kind is ignored. */
  receive(raw: unknown): void;
  /** Stop answering. Idempotent. */
  dispose(): void;
}

/** @param thrown a value a call rejected with @returns the sentence to show */
function failureOf(thrown: unknown): ConversationModelResult<never> {
  return { ok: false, reason: thrown instanceof Error ? thrown.message : String(thrown) };
}

/** The sentence both sides use when the binding moved under a request. */
const BINDING_LOST = "This conversation is no longer bound.";

/** The sentence a page sees when the panel has not resolved a conversation yet. */
const NO_BINDING = "This panel is not bound to a conversation yet.";

/** The sentence a page sees while a mirror is already writing this binding. */
const WRITE_IN_FLIGHT = "This conversation is saving its model settings.";

/** The sentence a page sees for a selection the engine could not be asked for. */
const SELECTION_REQUIRED = "Choose a model from the catalogue.";

/** The sentence a page sees when the connection it was bound in is gone. */
const NO_CONNECTION = "This panel is not bound to the engine's current connection.";

/**
 * Build the model answerer for one document.
 *
 * @param deps the command path, the binding, the fence and the write table
 * @returns the channel the page link hands this document's messages to
 */
export function createModelChannel(deps: ModelChannelDeps): ModelChannel {
  const log = deps.log ?? ((): void => undefined);

  let closed = false;

  // The write state is published by the window's table, not by this document:
  // connecting here is what lets a mirror learn that another group is writing
  // before it offers the picker as idle. The replay covers a document opened
  // while a write is already running.
  const disconnect = deps.sync.connect({
    target: deps.target,
    post: (message) => {
      if (!closed) deps.post(message);
    },
  });

  /** Post one answer to the ask that names it, unless this document is gone. */
  function answer(requestId: string, result: ModelResult): void {
    if (closed) return;

    deps.post({ kind: MODEL_RESULT_KIND, requestId, result });
  }

  /**
   * Whether the binding that asked is still the binding this document shows.
   *
   * Read at the moment of the answer rather than remembered: the feed can resolve
   * another pair while an engine call is in flight, and that answer is not this
   * pane's. The activation half is skipped for a link that has no fence (a test
   * host, or the single-home legacy build), where the pair is the whole binding.
   *
   * @param target the pair captured when the request arrived
   * @param activation the activation captured with it, or `null` for no fence
   * @returns whether both halves are unchanged
   */
  function stillCurrent(target: ConversationTarget, activation: DraftActivation | null): boolean {
    const now = deps.target();

    if (
      now === null ||
      now.agentId !== target.agentId ||
      now.conversationId !== target.conversationId
    )
      return false;

    if (deps.activation === undefined) return true;

    const current = deps.activation();

    return (
      current !== null &&
      activation !== null &&
      current.home === activation.home &&
      current.generation === activation.generation
    );
  }

  function receive(raw: unknown): void {
    if (closed) return;

    const request = readModelRequest(raw);

    // Another family's message, or one this document cannot answer: no ask has
    // a name, so there is nothing to answer and nothing to guess at.
    if (request === null) return;

    const target = deps.target();
    const activation = deps.activation?.() ?? null;

    if (target === null) {
      answer(request.requestId, { ok: false, reason: NO_BINDING });

      return;
    }

    if (deps.activation !== undefined && activation === null) {
      answer(request.requestId, { ok: false, reason: NO_CONNECTION });

      return;
    }

    if (request.action === "read") {
      void readConversationModel(deps.invoke, target).then(
        (reply) =>
          answer(
            request.requestId,
            stillCurrent(target, activation) ? reply : { ok: false, reason: BINDING_LOST },
          ),
        (thrown: unknown) => answer(request.requestId, failureOf(thrown)),
      );

      return;
    }

    if (request.action === "list") {
      void listConversationModels(deps.invoke).then(
        (reply) =>
          answer(
            request.requestId,
            stillCurrent(target, activation) ? reply : { ok: false, reason: BINDING_LOST },
          ),
        (thrown: unknown) => answer(request.requestId, failureOf(thrown)),
      );

      return;
    }

    const selection = modelSelectionOf(request.selection);

    if (selection === null) {
      answer(request.requestId, { ok: false, reason: SELECTION_REQUIRED });

      return;
    }

    const begun = deps.sync.begin(target);

    if (begun.kind === "busy") {
      log("PANEL_MODEL_WRITE_BUSY", {
        agentId: target.agentId,
        conversationId: target.conversationId,
      });
      answer(request.requestId, { ok: false, reason: WRITE_IN_FLIGHT });

      return;
    }

    // The write is settled before the answer goes out: a mirror that hears the
    // answer first would re-read while the host still counts the write as
    // running, and its picker would refuse the refresh.
    const settle = (): void => {
      deps.sync.settle(target, begun.token);
    };

    void writeConversationModel(deps.invoke, target, selection, {
      stillCurrent: () => stillCurrent(target, activation),
    }).then(
      (reply) => {
        settle();
        answer(request.requestId, reply);
      },
      (thrown: unknown) => {
        settle();
        answer(request.requestId, failureOf(thrown));
      },
    );
  }

  return {
    receive,

    dispose(): void {
      closed = true;
      disconnect();
    },
  };
}
