/**
 * The renderer route over the shell's topic data plane, for one marker's rebuilt
 * text: the preview, and the complete text its export control hands to the host.
 *
 * Why this route is separate from the list and the write
 *   The shared topic action already owns what a show reading is: the selector
 *   (`#n`, `n`, or a title substring), the resolution of that selector against
 *   the conversation's own write-order numbering, the assembly of the header and
 *   the span, the byte budget, and the refusal for a marker or a title it cannot
 *   address. What it cannot own is the identity of the caller. A renderer can
 *   send any object on any channel, and every pane of one window arrives over the
 *   same `event.sender`, so a request that named its own agent and conversation
 *   could read another pane's transcript. This module is that attribution: the
 *   page presents the claim its own bind issued, the claim is re-resolved through
 *   the same ledger and pane registry every other route uses, and the pair handed
 *   to the action is built from that verified claim -- never from the page.
 *
 * Why the selector is forwarded and never parsed
 *   `#3`, `3` and a title substring are the data plane's vocabulary, not this
 *   route's: the same selector is answered the same way by the command surface
 *   and by the page. The route therefore carries the string untouched, and the
 *   data plane's own refusal -- no such marker, no title match, an ambiguous
 *   title -- is the sentence the reader corrects the selector from.
 *
 * Why the reading is forwarded untouched
 *   The numbers a preview draws are the data plane's facts. `target.markerNumber`
 *   is the same write-order number a list row draws, and the byte counts are
 *   measured over the text that was built. Renumbering here would let a preview's
 *   heading disagree with the row the reader clicked, and recomputing a byte count
 *   would claim a size the assembled text does not have. The route checks that the
 *   answer is a preview reading at all, then hands the same object on.
 *
 * Why the complete text is returned and not written
 *   `completeText` is what the export control passes to the host's save callback.
 *   The renderer decides whether there is an export path at all, and the main
 *   process writes no file of its own here; a route that wrote one would be a
 *   second, invisible copy of the reader's data with no consent recorded.
 *
 * Which failure is which
 *   The classification is the one the list and write routes use, so a surface
 *   decodes all three answers with one branch table: `refused` keeps the engine's
 *   own sentence in `engineText`, `invalid-request` covers both a payload this
 *   route could not read and a selector the data plane refused before sending,
 *   `timeout` and `disconnected` name the two transport failures, `unavailable`
 *   is anything this route cannot classify, `unreadable-answer` is an answer that
 *   broke its own shape, and `transport-failed` is an action that threw.
 *
 * Why a late answer is dropped
 *   A show can outlive the claim that asked for it: the pane re-binds, the reader
 *   switches conversation, or the window reloads. The route re-resolves the claim
 *   after the action settles and answers `stale` instead of delivering the
 *   reading, so a preview can never be painted onto a conversation the reader is
 *   looking at now but that never asked for it.
 *
 * Why the capability name is not in this file
 *   A capability-shaped literal in a shell module is a wiring smell the capability
 *   gate rejects; the command layer is the one place a wire name belongs. This
 *   route therefore takes an action port instead of a command client: the wiring
 *   composes the shared topic action and passes it here. That keeps this file
 *   testable without Electron, without the client data plane and without the
 *   command layer.
 */

import type {
  TopicActionFailure,
  TopicClaim,
  TopicClaimRegistry,
  TopicIpcFailureCode,
  TopicIpcFailureReply,
  TopicIpcMain,
  TopicSenderLedger,
} from "./topic-ipc.js";

/**
 * The channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same name to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place it should finally live. A second
 * literal in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
export const TOPIC_SHOW_IPC_CHANNEL = "bridge:control.topic.show" as const;

/** Longest agent id, conversation id, claim token or selector this route accepts. */
const MAX_ID_CHARS = 512;

/* ------------------------------------------------------------------------- */
/* The action this route drives                                              */
/* ------------------------------------------------------------------------- */

/**
 * One show request, in the action's own vocabulary.
 *
 * Structurally the product request the shared topic action accepts, restated
 * rather than imported because this shell build cannot reach that module through
 * the package entry yet. The wiring passes the action's `show` straight in, so a
 * drift between the two shapes is a type error at the composition site instead of
 * a runtime surprise.
 */
export interface TopicShowActionRequest {
  /** The agent the verified claim named. */
  readonly agentId: string;
  /** The verified conversation whose write-order numbering the selector addresses. */
  readonly conversationId: string;
  /** A marker number or a title substring; the data plane resolves it. */
  readonly selector: string;
}

/** What one show call settled to: the reading, or a classified failure. */
export type TopicShowActionOutcome =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly failure: TopicActionFailure };

/** The action port this route drives. */
export interface TopicShowAction {
  readonly show: (request: TopicShowActionRequest) => Promise<TopicShowActionOutcome>;
}

/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** One decoded preview request. */
export interface TopicShowIpcRequest {
  readonly claim: TopicClaim;
  /** The conversation the selector is addressed against, as the pane sees it. */
  readonly conversationId: string;
  /** `#n`, `n`, or a title substring; carried untouched. */
  readonly selector: string;
}

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/**
 * One preview answer: the reading, or a classified failure.
 *
 * The reading is typed `unknown` for the same reason the list route types its
 * reading that way: decoding the preview into a page view belongs to the layer
 * that draws it, and re-narrowing the whole shape here would put it in two
 * places. What this route guarantees is that the answer is a preview reading at
 * all (see {@link showAnswer}).
 */
export type TopicShowIpcReply =
  { readonly ok: true; readonly reading: unknown } | TopicIpcFailureReply;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/**
 * What the route needs from the process that owns it.
 *
 * The claim, the ledger and the pane registry are the same ports the list and
 * write routes take, imported from their module so there is one claim contract
 * rather than a second spelling that could drift.
 */
export interface TopicShowIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: TopicIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: TopicClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: TopicSenderLedger;
  /** The shared topic action, composed by the wiring over its own ports. */
  readonly topic: TopicShowAction;
  /** Diagnostic sink; never receives a selector, a reading or a request body. */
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
 * The value is returned as sent: trimming a selector here would change what the
 * reader asked for, and the data plane trims for itself.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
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
 * Decode one renderer payload into a preview request.
 *
 * Pure and total: any object, including a malformed one, is either a request or
 * `null`. Unknown members are ignored rather than refused -- a page may grow a
 * field before this route knows it -- but a known member of the wrong type is a
 * caller bug and refuses the whole request. The selector's spelling is not
 * judged here: whether `#3` or `setup` addresses a marker is the data plane's
 * question, and a blank selector is not a request at all.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readTopicShowRequest(raw: unknown): TopicShowIpcRequest | null {
  if (!isRecord(raw)) return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  const conversationId = textOf(raw["conversationId"], MAX_ID_CHARS);

  if (conversationId === null) return null;

  const selector = textOf(raw["selector"], MAX_ID_CHARS);

  if (selector === null) return null;

  return { claim, conversationId, selector };
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** The pair a presented claim verified to. */
interface TopicShowBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What one presented claim verified to. */
type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: TopicShowBinding }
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
function verifyClaim(deps: TopicShowIpcDeps, sender: unknown, claim: TopicClaim): ClaimVerdict {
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
  deps: TopicShowIpcDeps,
  sender: unknown,
  claim: TopicClaim,
  binding: TopicShowBinding,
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

/** One refusal with an English detail and, when the engine wrote one, its words. */
function refusal(
  code: TopicIpcFailureCode,
  detail: string,
  engineText: string | null = null,
): TopicIpcFailureReply {
  return { ok: false, code, detail, engineText };
}

/** The engine refused a preview; its own sentence travels beside the code. */
const PREVIEW_REFUSED_TEXT = "the engine refused the topic preview";

/**
 * Map one failed outcome to this route's code.
 *
 * The action's failure codes are the shared vocabulary: the data plane's own
 * refusals (an unreadable request, a selector that addresses nothing, an
 * ambiguous title) and the engine client's classified codes. `engineText` is
 * filled only where the action's sentence is the engine's own words; a locally
 * written sentence stays in `detail`. A code this route does not classify -- an
 * engine command this build does not know, a malformed reply, a transcript that
 * could not be paged -- is still a failure the surface must not read as an empty
 * preview, so it answers `unavailable` with the action's sentence.
 *
 * @param code the action's failure code
 * @param message the action's sentence
 * @returns the refusal
 */
function mapFailure(code: string, message: string): TopicIpcFailureReply {
  switch (code) {
    case "invalid-request":
    case "no-topic-match":
    case "no-such-marker":
    case "ambiguous":
    case "stale-index":
      // The selector was well formed but addresses no readable marker; the data
      // plane's sentence is what the reader corrects the selector from.
      return refusal("invalid-request", message);
    case "refused":
    case "REJECTED":
      return refusal("refused", PREVIEW_REFUSED_TEXT, message);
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
      return refusal("unavailable", message);
  }
}

/**
 * Check that one answer is a preview reading, then hand it on.
 *
 * The reading is returned as the same object the action answered: its shape,
 * its marker number and its byte counts belong to the layer that assembled
 * them, and re-narrowing it here would be a second decode. What is checked is
 * the minimum that makes it a preview rather than another reading: the target
 * record carries the marker number the page labels `#n`, the preview text and
 * the complete text are strings, the five counts are finite numbers, and the
 * truncation flag is a boolean. `target.markerNumber` is checked for presence
 * and never recomputed, so it stays the number the list row beside it draws.
 *
 * @param value what the action answered
 * @returns the reply
 */
function showAnswer(value: unknown): TopicShowIpcReply {
  if (!isRecord(value)) {
    return refusal("unreadable-answer", "the topic answer is not a preview reading");
  }

  const target = value["target"];

  if (!isRecord(target) || !isFiniteNumber(target["markerNumber"])) {
    return refusal("unreadable-answer", "the topic preview does not name the marker it read");
  }

  if (typeof value["text"] !== "string" || typeof value["completeText"] !== "string") {
    return refusal("unreadable-answer", "the topic preview carries no text");
  }

  const counts = [
    value["bytes"],
    value["budgetBytes"],
    value["completeBytes"],
    value["messageCount"],
    value["shownMessageCount"],
  ];

  if (!counts.every(isFiniteNumber)) {
    return refusal(
      "unreadable-answer",
      "the topic preview does not state its size and message counts",
    );
  }

  if (typeof value["truncated"] !== "boolean") {
    return refusal(
      "unreadable-answer",
      "the topic preview does not state whether it was truncated",
    );
  }

  return { ok: true, reading: value };
}

/**
 * @param value the value to narrow
 * @returns `true` for a finite number
 */
function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/** The refusal when the payload is not a preview request with a claim. */
const BAD_REQUEST_TEXT = "the request is not a topic preview request with a readable claim";

/** The refusal for a sender or claim this process does not know. */
const NOT_CLAIMED_TEXT = "the topic preview presents no current pane claim";

/** The refusal for a claim that resolves to another pair. */
const CLAIM_MISMATCH_TEXT = "the claim does not name the conversation it was issued for";

/** The refusal for a page that names a conversation its claim was not issued for. */
const CONVERSATION_MISMATCH_TEXT =
  "the topic preview names a conversation the claim was not issued for";

/** The refusal for an answer that outlived its claim. */
const STALE_TEXT = "the conversation changed while the topic preview was out";

/** The refusal when the show action threw instead of answering. */
const SHOW_FAILED_TEXT = "the topic preview action failed before it could answer";

/** The preview route's handler, as a plain function over the injected ports. */
export type TopicShowRoute = (event: unknown, raw?: unknown) => Promise<TopicShowIpcReply>;

/**
 * Run one action call and map what it settled to.
 *
 * One attempt, no retry: a retried preview is a second rebuild the caller did
 * not ask for, and the data plane already answers with the engine's sentence.
 * A throwing action is a classified failure, never an exception escaping the IPC
 * handler.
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
 * The re-check runs whatever the action answered -- a reading or a refusal --
 * because both belong to the pane that asked, and the pane on screen now is not
 * necessarily that one.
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
  deps: TopicShowIpcDeps,
  sender: unknown,
  claim: TopicClaim,
  binding: TopicShowBinding,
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
 * Build the preview route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports
 * @returns the handler the show channel answers with
 */
export function createTopicShowRoute(deps: TopicShowIpcDeps): TopicShowRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readTopicShowRequest(raw);

    if (request === null) {
      log("topic.show.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("topic.show.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("topic.show.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    if (request.conversationId !== verdict.binding.conversationId) {
      log("topic.show.claim-mismatch");

      return refusal("claim-mismatch", CONVERSATION_MISMATCH_TEXT);
    }

    const reply = await attempted(
      async () => {
        const outcome = await deps.topic.show({
          agentId: verdict.binding.agentId,
          conversationId: verdict.binding.conversationId,
          selector: request.selector,
        });

        return outcome.ok
          ? showAnswer(outcome.value)
          : mapFailure(outcome.failure.code, outcome.failure.message);
      },
      refusal("transport-failed", SHOW_FAILED_TEXT),
    );

    return delivered(deps, sender, request.claim, verdict.binding, reply, "topic.show.stale");
  };
}

/**
 * Register the channel and return the unregister.
 *
 * @param deps the `ipcMain` pair and the route's own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerTopicShowIpc(deps: TopicShowIpcDeps): () => void {
  const route = createTopicShowRoute(deps);

  deps.ipc.handle(TOPIC_SHOW_IPC_CHANNEL, (event, raw) => route(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(TOPIC_SHOW_IPC_CHANNEL);
  };
}
