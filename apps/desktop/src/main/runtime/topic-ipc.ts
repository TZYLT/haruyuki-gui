/**
 * The renderer route over the shell's topic data plane: the three list shapes,
 * the one write, and the claim that decides whose topics they are.
 *
 * Why the route is separate from the topics themselves
 *   The shared topic action owns what a topic reading is: the three list shapes,
 *   the fan-out caveats of the agent-wide one, the title and summary rules of a
 *   write, the decoding of the engine's answer, and the engine's own refusal for
 *   a hidden conversation. What it cannot own is the identity of the caller. A
 *   renderer can send any object on any channel, and every pane of one window
 *   arrives over the same `event.sender`, so a request that named its own agent
 *   and conversation could read or mark another pane's topics. This module is the
 *   attribution: the page presents the claim its own bind issued, the claim is
 *   re-resolved through the same ledger and pane registry every other route uses,
 *   and the pair handed to the action is built from that verified claim -- never
 *   from the page. No second scope rule is introduced here; the claim is the
 *   whole fact, exactly as it is for the write routes beside this one.
 *
 * Why the pair is the runtime
 *   The topic action is not a frame: it takes the agent and the conversation as
 *   flat request fields because that is what the two commands carry. The verified
 *   claim supplies both, and for the agent-wide reading it supplies the agent the
 *   fan-out enumerates; the conversation is left out there because that shape is
 *   not about one conversation. Nothing else in the request can name a scope.
 *
 * Why the answer is re-checked before it is returned
 *   A read or a write can outlive the claim that asked for it: the pane re-binds,
 *   the renderer reloads, or the reader switches conversation. The answer still
 *   exists, but it belongs to the pane that asked, not to the one on screen now.
 *   The route re-resolves the claim after the action settles and answers `stale`
 *   instead of delivering the reading or the receipt, so a late list can never be
 *   painted onto another conversation and a late refusal is not attributed to a
 *   request this pane never made.
 *
 *   A stale write is reported as stale, not as unsuccessful: the engine may have
 *   written the marker before the pane moved, so the surface must re-read the list
 *   rather than assume nothing happened.
 *
 * What the route classifies
 *   A successful action is a reading or a receipt. A failed one becomes one code:
 *   `refused` when the engine refused with its own sentence (a hidden conversation
 *   is the ordinary case), `invalid-request` for a request the action rejected
 *   before sending, `timeout` when the engine did not answer in time,
 *   `disconnected` when there was no live link, `unavailable` when the action
 *   could not read at all (every conversation of an agent-wide fan-out failed, or
 *   the engine's code is one this route does not classify),
 *   `unreadable-answer` when the answer broke its own shape, and
 *   `transport-failed` when the action threw. The engine's own words travel
 *   beside the code as `engineText` and are never parsed for control flow.
 *
 * Why the agent-wide degradation is passed through and not summarised
 *   The engine has no agent-wide topic index, so the `all` reading is a fan-out of
 *   per-conversation reads with machine-readable reasons it is not the engine's
 *   complete answer. The route forwards the reading and its reasons untouched: a
 *   surface that drew the rows without them would be claiming a separate wire the
 *   engine does not have. Nothing here fills a gap the action marked.
 *
 * Why the capability name is not in this file
 *   A capability-shaped literal in a shell module is a wiring smell the capability
 *   gate rejects; the command layer is the one place a wire name belongs. This
 *   route therefore takes an action port instead of a command client: the wiring
 *   composes the shared topic action (whose send and mark ports name the wires in
 *   the layer allowed to) and passes it here. That keeps this file testable
 *   without Electron, without the client data plane and without the command
 *   layer.
 */

/**
 * The two channels this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same names to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place they should finally live. A second
 * literal in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
export const TOPIC_LIST_IPC_CHANNEL = "bridge:control.topic.list" as const;
export const TOPIC_MARK_IPC_CHANNEL = "bridge:control.topic.mark" as const;

/** Longest agent id, conversation id or claim token this route accepts. */
const MAX_ID_CHARS = 512;

/**
 * Longest title or summary this route forwards.
 *
 * The shared action owns the real rules -- 60 characters of title, 600 of
 * summary, whitespace collapsed -- and is what turns a violation into a readable
 * refusal. The bounds here only stop a payload that could not be a topic marker
 * from travelling at all.
 */
const MAX_TITLE_CHARS = 4096;
const MAX_SUMMARY_CHARS = 8192;

/**
 * The three list shapes the page offers.
 *
 * The action re-validates the mode; the list exists here because the route
 * decodes a typed request, and an unknown mode must be a bad payload rather than
 * a value the action has to guess about.
 */
const LIST_MODES = ["blocks", "context", "all"] as const;

/** One of the three list shapes. */
export type TopicListMode = (typeof LIST_MODES)[number];

/* ------------------------------------------------------------------------- */
/* The action this route drives                                              */
/* ------------------------------------------------------------------------- */

/**
 * One list request, in the action's own vocabulary.
 *
 * Structurally the product request the shared topic action accepts, restated
 * rather than imported because this shell build cannot reach that module through
 * the package entry yet. The wiring passes the action's `list` straight in, so a
 * drift between the two shapes is a type error at the composition site instead of
 * a runtime surprise.
 */
export interface TopicListActionRequest {
  /** The agent the verified claim named. */
  readonly agentId: string;
  /** The verified conversation; absent for the agent-wide shape. */
  readonly conversationId?: string;
  /** The shape to read; the action treats it as the default when omitted. */
  readonly mode: TopicListMode;
  /** Lower the agent-wide fan-out bound for this call. */
  readonly maxConversations?: number;
}

/** One write request, in the action's own vocabulary. */
export interface TopicMarkActionRequest {
  /** The agent the verified claim named. */
  readonly agentId: string;
  /** The verified conversation the marker is written in. */
  readonly conversationId: string;
  /** The topic's title; the action collapses whitespace and bounds it. */
  readonly title: string;
  /** Optional summary; the action bounds it and omits an empty one. */
  readonly summary?: string;
}

/** One failure the action settled to. `code` is the branch key. */
export interface TopicActionFailure {
  readonly code: string;
  readonly message: string;
}

/** What one list call settled to: the reading, or a classified failure. */
export type TopicListActionOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: TopicActionFailure };

/** What one write call settled to: the receipt, or a classified failure. */
export type TopicMarkActionOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: TopicActionFailure };

/** The action port this route drives. */
export interface TopicAction {
  readonly list: (request: TopicListActionRequest) => Promise<TopicListActionOutcome>;
  readonly mark: (request: TopicMarkActionRequest) => Promise<TopicMarkActionOutcome>;
}

/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** The claim a pane presents: the token and the pair it was issued for. */
export interface TopicClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** One decoded list request. */
export interface TopicListIpcRequest {
  readonly mode: TopicListMode;
  /** Only the agent-wide shape reads it. */
  readonly maxConversations?: number;
  readonly claim: TopicClaim;
}

/** One decoded write request. */
export interface TopicMarkIpcRequest {
  readonly title: string;
  readonly summary?: string;
  readonly claim: TopicClaim;
}

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** The failure codes this route can answer with. */
export const TOPIC_IPC_FAILURE_CODES = [
  /** The payload is not a topic request with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine refused; its sentence travels as `engineText`. */
  "refused",
  /** The action could not read anything, or answered a code this route cannot classify. */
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
  /** The reader dismissed the export's target or confirmation; nothing was written. */
  "cancelled",
  /** The chosen export target is not a usable absolute path; nothing was written. */
  "invalid-target",
  /** The export's write or its size read-back did not hold. */
  "write-failed",
] as const;

/** One failure code from {@link TOPIC_IPC_FAILURE_CODES}. */
export type TopicIpcFailureCode = (typeof TOPIC_IPC_FAILURE_CODES)[number];

/** One refusal with an English detail and the engine's words when it wrote any. */
export interface TopicIpcFailureReply {
  readonly ok: false;
  readonly code: TopicIpcFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /**
   * The engine's own sentence when it wrote one, verbatim; `null` otherwise.
   * It is shown as text and never parsed for control flow.
   */
  readonly engineText: string | null;
}

/** One list answer: the reading, or a classified failure. */
export type TopicListIpcReply =
  { readonly ok: true; readonly reading: unknown } | TopicIpcFailureReply;

/** One write answer: the receipt, or a classified failure. */
export type TopicMarkIpcReply =
  { readonly ok: true; readonly receipt: unknown } | TopicIpcFailureReply;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface TopicIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender identity and document generation, read from the sender itself. */
export interface TopicSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this route needs. */
export interface TopicClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** What the route needs from the process that owns it. */
export interface TopicIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: TopicIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: TopicClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: TopicSenderLedger;
  /** The shared topic action, composed by the wiring over its own ports. */
  readonly topic: TopicAction;
  /** Diagnostic sink; never receives a title, a summary or a request body. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id here would change what the
 * caller asked for. Whitespace-only counts as absent.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * @param value the value to narrow
 * @returns `true` for one of the three list shapes
 */
function isListMode(value: unknown): value is TopicListMode {
  return typeof value === "string" && (LIST_MODES as readonly string[]).includes(value);
}

/**
 * Read the claim a request presents.
 *
 * All three members are required: a token without its pair is not a claim, and
 * the pair is what the resolved binding is compared against.
 *
 * @param value the request's `claim` field
 * @returns the claim, or `null`
 */
function readClaim(value: unknown): TopicClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/**
 * Decode one renderer payload into a list request.
 *
 * Pure and total: any object, including a malformed one, is either a request or
 * `null`. Unknown members are ignored rather than refused -- a page may grow a
 * field before this route knows it -- but a known member of the wrong type is a
 * caller bug and refuses the whole request. The mode defaults to `blocks`, the
 * shape that opens the topic page.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readTopicListRequest(raw: unknown): TopicListIpcRequest | null {
  if (!isRecord(raw)) return null;

  const mode = raw["mode"];

  if (mode !== undefined && !isListMode(mode)) return null;

  const maxConversations = raw["maxConversations"];

  if (
    maxConversations !== undefined &&
    (typeof maxConversations !== "number" || !Number.isFinite(maxConversations))
  ) {
    return null;
  }

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  return {
    mode: mode === undefined ? "blocks" : mode,
    ...(maxConversations === undefined ? {} : { maxConversations }),
    claim,
  };
}

/**
 * Decode one renderer payload into a write request.
 *
 * The title and summary are forwarded as sent: collapsing whitespace and the
 * 60/600 character rules belong to the shared action, which answers a violation
 * with a sentence the page can show. A title that is not usable text at all is a
 * caller bug and refuses the whole request here.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readTopicMarkRequest(raw: unknown): TopicMarkIpcRequest | null {
  if (!isRecord(raw)) return null;

  const title = raw["title"];

  if (typeof title !== "string" || title.trim() === "" || title.length > MAX_TITLE_CHARS) {
    return null;
  }

  const summary = raw["summary"];

  if (
    summary !== undefined &&
    (typeof summary !== "string" || summary.length > MAX_SUMMARY_CHARS)
  ) {
    return null;
  }

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  return {
    title,
    ...(summary === undefined ? {} : { summary }),
    claim,
  };
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** The pair a presented claim verified to. */
type TopicBinding = { readonly agentId: string; readonly conversationId: string };

/** What one presented claim verified to. */
type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: TopicBinding }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * Re-resolve one presented claim.
 *
 * The sender is read from the event, never from the payload: a renderer that
 * could name its own sender key could present another window's claims. A claim
 * that does not resolve is `not-claimed` (the pane must bind again); one that
 * resolves to another pair is `mismatch` (the reader may have switched panes).
 * A registry or ledger that throws is treated as a refusal here.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender, as delivered
 * @param claim the claim the page presented
 * @returns what the claim verified to
 */
function verifyClaim(deps: TopicIpcDeps, sender: unknown, claim: TopicClaim): ClaimVerdict {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return { kind: "not-claimed" };

    const binding = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    if (binding === null) return { kind: "not-claimed" };

    if (binding.agentId !== claim.agentId || binding.conversationId !== claim.conversationId) {
      return { kind: "mismatch" };
    }

    return {
      kind: "verified",
      binding: { agentId: binding.agentId, conversationId: binding.conversationId },
    };
  } catch {
    return { kind: "not-claimed" };
  }
}

/**
 * Whether the claim that asked for an answer has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without the route
 * tracking either fact itself.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to before the send
 * @returns `true` when the answer must not be delivered to the current pane
 */
function claimMoved(
  deps: TopicIpcDeps,
  sender: unknown,
  claim: TopicClaim,
  binding: TopicBinding,
): boolean {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return true;

    const current = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    return (
      current === null ||
      current.agentId !== binding.agentId ||
      current.conversationId !== binding.conversationId
    );
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------------- */
/* The answer                                                                */
/* ------------------------------------------------------------------------- */

/** One refusal with an English detail and no engine text. */
function refusal(
  code: TopicIpcFailureCode,
  detail: string,
  engineText: string | null = null,
): TopicIpcFailureReply {
  return { ok: false, code, detail, engineText };
}

/**
 * Map one failed outcome to this route's code.
 *
 * The action's failure codes are the shared vocabulary: its own refusals (`refused`
 * or the data plane's `invalid-request` / `unreadable-answer` / `unavailable`), and
 * the engine client's classified codes. `engineText` is filled only where the
 * action's sentence is the engine's own words; a timeout's sentence is measured
 * locally and stays in `detail`.
 *
 * @param code the action's failure code
 * @param message the action's sentence
 * @returns the refusal
 */
function mapFailure(code: string, message: string): TopicIpcFailureReply {
  switch (code) {
    case "invalid-request":
      return refusal("invalid-request", message);
    case "refused":
    case "REJECTED":
      return refusal("refused", "the engine refused the topic request", message);
    case "unreadable-answer":
      return refusal("unreadable-answer", message);
    case "unavailable":
      return refusal("unavailable", message);
    case "TIMEOUT":
      return refusal("timeout", message);
    case "NOT_CONNECTED":
    case "SEND_FAILED":
      return refusal("disconnected", message);
    default:
      // A code this route does not classify is still a failure the surface must
      // not read as an empty list: the action already wrote a sentence for it.
      return refusal("unavailable", message);
  }
}

/**
 * Read one list reading out of the action's answer.
 *
 * The reading is forwarded untouched: decoding rows, order and the fan-out
 * caveats belongs to the action, and re-narrowing it here would put the shape in
 * two places. The one fact checked is the shape's discriminator, because a page
 * that asked for blocks and was handed markers would draw the wrong surface.
 *
 * @param value what the action answered
 * @param mode the shape the request asked for
 * @returns the reply
 */
function listAnswer(value: unknown, mode: TopicListMode): TopicListIpcReply {
  if (!isRecord(value) || value["mode"] !== mode) {
    return refusal(
      "unreadable-answer",
      "the topic answer is not the list shape that was asked for",
    );
  }

  return { ok: true, reading: value };
}

/**
 * Read one write receipt out of the action's answer.
 *
 * The receipt is forwarded untouched, but the conversation it names is checked
 * against the verified claim: a receipt for another conversation would let a page
 * report a marker it never wrote where it shows one it did not.
 *
 * @param value what the action answered
 * @param conversationId the verified conversation
 * @returns the reply
 */
function markAnswer(value: unknown, conversationId: string): TopicMarkIpcReply {
  if (!isRecord(value)) {
    return refusal("unreadable-answer", "the topic answer is not a write receipt");
  }

  const markerId = value["markerId"];

  if (typeof markerId !== "string" || markerId === "") {
    return refusal("unreadable-answer", "the topic receipt names no marker");
  }

  if (value["conversationId"] !== conversationId) {
    return refusal("unreadable-answer", "the topic receipt names another conversation");
  }

  return { ok: true, receipt: value };
}

/* ------------------------------------------------------------------------- */
/* The routes                                                                */
/* ------------------------------------------------------------------------- */

/**
 * Build the action's list request from the verified binding.
 *
 * The pair is the one the claim verified: the page never states it. The
 * agent-wide shape leaves the conversation out -- it enumerates the agent's
 * conversations itself -- and forwards its own fan-out bound only when the page
 * lowered it.
 *
 * @param request the decoded page request
 * @param binding the verified claim
 * @returns the request the shared action receives
 */
function listRequestOf(
  request: TopicListIpcRequest,
  binding: TopicBinding,
): TopicListActionRequest {
  if (request.mode === "all") {
    return {
      agentId: binding.agentId,
      mode: "all",
      ...(request.maxConversations === undefined
        ? {}
        : { maxConversations: request.maxConversations }),
    };
  }

  return {
    agentId: binding.agentId,
    conversationId: binding.conversationId,
    mode: request.mode,
  };
}

/** The refusal when the payload is not a topic request with a claim. */
const BAD_REQUEST_TEXT = "the request is not a topic request with a readable claim";

/** The refusal for a sender or claim this process does not know. */
const NOT_CLAIMED_TEXT = "the topic request presents no current pane claim";

/** The refusal for a claim that resolves to another pair. */
const CLAIM_MISMATCH_TEXT = "the claim does not name the conversation it was issued for";

/** The refusal for an answer that outlived its claim. */
const STALE_TEXT = "the conversation changed while the topic request was out";

/** The refusal when the list action threw instead of answering. */
const LIST_FAILED_TEXT = "the topic list action failed before it could answer";

/** The refusal when the write action threw instead of answering. */
const MARK_FAILED_TEXT = "the topic write action failed before it could answer";

/** The list route's handler, as a plain function over the injected ports. */
export type TopicListRoute = (event: unknown, raw?: unknown) => Promise<TopicListIpcReply>;

/** The write route's handler, as a plain function over the injected ports. */
export type TopicMarkRoute = (event: unknown, raw?: unknown) => Promise<TopicMarkIpcReply>;

/**
 * Run one action call and map what it settled to.
 *
 * One attempt, no retry: a silent retry on a read is a second fan-out the caller
 * did not ask for, and a retried write is a second marker. A throwing action is a
 * classified failure, never an exception escaping the IPC handler.
 *
 * @param call the action call
 * @param failed the refusal a throw becomes
 * @returns the reply before the late-answer re-check
 */
async function attempted<Reply>(
  call: () => Promise<Reply>,
  failed: TopicIpcFailureReply,
): Promise<Reply | TopicIpcFailureReply> {
  try {
    return await call();
  } catch {
    return failed;
  }
}

/**
 * Finish one route: re-check the claim, then deliver or drop.
 *
 * The re-check runs whatever the action answered -- a reading, a receipt, or a
 * refusal -- because all three belong to the pane that asked, and the pane on
 * screen now is not necessarily that one.
 *
 * @param deps the host ports
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to
 * @param reply the answer to deliver
 * @param logCode the code to log if the pane moved
 * @returns the reply, or `stale`
 */
function delivered<Reply extends TopicIpcFailureReply | { readonly ok: true }>(
  deps: TopicIpcDeps,
  sender: unknown,
  claim: TopicClaim,
  binding: TopicBinding,
  reply: Reply,
  logCode: string,
): Reply | TopicIpcFailureReply {
  if (claimMoved(deps, sender, claim, binding)) {
    (deps.log ?? ((): void => undefined))(logCode);

    return refusal("stale", STALE_TEXT);
  }

  return reply;
}

/**
 * Build the list route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports
 * @returns the handler the list channel answers with
 */
export function createTopicListRoute(deps: TopicIpcDeps): TopicListRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readTopicListRequest(raw);

    if (request === null) {
      log("topic.list.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("topic.list.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("topic.list.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    const reply = await attempted(
      async () => {
        const outcome = await deps.topic.list(listRequestOf(request, verdict.binding));

        return outcome.ok
          ? listAnswer(outcome.value, request.mode)
          : mapFailure(outcome.failure.code, outcome.failure.message);
      },
      refusal("transport-failed", LIST_FAILED_TEXT),
    );

    return delivered(deps, sender, request.claim, verdict.binding, reply, "topic.list.stale");
  };
}

/**
 * Build the write route over the injected ports.
 *
 * @param deps the host ports
 * @returns the handler the mark channel answers with
 */
export function createTopicMarkRoute(deps: TopicIpcDeps): TopicMarkRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readTopicMarkRequest(raw);

    if (request === null) {
      log("topic.mark.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("topic.mark.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("topic.mark.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    const reply = await attempted(
      async () => {
        const outcome = await deps.topic.mark({
          agentId: verdict.binding.agentId,
          conversationId: verdict.binding.conversationId,
          title: request.title,
          ...(request.summary === undefined ? {} : { summary: request.summary }),
        });

        return outcome.ok
          ? markAnswer(outcome.value, verdict.binding.conversationId)
          : mapFailure(outcome.failure.code, outcome.failure.message);
      },
      refusal("transport-failed", MARK_FAILED_TEXT),
    );

    return delivered(deps, sender, request.claim, verdict.binding, reply, "topic.mark.stale");
  };
}

/**
 * Register both channels and return the unregister.
 *
 * @param deps the `ipcMain` pair and the routes' own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerTopicIpc(deps: TopicIpcDeps): () => void {
  const listRoute = createTopicListRoute(deps);
  const markRoute = createTopicMarkRoute(deps);

  deps.ipc.handle(TOPIC_LIST_IPC_CHANNEL, (event, raw) => listRoute(event, raw));
  deps.ipc.handle(TOPIC_MARK_IPC_CHANNEL, (event, raw) => markRoute(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(TOPIC_LIST_IPC_CHANNEL);
    deps.ipc.removeHandler(TOPIC_MARK_IPC_CHANNEL);
  };
}
