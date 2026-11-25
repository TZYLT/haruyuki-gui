/**
 * The panel's compaction sender: one page action, one correlated answer.
 *
 * Why the sender owns the message vocabulary
 *   The page never learns a capability name; it names an operation, and the host
 *   translates that into one of the engine's own calls. This module therefore
 *   only builds `compaction.invoke` messages and pairs their answers by the id
 *   it minted. A capability literal here would be a second place that decides
 *   what the panel asks the engine for, and the repository's gate forbids one
 *   outside the host module that issues the call.
 *
 * Why the answer is parsed here and not read by hand
 *   `parseCompactionPrepareReply`, `parseCompactionCommitReply` and
 *   `parseCompactionCancelReply` live in `@haruyuki/core/compaction`, a pure
 *   entry with no Node dependency, and both shells read the same wire through
 *   them. Re-reading a row or classifying a refusal here would be a second
 *   answer to "what did the engine keep", which is exactly the disagreement the
 *   shared parsers exist to prevent. A commit answer additionally names the row
 *   the request picked, so that number travels with the pending call rather than
 *   being recovered from the receipt.
 *
 * Why every ending is a value
 *   The page draws a state from what it is handed. A rejection would have to be
 *   caught at each call site, and the mechanism of the failure -- refused input,
 *   a closed panel, or no answer inside the budget -- would be lost on the way.
 *   A timeout therefore resolves the failed arm with a local classification
 *   instead of leaving the page spinning forever.
 *
 * Why a dispose does not settle what it abandons
 *   Disposal is the panel closing or the component unmounting; there is no
 *   surface left to paint, and settling would only call a callback into a torn-
 *   down tree. The pending entries and their timers are dropped, and a late
 *   reply is ignored because its call id is no longer known.
 */

import type { CommandReply } from "@haruyuki/core";
import {
  parseCompactionCancelReply,
  parseCompactionCommitReply,
  parseCompactionPrepareReply,
  type CompactionPhase,
} from "@haruyuki/core/compaction";

/**
 * How long this side waits for one compaction answer.
 *
 * Deliberately longer than the host channel's 185 s budget. This side arms its
 * timer before it posts, while the host arms on receipt, so an equal budget
 * would always expire here first and the host's own answer -- its `TIMEOUT` with
 * the more precise code, or a late engine refusal -- could never be delivered.
 * The five seconds of margin keep this budget the fallback for a port that has
 * gone silent, not the normal ending. The ordering is pinned by the tests.
 */
export const PANEL_COMPACTION_REPLY_BUDGET_MS = 190_000;

/** The conversation a prepare starts from, and the agent that owns it. */
export interface PanelCompactionTarget {
  readonly conversationId: string;
  /** The engine's id for the agent whose conversation is being compacted. */
  readonly agentId: string;
}

/** The handle a prepare returned, as commit and cancel must carry it back. */
export interface PanelCompactionPreviewTarget {
  readonly conversationId: string;
  readonly prepareId: string;
}

/** A commit target, plus the 1-based row it picked from the preview's table. */
export interface PanelCompactionCommitTarget extends PanelCompactionPreviewTarget {
  /** The row to keep; omitted asks the engine for its own rate. */
  readonly blockIndex?: number;
}

/** Page to host: one compaction step, paired by `callId`. */
export interface PanelCompactionRequest {
  readonly kind: "compaction.invoke";
  readonly callId: string;
  readonly operation: "prepare" | "commit" | "cancel";
  readonly conversationId: string;
  /** Required for `prepare`; absent for the other two. */
  readonly agentId?: string;
  /** Required for `commit` and `cancel`. */
  readonly prepareId?: string;
  /** Optional `commit` row. */
  readonly blockIndex?: number;
}

/** Host to page: the one answer for that call id. */
export interface PanelCompactionReplyMessage {
  readonly kind: "compaction.reply";
  readonly callId: string;
  readonly reply: CommandReply;
}

/** What the sender is built from. */
export interface PanelCompactionOptions {
  /** The one field a sender writes on: the panel's own `postMessage`. */
  readonly post: (message: unknown) => void;
  /**
   * The owner, when the page could not name it.
   *
   * A page that draws a conversation usually does not know which agent owns it;
   * its own call passes an empty string for exactly that reason. The shell is
   * the side that holds the resolved pair, so it answers here. `null` means this
   * side cannot say either, and the prepare is refused rather than sent without
   * an owner the engine cannot resolve.
   */
  readonly resolveAgentId?: () => string | null;
  /** Override for the wait. Production uses {@link PANEL_COMPACTION_REPLY_BUDGET_MS}. */
  readonly replyTimeoutMs?: number;
  /** Override for the id factory; tests use it to make pairing readable. */
  readonly newCallId?: () => string;
  /** Diagnostic sink: codes only, never a command body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The sender a page action calls. */
export interface PanelCompactionSender {
  /**
   * Ask the engine for a compaction preview.
   *
   * @param target the conversation and the agent that owns it
   * @returns the preview, or the failure that explains why there is none
   */
  prepare(target: PanelCompactionTarget): Promise<CompactionPhase>;
  /**
   * Land one prepared preview.
   *
   * @param target the conversation, the pending handle and the chosen row
   * @returns the receipt, or the failure that explains why there is none
   */
  commit(target: PanelCompactionCommitTarget): Promise<CompactionPhase>;
  /**
   * Drop one pending preview.
   *
   * @param target the conversation and the handle to release
   * @returns the idle phase, or the failure that explains why nothing was dropped
   */
  cancel(target: PanelCompactionPreviewTarget): Promise<CompactionPhase>;
  /**
   * Take one inbound message.
   *
   * @param raw whatever reached the window listener, unvalidated
   * @returns whether the message belonged to this family
   */
  receive(raw: unknown): boolean;
  /** How many calls are waiting for an answer right now. */
  readonly pending: number;
  /** Abandon every pending call; late replies and timers are ignored. Idempotent. */
  dispose(): void;
}

/** One call waiting for its answer. */
type PendingCall = {
  readonly timer: ReturnType<typeof setTimeout>;
  readonly resolve: (phase: CompactionPhase) => void;
  /** Read the one reply this call will accept. */
  readonly read: (reply: CommandReply) => CompactionPhase;
};

/** A local failure, shaped like the failed arm the shared parsers produce. */
function localFailure(
  commandCode:
    | "COMMAND_BAD_PAYLOAD"
    | "COMMAND_CHANNEL_UNAVAILABLE"
    | "MALFORMED_RESPONSE"
    | "SEND_FAILED"
    | "TIMEOUT",
): CompactionPhase {
  return {
    kind: "failed",
    failure: { kind: "unknown", commandCode, engineText: null },
  };
}

/**
 * Build the sender one panel document uses.
 *
 * @param options where a request leaves and how long an answer is waited for
 * @returns the sender the page's actions call
 */
export function createPanelCompaction(options: PanelCompactionOptions): PanelCompactionSender {
  const replyBudgetMs = options.replyTimeoutMs ?? PANEL_COMPACTION_REPLY_BUDGET_MS;
  const log = options.log ?? ((): void => undefined);
  const resolveAgentId = options.resolveAgentId;
  const mintCallId =
    options.newCallId ?? ((): string => `compaction-${globalThis.crypto.randomUUID()}`);

  const pending = new Map<string, PendingCall>();
  let disposed = false;

  /** Post one message into the host, tolerating a webview that is already gone. */
  function post(message: PanelCompactionRequest): boolean {
    try {
      options.post(message);

      return true;
    } catch {
      // The panel closed between the click and the write. The caller still gets
      // a value rather than a promise that can never settle.
      log("PANEL_COMPACTION_POST_FAILED", { operation: message.operation });

      return false;
    }
  }

  /** Answer one call once, whether its reply arrived or the budget ran out. */
  function settle(callId: string, phase: CompactionPhase): void {
    const call = pending.get(callId);

    if (call === undefined) return;

    pending.delete(callId);
    clearTimeout(call.timer);

    if (disposed) return;

    call.resolve(phase);
  }

  /**
   * Send one request and wait for the answer paired with its id.
   *
   * @param message the request, without its call id
   * @param read how this call's reply becomes a phase
   * @returns the phase this call ends in
   */
  function run(
    message: Omit<PanelCompactionRequest, "kind" | "callId">,
    read: (reply: CommandReply) => CompactionPhase,
  ): Promise<CompactionPhase> {
    if (disposed) return Promise.resolve(localFailure("COMMAND_CHANNEL_UNAVAILABLE"));

    return new Promise<CompactionPhase>((resolve) => {
      const callId = mintCallId();

      // Installed before the write, so a host that answers synchronously (a test
      // double, or a future in-process route) still finds the entry it pairs on.
      const timer = setTimeout(() => {
        log("PANEL_COMPACTION_REPLY_TIMEOUT", { callId });
        settle(callId, localFailure("TIMEOUT"));
      }, replyBudgetMs);

      pending.set(callId, { timer, resolve, read });

      const request: PanelCompactionRequest = { kind: "compaction.invoke", callId, ...message };

      if (!post(request)) settle(callId, localFailure("SEND_FAILED"));
    });
  }

  return {
    prepare(target: PanelCompactionTarget): Promise<CompactionPhase> {
      // Never send a prepare without its owner: the engine answers such a call
      // within a few milliseconds with "Conversation default not found", which
      // reads as an engine fault when it is a missing request field. The page
      // passes an empty string when it cannot say, so the shell's resolver is
      // asked before the request is refused.
      const owner = target.agentId === "" ? (resolveAgentId?.() ?? "") : target.agentId;

      if (target.conversationId === "" || owner === "") {
        log("PANEL_COMPACTION_BAD_REQUEST", { operation: "prepare" });

        return Promise.resolve(localFailure("COMMAND_BAD_PAYLOAD"));
      }

      return run(
        {
          operation: "prepare",
          conversationId: target.conversationId,
          agentId: owner,
        },
        parseCompactionPrepareReply,
      );
    },

    commit(target: PanelCompactionCommitTarget): Promise<CompactionPhase> {
      if (target.conversationId === "" || target.prepareId === "") {
        log("PANEL_COMPACTION_BAD_REQUEST", { operation: "commit" });

        return Promise.resolve(localFailure("COMMAND_BAD_PAYLOAD"));
      }

      if (target.blockIndex !== undefined && !isPositiveInteger(target.blockIndex)) {
        log("PANEL_COMPACTION_BAD_REQUEST", { operation: "commit" });

        return Promise.resolve(localFailure("COMMAND_BAD_PAYLOAD"));
      }

      // The row travels with the pending call: the receipt's `requestedTitle` is
      // the row this request named, so the reader must not try to recover it.
      const blockIndex = target.blockIndex;

      return run(
        {
          operation: "commit",
          conversationId: target.conversationId,
          prepareId: target.prepareId,
          ...(blockIndex === undefined ? {} : { blockIndex }),
        },
        (reply) => parseCompactionCommitReply(reply, blockIndex ?? null),
      );
    },

    cancel(target: PanelCompactionPreviewTarget): Promise<CompactionPhase> {
      if (target.conversationId === "" || target.prepareId === "") {
        log("PANEL_COMPACTION_BAD_REQUEST", { operation: "cancel" });

        return Promise.resolve(localFailure("COMMAND_BAD_PAYLOAD"));
      }

      return run(
        {
          operation: "cancel",
          conversationId: target.conversationId,
          prepareId: target.prepareId,
        },
        parseCompactionCancelReply,
      );
    },

    receive(raw: unknown): boolean {
      if (!isRecord(raw) || raw["kind"] !== "compaction.reply") return false;

      // The family is claimed even when the id is unreadable: a caller routing
      // message kinds must not hand this message to another reader.
      const callId = raw["callId"];
      const reply = raw["reply"];

      if (typeof callId !== "string" || callId === "") return true;

      const call = pending.get(callId);

      // An answer for a call that already timed out, was disposed, or was never
      // made has nobody left to answer.
      if (call === undefined) return true;

      if (!isRecord(reply) || typeof reply["ok"] !== "boolean") {
        // Not the engine's refusal: bytes arrived that do not decode into the
        // closed reply shape. Kept distinct from the host's own `REJECTED`, so a
        // reader (or a log filter) can tell a broken answer from a negative one.
        log("PANEL_COMPACTION_BAD_REPLY", { callId });
        settle(callId, localFailure("MALFORMED_RESPONSE"));

        return true;
      }

      settle(callId, call.read(reply as CommandReply));

      return true;
    },

    get pending(): number {
      return pending.size;
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      for (const call of pending.values()) {
        clearTimeout(call.timer);
      }

      pending.clear();
    },
  };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a whole number of at least one */
function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1;
}
