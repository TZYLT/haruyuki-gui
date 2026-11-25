/**
 * The panel's compaction channel: one message family, one answer per call.
 *
 * Why a channel of its own rather than the generic command path
 *   The command path's panel-leg budget is 65 seconds. The engine files all
 *   three compaction steps under its slow family, whose ceiling is 180 seconds,
 *   so a call riding that path would be answered by the host's own budget long
 *   before the engine could reply. This channel carries its own budget (185
 *   seconds: the engine ceiling plus five seconds of margin) and pairs one reply
 *   with one call id, so a page waiting for a preview is never cut off by
 *   another family's limit.
 *
 * Why the message names an operation rather than a capability
 *   A capability name may not appear in a browser context, and the panel must
 *   not learn one. The operation is the page's own vocabulary; the module that
 *   issues the calls translates it, which is why no capability literal appears
 *   in this file.
 *
 * Why a duplicate call id is dropped rather than refused
 *   "One call id, one answer" is the pairing this channel promises. Answering a
 *   duplicate would put a second reply on an id whose first answer is still
 *   coming, and a page that keys its state by call id would apply whichever
 *   arrived last. The duplicate is logged and ignored; the first request still
 *   settles exactly once.
 *
 * Why a request that fails validation still gets an answer
 *   The page cannot tell "still running" from "refused" unless it is told. When
 *   the call id is readable the refusal is posted back on it, as the
 *   `COMMAND_BAD_PAYLOAD` arm of the same reply shape; only a message whose id
 *   cannot be read is dropped to the log, because there would be nobody to
 *   answer.
 */

import type { CommandReply } from "@haruyuki/core";

import {
  cancelCompaction,
  commitCompaction,
  prepareCompaction,
  type CompactionInvoker,
} from "./compaction-commands.js";

/** The longest panel call id this channel will carry back; long ids are a bug. */
const CALL_ID_LIMIT = 128;

/**
 * How long this channel waits for one compaction answer.
 *
 * The engine's slow family is capped at 180 seconds; five seconds of margin
 * covers the child's own bookkeeping. The panel's own wait is longer than this
 * one, because the panel arms its timer before it posts while this channel arms
 * on receipt: an equal budget would always expire there first, and the `TIMEOUT`
 * below -- the more precise code -- could never reach the page. Overridable for
 * tests, never for a production caller.
 */
export const COMPACTION_REPLY_BUDGET_MS = 185_000;

/** The three steps a page may ask for. */
export type CompactionOperation = "prepare" | "commit" | "cancel";

/**
 * What a page posts to run one compaction step.
 *
 * `agentId` is required for a prepare: the engine cannot resolve the implicit
 * `default` conversation without its owner. Commit and cancel are keyed by the
 * `prepareId` handle instead, so they do not carry it.
 */
export interface CompactionInvokeMessage {
  readonly kind: "compaction.invoke";
  readonly callId: string;
  readonly operation: CompactionOperation;
  readonly conversationId: string;
  /** Required for `prepare`; ignored by `commit` and `cancel`. */
  readonly agentId?: string;
  /** Required for `commit` and `cancel`; ignored by `prepare`. */
  readonly prepareId?: string;
  /** Optional `commit` row, 1-based over the preview's own blocks. */
  readonly blockIndex?: number;
}

/** What this channel answers with, once per accepted call id. */
export interface CompactionReplyMessage {
  readonly kind: "compaction.reply";
  readonly callId: string;
  readonly reply: CommandReply;
}

/** What the channel is built from. */
export interface CompactionChannelOptions {
  /** Where the three calls go, usually `(call) => core.invoke(call)`. */
  readonly invoke: CompactionInvoker;
  /** The one field a channel answers on: the page's own `postMessage`. */
  readonly post: (message: unknown) => void;
  /** Diagnostic sink: codes only, never a command body. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
  /** Override for tests. Production uses {@link COMPACTION_REPLY_BUDGET_MS}. */
  readonly replyBudgetMs?: number;
}

/** One page's compaction route. */
export interface CompactionChannel {
  /** Answer this message when it is a compaction call, and ignore anything else. */
  receive(raw: unknown): void;
  /** How many calls are waiting for an answer right now. */
  readonly pending: number;
  /** Settle nothing and ignore anything later. Idempotent. */
  dispose(): void;
}

/** One validated request, narrowed so each branch carries its own fields. */
type ValidRequest =
  | {
      readonly ok: true;
      readonly operation: "prepare";
      readonly callId: string;
      readonly conversationId: string;
      readonly agentId: string;
    }
  | {
      readonly ok: true;
      readonly operation: "commit";
      readonly callId: string;
      readonly conversationId: string;
      readonly prepareId: string;
      readonly blockIndex?: number;
    }
  | {
      readonly ok: true;
      readonly operation: "cancel";
      readonly callId: string;
      readonly conversationId: string;
      readonly prepareId: string;
    };

/** One request that named a readable id but could not be turned into a call. */
type RefusedRequest = { readonly ok: false; readonly detail: string };

/**
 * Read one validated request out of the message's already-checked call id.
 *
 * @param callId the id the page will correlate on
 * @param raw the message, known to belong to this family
 * @returns the call, or the reason it cannot be made
 */
function readRequest(callId: string, raw: Record<string, unknown>): ValidRequest | RefusedRequest {
  const conversationId = raw["conversationId"];

  if (typeof conversationId !== "string" || conversationId === "") {
    return { ok: false, detail: "the request does not name a conversation" };
  }

  switch (raw["operation"]) {
    case "prepare": {
      const agentId = raw["agentId"];

      // Never substitute the panel's own pair or a default: the owner is what
      // makes the conversation resolvable at all.
      if (typeof agentId !== "string" || agentId === "") {
        return { ok: false, detail: "a prepare needs the agent that owns the conversation" };
      }

      return { ok: true, operation: "prepare", callId, conversationId, agentId };
    }

    case "commit": {
      const prepareId = raw["prepareId"];

      if (typeof prepareId !== "string" || prepareId === "") {
        return { ok: false, detail: "a commit needs the prepare id it lands" };
      }

      const blockIndex = raw["blockIndex"];

      if (blockIndex !== undefined && !isPositiveInteger(blockIndex)) {
        return { ok: false, detail: "the block index is not a positive integer" };
      }

      // Absent stays absent: the engine reads a missing index as "use my rate",
      // and an explicit value here would be a claim the page never made.
      return {
        ok: true,
        operation: "commit",
        callId,
        conversationId,
        prepareId,
        ...(blockIndex === undefined ? {} : { blockIndex }),
      };
    }

    case "cancel": {
      const prepareId = raw["prepareId"];

      if (typeof prepareId !== "string" || prepareId === "") {
        return { ok: false, detail: "a cancel needs the prepare id it drops" };
      }

      return { ok: true, operation: "cancel", callId, conversationId, prepareId };
    }

    default:
      return { ok: false, detail: "the operation is not prepare, commit or cancel" };
  }
}

/**
 * Build one page's compaction route.
 *
 * @param options where the three calls go and where the answer leaves
 * @returns the channel the page's link drives
 */
export function createCompactionChannel(options: CompactionChannelOptions): CompactionChannel {
  const replyBudgetMs = options.replyBudgetMs ?? COMPACTION_REPLY_BUDGET_MS;

  const pending = new Map<string, ReturnType<typeof setTimeout>>();
  let disposed = false;

  /** Post one answer, tolerating a panel that is already gone. */
  function post(message: CompactionReplyMessage): void {
    try {
      options.post(message);
    } catch {
      // A disposed panel is the normal case here: the answer is already lost,
      // and retrying would duplicate it if the failure was in the write only.
      options.log("COMPACTION_POST_FAILED", {});
    }
  }

  /** Answer one call once, whether the engine replied or the budget ran out. */
  function settle(callId: string, reply: CommandReply): void {
    const timer = pending.get(callId);

    if (timer === undefined) return;

    pending.delete(callId);
    clearTimeout(timer);

    if (disposed) return;

    post({ kind: "compaction.reply", callId, reply });
  }

  /** Refuse one readable call id, so the page is not left waiting. */
  function refuse(callId: string, detail: string): void {
    options.log("COMPACTION_REQUEST_REFUSED", { detail });
    post({
      kind: "compaction.reply",
      callId,
      reply: { ok: false, code: "COMMAND_BAD_PAYLOAD", detail },
    });
  }

  /** Run one validated request and answer it once. */
  function run(request: ValidRequest): void {
    const callId = request.callId;

    const timer = setTimeout(() => {
      options.log("COMPACTION_REPLY_TIMEOUT", { callId });
      settle(callId, {
        ok: false,
        code: "TIMEOUT",
        detail: `no compaction reply within ${String(replyBudgetMs)} ms`,
      });
    }, replyBudgetMs);

    pending.set(callId, timer);

    let answer: Promise<CommandReply>;

    try {
      answer = callFor(request);
    } catch (error) {
      // The command path answers refusals as values; a throw means the call
      // never left this process, which the closed set names
      // `COMMAND_CHANNEL_UNAVAILABLE`. The page still gets an answer instead of
      // a hung call.
      options.log("COMPACTION_CALL_FAILED", { reason: describe(error) });
      answer = Promise.resolve({
        ok: false,
        code: "COMMAND_CHANNEL_UNAVAILABLE",
        detail: "the compaction request failed before the engine answered",
      });
    }

    void answer
      .then((reply) => {
        settle(callId, reply);
      })
      .catch((error: unknown) => {
        options.log("COMPACTION_CALL_FAILED", { reason: describe(error) });
        settle(callId, {
          ok: false,
          code: "COMMAND_CHANNEL_UNAVAILABLE",
          detail: "the compaction request failed before the engine answered",
        });
      });
  }

  /** Turn one validated request into the call the issuing module owns. */
  function callFor(request: ValidRequest): Promise<CommandReply> {
    switch (request.operation) {
      case "prepare":
        return prepareCompaction(options.invoke, {
          conversationId: request.conversationId,
          agentId: request.agentId,
        });

      case "commit":
        return commitCompaction(options.invoke, {
          conversationId: request.conversationId,
          prepareId: request.prepareId,
          ...(request.blockIndex === undefined ? {} : { blockIndex: request.blockIndex }),
        });

      case "cancel":
        return cancelCompaction(options.invoke, {
          conversationId: request.conversationId,
          prepareId: request.prepareId,
        });
    }
  }

  return {
    receive(raw: unknown): void {
      if (disposed) return;

      // Not ours: the page's other families are read by their own channels.
      if (!isRecord(raw) || raw["kind"] !== "compaction.invoke") return;

      const rawId = raw["callId"];
      const callId =
        typeof rawId === "string" && rawId.length > 0 && rawId.length <= CALL_ID_LIMIT
          ? rawId
          : null;

      // An id that cannot be read has nobody to answer; the log line is the
      // record, exactly as the generic command path treats a bad id.
      if (callId === null) {
        options.log("COMPACTION_REQUEST_REFUSED", {
          detail: `the callId is missing, empty or longer than ${String(CALL_ID_LIMIT)} characters`,
        });

        return;
      }

      // Checked before validation so a malformed duplicate can never put a
      // second answer on an id whose first call is still running.
      if (pending.has(callId)) {
        options.log("COMPACTION_DUPLICATE_CALL", { callId });

        return;
      }

      const request = readRequest(callId, raw);

      if (!request.ok) {
        refuse(callId, request.detail);

        return;
      }

      run(request);
    },

    get pending(): number {
      return pending.size;
    },

    dispose(): void {
      if (disposed) return;

      disposed = true;

      for (const timer of pending.values()) {
        clearTimeout(timer);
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

/**
 * @param value a thrown value
 * @returns its message when it is an `Error`, else its rendering
 */
function describe(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
