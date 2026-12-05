/**
 * The renderer's calls into the topic routes: the three list shapes, the one
 * write, and one marker's rebuilt text, with the pane claim that decides whose
 * topics they are.
 *
 * Why this is a module rather than a call site
 *   A page draws a mode switch, a mark form and a preview; the main process owns
 *   attribution. What sits between them is one bridge call whose channel name,
 *   payload spelling and reply classification must not be re-derived per page: a
 *   second `invoke` with a slightly different payload is the silent route failure
 *   the channel allowlist exists to prevent. This module is that one call.
 *
 * Why the claim is given once, when the transport is built
 *   A claim is issued by one pane's bind and means nothing for another pane. The
 *   host that owns the pane builds the transport with the claim it verified, so a
 *   page action cannot name an agent or a conversation of its own and the payload
 *   carries the whole scope fact. A re-bind issues a new claim and therefore a new
 *   transport; this module never re-reads a claim it was not given.
 *
 * Why the payload is spelled the way the route decodes it
 *   `mode`, `maxConversations`, `title`, `summary`, `conversationId`, `selector`
 *   and `claim` are the members the main-process routes read. Restating them in
 *   another spelling here would be a second contract; this module sends the
 *   payload the decoders accept, so a drift is a compile error at the call site
 *   instead of a refused request from the page.
 *
 * Why the selector is forwarded and never parsed
 *   `#3`, `3` and a title substring are the data plane's vocabulary, not the
 *   transport's. Whether the selector addresses a marker, a title or nothing is
 *   the route's question, and its refusal is the sentence a reader corrects the
 *   selector from.
 *
 * Why the agent-wide shape is never defaulted
 *   `all` is the one widening the page offers, and it travels only when the
 *   caller asked for it. This module does not add it and does not turn an omitted
 *   mode into it; the host policy still decides whether the fan-out is allowed.
 *
 * Why every failure is a value
 *   A rejected bridge promise is a wiring fault (the channel is not allowed, or
 *   the preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 */

/** The one member of the preload surface this module uses. */
export interface TopicBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The claim one pane's bind issued: the token and the pair it was issued for. */
export interface TopicPaneClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The three list shapes the page offers. */
export const TOPIC_TRANSPORT_MODES = ["blocks", "context", "all"] as const;

/** One shape of the topic list. */
export type TopicListMode = (typeof TOPIC_TRANSPORT_MODES)[number];

/**
 * The three channels this module invokes.
 *
 * Each string must equal the constant the main-process route declares, because
 * the preload allowlist compares exact strings. The wiring that makes the route
 * reachable adds these names to the shared channel catalogue and its allowlist;
 * until it does, the transport test pins each literal to the route's own
 * declaration so a rename on either side is caught here.
 */
export const TOPIC_TRANSPORT_CHANNELS = {
  list: "bridge:control.topic.list",
  mark: "bridge:control.topic.mark",
  show: "bridge:control.topic.show",
} as const;

/** One list request as the caller states it; the transport adds the claim. */
export interface TopicListTransportRequest {
  /** The shape to read. Required: the transport never chooses one for the page. */
  readonly mode: TopicListMode;
  /** Lower the agent-wide fan-out bound; only the `all` shape reads it. */
  readonly maxConversations?: number;
}

/** One write request as the caller states it; the transport adds the claim. */
export interface TopicMarkTransportRequest {
  /** The topic's title; the shared action collapses whitespace and bounds it. */
  readonly title: string;
  /** Optional summary; the shared action bounds it and omits an empty one. */
  readonly summary?: string;
}

/** One preview request as the caller states it; the transport adds the claim. */
export interface TopicShowTransportRequest {
  /** The conversation the selector is addressed against, as the pane sees it. */
  readonly conversationId: string;
  /** `#n`, `n`, or a title substring; the route forwards it to the data plane. */
  readonly selector: string;
  /**
   * Ask the data plane for its wider text tier.
   *
   * The single breadth parameter of a show: the budgets live in the data plane,
   * so this states which tier to use rather than how many characters to expect.
   */
  readonly full?: boolean;
}

/**
 * The failure codes the route answers with.
 *
 * Restated here rather than imported because the renderer may not value-import a
 * main-process module. The transport test asserts this table equals the route's
 * own exported table, so a code added there cannot be silently classified as
 * unreadable here.
 */
export const TOPIC_TRANSPORT_FAILURE_CODES = [
  /** The payload is not a topic request with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine refused; its sentence travels as `engineText`. */
  "refused",
  /** The action could not read anything, or answered a code the route cannot classify. */
  "unavailable",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the request on. */
  "disconnected",
  /** The answer arrived but could not be read as a reading or a receipt. */
  "unreadable-answer",
  /** The action itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the request was out; the answer is not delivered. */
  "stale",
  /** The export's target or confirmation was dismissed; nothing was written. */
  "cancelled",
  /** The export's chosen target is not a usable absolute path; nothing was written. */
  "invalid-target",
  /** The export's write or its size read-back did not hold. */
  "write-failed",
] as const;

/** One code from {@link TOPIC_TRANSPORT_FAILURE_CODES}. */
export type TopicTransportFailureCode = (typeof TOPIC_TRANSPORT_FAILURE_CODES)[number];

/** One refusal with an English detail and the engine's own words when it wrote any. */
export interface TopicTransportFailure {
  readonly ok: false;
  readonly code: TopicTransportFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/** One list answer: the reading, or a classified failure. */
export type TopicListTransportReply =
  { readonly ok: true; readonly reading: Record<string, unknown> } | TopicTransportFailure;

/** One write answer: the receipt, or a classified failure. */
export type TopicMarkTransportReply =
  { readonly ok: true; readonly receipt: Record<string, unknown> } | TopicTransportFailure;

/** One preview answer: the reading, or a classified failure. */
export type TopicShowTransportReply =
  { readonly ok: true; readonly reading: Record<string, unknown> } | TopicTransportFailure;

/** One export receipt: the file's absolute path and the bytes measured on disk. */
export interface TopicExportTransportReceipt {
  readonly path: string;
  readonly bytes: number;
  /** True when the target existed before this write and was replaced. */
  readonly overwritten: boolean;
}

/** One export answer: the receipt, or a classified failure. */
export type TopicExportTransportReply =
  { readonly ok: true; readonly receipt: TopicExportTransportReceipt } | TopicTransportFailure;

/** What the transport needs; the bridge is `null` when the preload did not load. */
export interface TopicTransportOptions {
  readonly bridge: TopicBridgeSurface | null;
  /** The claim this pane's bind issued; every payload carries it. */
  readonly claim: TopicPaneClaim;
  /** Diagnostic sink; codes only, never a title or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a host keeps for one pane. */
export interface TopicTransport {
  /** Read one list shape. Never rejects for a foreseeable failure. */
  list(request: TopicListTransportRequest): Promise<TopicListTransportReply>;
  /** Write one marker. Never rejects for a foreseeable failure. */
  mark(request: TopicMarkTransportRequest): Promise<TopicMarkTransportReply>;
  /** Rebuild one marker's text. Never rejects for a foreseeable failure. */
  show(request: TopicShowTransportRequest): Promise<TopicShowTransportReply>;
  /**
   * Write the same rebuild to a file the reader chooses.
   *
   * The payload is the preview's address and no text: the main process rebuilds
   * the span again for the verified claim and writes that assembly, so a string
   * this window holds never becomes a file's content.
   */
  export?(request: TopicShowTransportRequest): Promise<TopicExportTransportReply>;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is TopicTransportFailureCode {
  return (
    typeof value === "string" &&
    (TOPIC_TRANSPORT_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** @param code a failure code @param detail its English sentence @returns the failure */
function failure(code: TopicTransportFailureCode, detail: string): TopicTransportFailure {
  return { ok: false, code, detail, engineText: null };
}

/**
 * Read one classified refusal out of an answer.
 *
 * The members are read strictly: a code this route does not answer, a non-string
 * detail or an `engineText` that is neither text nor `null` is not a refusal this
 * surface can show, so the caller turns it into `unreadable-answer` instead.
 *
 * @param value the answer's record
 * @returns the failure, or `null` when the shape is not one
 */
function readFailure(value: Record<string, unknown>): TopicTransportFailure | null {
  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/**
 * Read one list answer.
 *
 * The reading is forwarded untouched: its shape belongs to the shared action,
 * which the renderer may not value-import, so this surface only proves it is a
 * record and lets the host decode it. The list answer's `mode` was already
 * checked against the request by the route.
 *
 * @param value what `invoke` returned
 * @returns the reply, or `null` when unreadable
 */
function readListReply(value: unknown): TopicListTransportReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = value["reading"];

    return isRecord(reading) ? { ok: true, reading } : null;
  }

  return readFailure(value);
}

/**
 * Read one write answer.
 *
 * @param value what `invoke` returned
 * @returns the reply, or `null` when unreadable
 */
function readMarkReply(value: unknown): TopicMarkTransportReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const receipt = value["receipt"];

    return isRecord(receipt) ? { ok: true, receipt } : null;
  }

  return readFailure(value);
}

/**
 * Read one preview answer.
 *
 * The reading is forwarded untouched for the same reason a list reading is: its
 * target record, its rebuilt text and its byte counts belong to the data plane,
 * and the route has already proved it is a preview. Only the reply's shape is
 * checked here.
 *
 * @param value what `invoke` returned
 * @returns the reply, or `null` when unreadable
 */
function readShowReply(value: unknown): TopicShowTransportReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = value["reading"];

    return isRecord(reading) ? { ok: true, reading } : null;
  }

  return readFailure(value);
}

/**
 * Read one export answer.
 *
 * The receipt's three facts are checked strictly: a path, a finite byte count
 * and the overwrite flag. A receipt that cannot state its bytes is not a receipt
 * a surface may report, so it becomes `unreadable-answer` instead.
 *
 * @param value the answer, untrusted
 * @returns the receipt or failure, or `null` when it is neither
 */
function readExportReply(value: unknown): TopicExportTransportReply | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (!value["ok"]) return readFailure(value);

  const receipt = value["receipt"];

  if (!isRecord(receipt)) return null;

  const path = receipt["path"];
  const bytes = receipt["bytes"];
  const overwritten = receipt["overwritten"];

  if (typeof path !== "string" || path === "") return null;
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (typeof overwritten !== "boolean") return null;

  return { ok: true, receipt: { path, bytes, overwritten } };
}

/** The sentence for a bridge that could not carry the call at all. */
const UNREACHABLE_TEXT = "the topic channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the topic answer could not be read";

/** What the bridge carried: the raw answer, or the failure that stopped it. */
type Carried =
  | { readonly kind: "raw"; readonly value: unknown }
  | { readonly kind: "failed"; readonly reply: TopicTransportFailure };

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the bridge, the pane's claim and an optional diagnostic sink
 * @returns the handle a host calls for one pane
 */
export function createTopicTransport(options: TopicTransportOptions): TopicTransport {
  const log = options.log ?? ((): void => undefined);

  /**
   * Carry one payload over the bridge, or say why it could not be carried.
   *
   * A missing bridge and a rejected `invoke` are the same wiring fact seen at
   * two moments: the preload did not load, or its guard refused the channel.
   * Neither is an engine answer, so both become `transport-failed`.
   *
   * @param channel the channel to invoke
   * @param payload the request, claim included
   * @returns the raw answer, or the classified failure
   */
  async function carry(channel: string, payload: unknown): Promise<Carried> {
    const bridge = options.bridge;

    if (bridge === null) {
      log("topic.bridge-missing");

      return { kind: "failed", reply: failure("transport-failed", UNREACHABLE_TEXT) };
    }

    try {
      return { kind: "raw", value: await bridge.invoke(channel, payload) };
    } catch {
      log("topic.invoke-rejected");

      return { kind: "failed", reply: failure("transport-failed", UNREACHABLE_TEXT) };
    }
  }

  return {
    async list(request) {
      const payload = {
        mode: request.mode,
        ...(request.maxConversations === undefined
          ? {}
          : { maxConversations: request.maxConversations }),
        claim: options.claim,
      };

      const carried = await carry(TOPIC_TRANSPORT_CHANNELS.list, payload);

      if (carried.kind === "failed") return carried.reply;

      const reply = readListReply(carried.value);

      if (reply === null) {
        log("topic.list.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },

    async mark(request) {
      const payload = {
        title: request.title,
        ...(request.summary === undefined ? {} : { summary: request.summary }),
        claim: options.claim,
      };

      const carried = await carry(TOPIC_TRANSPORT_CHANNELS.mark, payload);

      if (carried.kind === "failed") return carried.reply;

      const reply = readMarkReply(carried.value);

      if (reply === null) {
        log("topic.mark.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },

    async show(request) {
      const payload = {
        conversationId: request.conversationId,
        selector: request.selector,
        ...(request.full === true ? { full: true } : {}),
        claim: options.claim,
      };

      const carried = await carry(TOPIC_TRANSPORT_CHANNELS.show, payload);

      if (carried.kind === "failed") return carried.reply;

      const reply = readShowReply(carried.value);

      if (reply === null) {
        log("topic.show.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },

    async export(request) {
      const payload = {
        operation: "export",
        conversationId: request.conversationId,
        selector: request.selector,
        claim: options.claim,
      };

      const carried = await carry(TOPIC_TRANSPORT_CHANNELS.show, payload);

      if (carried.kind === "failed") return carried.reply;

      const reply = readExportReply(carried.value);

      if (reply === null) {
        log("topic.export.unreadable-answer");

        return failure("unreadable-answer", UNREADABLE_TEXT);
      }

      return reply;
    },
  };
}
