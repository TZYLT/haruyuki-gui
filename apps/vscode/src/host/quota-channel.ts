/**
 * The panel's plan-quota read, answered by the extension host.
 *
 * ## Why the host asks
 *
 * The engine connection lives in the child process this host drives, and the
 * reader that turns its answer into a snapshot is the core's own: it owns the
 * target validation, the bounds, the refusal classification and the rule that a
 * withheld percentage stays withheld. This module contributes the panel route -
 * one message family, an untrusted request, and the answer the document draws.
 *
 * ## Why no binding is required
 *
 * Plan usage belongs to the connected account, not to one conversation. A context
 * document therefore reads it without naming a pair, and a panel that has not
 * bound one yet can still draw the account's windows. The memory statistics
 * beside it are the opposite case and keep their own pair rule.
 *
 * ## Why the capability never appears here
 *
 * The scripted reader builds the request body, so this file sends a capability it
 * never names: adding or renaming one must not require a shell change.
 *
 * ## Why every answer names its request
 *
 * The host answers the requests this document minted. A document that posted two
 * reads can receive them out of order, and an answer for a request it no longer
 * waits on is dropped there; naming it here is what makes that possible.
 */

import {
  createChatGPTUsageReader,
  type ChatGPTUsageReadRequest,
  type ChatGPTUsageSettled,
} from "@haruyuki/core";
import type { CommandCall, CommandReply } from "@haruyuki/core";

import {
  quotaResultMessage,
  readQuotaPanelRequest,
  type QuotaPanelAnswer,
  type QuotaResultMessage,
} from "./quota-messages.js";
import { commandCallOf, commandResultOf } from "./quota-send.js";

/** The provider store this shell reads. Never the document's choice. */
const PANEL_USAGE_TARGET = "local" as const;

/** The sentence a read that threw is answered with. */
const READ_THREW = "The plan usage read threw instead of answering.";

/** What one document's quota channel needs. */
export interface QuotaChannelDeps {
  /** Send one command to the child that hosts the engine. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** Post one message into this document. */
  readonly post: (message: QuotaResultMessage) => void;
  /** Diagnostic sink: codes only, never a reading. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One document's answerer for the quota family. */
export interface QuotaChannel {
  /**
   * Offer one inbound document message.
   *
   * @param raw the message, unvalidated
   * @returns whether the message belonged to this family
   */
  receive(raw: unknown): boolean;
  /** Stop answering. Idempotent. */
  dispose(): void;
}

/**
 * Build the quota answerer for one document.
 *
 * @param deps the command route, the poster and the log
 * @returns the channel the page link hands inbound messages to
 */
export function createQuotaChannel(deps: QuotaChannelDeps): QuotaChannel {
  const log = deps.log ?? ((): void => undefined);

  let closed = false;

  const reader = createChatGPTUsageReader({
    send: async (request) => commandResultOf(await deps.invoke(commandCallOf(request))),
  });

  /**
   * Answer one ask, unless this document is gone.
   *
   * @param requestId the id the document named
   * @param answer what the read produced
   */
  function answer(requestId: string, answer: QuotaPanelAnswer): void {
    if (closed) return;

    deps.post(quotaResultMessage(requestId, answer));
  }

  /**
   * Run one read for this document.
   *
   * Every foreseeable refusal is a value from the reader; a rejection here would
   * be a bug above it, and the document still owes its ask an answer, so a
   * pipeline code is reported instead of silence.
   *
   * @param request the decoded ask
   * @returns the answer to post
   */
  async function read(request: { readonly forceRefresh?: boolean }): Promise<QuotaPanelAnswer> {
    const body: ChatGPTUsageReadRequest = {
      target: PANEL_USAGE_TARGET,
      ...(request.forceRefresh === undefined ? {} : { forceRefresh: request.forceRefresh }),
    };

    let settled: ChatGPTUsageSettled;

    try {
      settled = await reader.read(body);
    } catch {
      return {
        ok: false,
        kind: "failure",
        failure: { code: "SEND_FAILED", message: READ_THREW },
      };
    }

    return settled.ok
      ? { ok: true, reading: settled.value }
      : { ok: false, kind: "failure", failure: settled.failure };
  }

  return {
    receive(raw: unknown): boolean {
      if (closed) return false;

      const request = readQuotaPanelRequest(raw);

      if (request === null) return false;

      const { requestId, forceRefresh } = request;

      void read(forceRefresh === undefined ? {} : { forceRefresh }).then(
        (result) => answer(requestId, result),
        () => {
          log("PANEL_QUOTA_READ_REJECTED", {});
          answer(requestId, {
            ok: false,
            kind: "failure",
            failure: { code: "SEND_FAILED", message: READ_THREW },
          });
        },
      );

      return true;
    },

    dispose(): void {
      closed = true;
    },
  };
}
