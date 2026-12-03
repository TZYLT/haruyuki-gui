/**
 * The three actions two documents can press at once, with one fence in front.
 *
 * Why this is a module of its own
 *   Stop, an approval answer and a compaction step are the only paths where two
 *   documents showing one conversation can ask for one workspace action. Each
 *   already has a normal holder -- `panel-chat` for the stop, `approval-answer`
 *   for the answer, `compaction-channel` for the three summarizer steps -- and
 *   none of them may issue the same command twice. The decision therefore has to
 *   sit between the page and the holder, before any command is built: refusing
 *   afterwards would already have sent it.
 *
 * Why the identity comes from the command, not from the focus
 *   An approval answer names the request it answers and the agent that asked, and
 *   a request from a subagent is answerable from a panel that is not showing it.
 *   A compaction step names the operation and, once the handle exists, the handle
 *   itself. Those are the subject of the action. Substituting "the conversation
 *   this panel happens to show" would fuse two different requests that share a
 *   tab, so the fence is handed what the message and the built command actually
 *   name.
 *
 * Why a joined document gets the same reply
 *   "One command" is only half the rule; the other half is that the second
 *   document shows what the first did. The fence is the object every document of
 *   one window shares, so the answer of the one submission is kept beside it and
 *   the document that joined reads it from there. A joined document never builds
 *   a command of its own.
 *
 * Why the compaction channel still owns its calls
 *   The channel validates, budgets and answers by call id; this module only
 *   decides whether the call it is about to build leaves the process. The channel
 *   is created here because the fence has to hand its claim to the `invoke` the
 *   channel holds, and keeping both in one place is what keeps that hand-off from
 *   drifting.
 */

import type { CommandCall, CommandReply, ConversationTarget } from "@haruyuki/core";

import { answerPanelApproval, readApprovalAnswerRequest } from "./approval-answer.js";
import { createCompactionChannel, type CompactionChannel } from "./compaction-channel.js";
import type { CompactionInvoker } from "./compaction-commands.js";
import type { DraftActivation } from "./draft-sync.js";
import type {
  WorkspaceActionFence,
  WorkspaceActionRequest,
} from "./workspace-conversation-action-fence.js";

/** What one document's link supplies to the action paths. */
export interface PageLinkActionDeps {
  /** The window's shared fence; absent in a legacy build. */
  readonly fence?: WorkspaceActionFence;
  /**
   * The activation this document belongs to, or `null` once the home it was
   * opened against is no longer the one this host serves.
   *
   * Absent is the legacy single-home build, where every document is current.
   */
  readonly activation?: () => DraftActivation | null;
  /** The conversation this document resolved, or `null` before one exists. */
  readonly target: () => ConversationTarget | null;
  /** This document's fence identity: the panel host's own instance slot. */
  readonly instanceId: string;
  /** The command route to the child. */
  readonly invoke: (call: CommandCall) => Promise<CommandReply>;
  /** Stop the running turn. Never throws. */
  readonly stop: () => void;
  /** One message to this document's own page. */
  readonly post: (message: unknown) => void;
  /** Diagnostic sink: codes only, never a command body. */
  readonly log: (code: string, detail?: Record<string, unknown>) => void;
}

/** What the link drives after this module is built. */
export interface PageLinkActions {
  /** Submit the one "stop this turn", or join the one already submitted. */
  stopTurn(): void;
  /** Submit one approval answer once, or join the answer already in flight. */
  answerApproval(raw: unknown): Promise<void>;
  /** Carry one compaction message through the fence into its channel. */
  receiveCompaction(raw: unknown): void;
  /** The channel the link disposes with the rest of its directions. */
  readonly compaction: CompactionChannel;
}

/**
 * The reply one submission produced, kept where the document that joined it can
 * read it.
 *
 * The fence is the object every document of one window shares and no other window
 * does, so keying this by the fence keeps two windows' actions apart and lets the
 * entries go with the fence. Only a flight that is still joinable needs its
 * answer remembered, hence the small bound.
 */
const submissionReplies = new WeakMap<WorkspaceActionFence, Map<string, CommandReply>>();

/** How many joined answers stay readable; older ones are superseded flights. */
const JOINED_REPLY_LIMIT = 32;

/** @param fence the shared fence @returns the answer cache that belongs to it */
function replyCache(fence: WorkspaceActionFence): Map<string, CommandReply> {
  const known = submissionReplies.get(fence);

  if (known !== undefined) return known;

  const created = new Map<string, CommandReply>();

  submissionReplies.set(fence, created);

  return created;
}

/** The identity one action has for every document that presses it. */
function actionIdentity(request: WorkspaceActionRequest): string {
  return JSON.stringify([
    request.kind,
    request.target.agentId,
    request.target.conversationId,
    request.subject ?? "",
  ]);
}

/** Keep one submission's answer, without letting the cache grow with the session. */
function rememberReply(cache: Map<string, CommandReply>, key: string, reply: CommandReply): void {
  cache.delete(key);
  cache.set(key, reply);

  if (cache.size <= JOINED_REPLY_LIMIT) return;

  const oldest = cache.keys().next();

  if (!oldest.done && oldest.value !== key) cache.delete(oldest.value);
}

/**
 * What one compaction message asks this document to do, as the fence has to see
 * it.
 *
 * `ok: false` is a refusal owed to the page before the channel reads the message:
 * refusing after the channel had built the call would already have sent the
 * command. `null` means the message cannot be keyed at all -- another family, or
 * a call the channel itself has to refuse -- and the channel keeps it with its
 * own refusal wording.
 */
type CompactionClaim =
  | { readonly ok: true; readonly callId: string; readonly request: WorkspaceActionRequest }
  | { readonly ok: false; readonly callId: string; readonly detail: string };

/**
 * The one field an operation cannot do without.
 *
 * A call that lacks it is the channel's own refusal to word -- the fence answers
 * targets, not gaps -- so the reader returns `null` for it and lets the channel
 * say why.
 *
 * @param operation the step the message names
 * @param raw the untrusted message
 * @returns the field that step requires, or `null` when the message lacks it
 */
function requiredField(
  operation: "prepare" | "commit" | "cancel",
  raw: Record<string, unknown>,
): { readonly agentId: string } | { readonly prepareId: string } | null {
  if (operation === "prepare") {
    const agentId = raw["agentId"];

    return typeof agentId === "string" && agentId !== "" ? { agentId } : null;
  }

  const prepareId = raw["prepareId"];

  return typeof prepareId === "string" && prepareId !== "" ? { prepareId } : null;
}

/**
 * Read the fence request one compaction message names.
 *
 * The target is checked against the binding this link's feed resolved, never
 * against what the message claims: a step naming another conversation is not this
 * document's to send. The steps that spend a handle carry no agent, so the
 * binding is also where the owner of that handle has to come from -- the fence
 * key must be the same in both documents pressing it.
 *
 * A feed that has not resolved a binding yet is not a binding to compare
 * against: the message's target is then the only target there is, and the
 * channel would build the call straight from it. Such a step is refused here
 * rather than handed on.
 *
 * @param raw the untrusted message
 * @param instanceId this document's fence identity
 * @param binding the conversation this link resolved, or `null` before one exists
 * @returns the claim, the refusal, or `null` when the channel owns the message
 */
function readCompactionClaim(
  raw: unknown,
  instanceId: string,
  binding: ConversationTarget | null,
): CompactionClaim | null {
  if (!isRecord(raw) || raw["kind"] !== "compaction.invoke") return null;

  const callId = raw["callId"];

  if (typeof callId !== "string" || callId === "") return null;

  const operation = raw["operation"];

  if (operation !== "prepare" && operation !== "commit" && operation !== "cancel") return null;

  const conversationId = raw["conversationId"];

  if (typeof conversationId !== "string" || conversationId === "") return null;

  // Read before the binding below, so a message missing the field its operation
  // needs keeps the channel's own wording and is still answered without a
  // command.
  const field = requiredField(operation, raw);

  if (field === null) return null;

  // No confirmed binding: this document cannot vouch for the target the message
  // names, and the channel would build the call from the message alone. The page
  // is answered here with the channel's own reply shape, so it is not left
  // waiting for an answer that must not come from the engine.
  if (binding === null) {
    return {
      ok: false,
      callId,
      detail: "the compaction step names a target this panel has not confirmed",
    };
  }

  if (conversationId !== binding.conversationId) {
    return {
      ok: false,
      callId,
      detail: "the compaction step names a conversation this panel is not showing",
    };
  }

  const target = { agentId: binding.agentId, conversationId };

  if ("agentId" in field) {
    if (field.agentId !== binding.agentId) {
      return {
        ok: false,
        callId,
        detail: "the compaction step names an agent this panel is not showing",
      };
    }

    // A prepare mints the handle the other two spend, so two presses are one
    // preview of one conversation rather than two summaries of it.
    return {
      ok: true,
      callId,
      request: { kind: "compaction", instanceId, target, subject: "prepare" },
    };
  }

  return {
    ok: true,
    callId,
    request: {
      kind: "compaction",
      instanceId,
      target,
      subject: `${operation}:${field.prepareId}`,
    },
  };
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Build one document's action paths.
 *
 * @param deps the fence, the document's identity and the routes it already has
 * @returns the three paths the link drives, plus the channel it disposes
 */
export function createPageLinkActions(deps: PageLinkActionDeps): PageLinkActions {
  /** The claim for the compaction call the channel is about to build. */
  let nextCompactionAction: WorkspaceActionRequest | null = null;

  /**
   * Whether this document still belongs to the engine home the host serves.
   *
   * The same per-link activation the draft mirror files this document's text
   * under. An absent provider is the legacy single-home build, where every
   * document is current.
   *
   * @returns whether this document's home is the served one
   */
  function documentHomeLive(): boolean {
    return deps.activation === undefined || deps.activation() !== null;
  }

  /**
   * The answer a page gets when the fence could not carry its action into this
   * engine.
   *
   * A page waiting on a call id has to be answered, or its own timer is the only
   * thing that ever speaks; this is the value that keeps the wait bounded.
   *
   * @param detail one sentence for the reader
   * @returns the failure arm the caller answers with
   */
  function unavailableAction(detail: string): CommandReply {
    return { ok: false, code: "COMMAND_CHANNEL_UNAVAILABLE", detail };
  }

  /**
   * Record a refusal that happened before any command existed.
   *
   * @param kind the action family that was refused
   */
  function logStaleAction(kind: WorkspaceActionRequest["kind"]): void {
    deps.log("PANEL_ACTION_STALE_SCOPE", { kind });
  }

  /**
   * Run one action through the shared fence, so two documents pressing it issue
   * one command and both show the same answer.
   *
   * The fence decides which press is the submission; only the claiming document's
   * `command` runs. A document that joined reads the one answer from the cache the
   * fence itself keys, which is what makes "one command" also mean "one result".
   *
   * @param fence the window's shared fence
   * @param request the action and this document's identity
   * @param command the command that leaves this process, run once per submission
   * @returns the answer this document answers its page with
   */
  async function submitOnce(
    fence: WorkspaceActionFence,
    request: WorkspaceActionRequest,
    command: () => Promise<CommandReply>,
  ): Promise<CommandReply> {
    const key = actionIdentity(request);
    const replies = replyCache(fence);
    let own: CommandReply | null = null;
    let submitted = false;

    const result = await fence.submit(request, async () => {
      submitted = true;
      own = await command();
      rememberReply(replies, key, own);

      return own.ok ? { state: "submitted" } : { state: "refused", code: own.code };
    });

    if (result.state === "stale") {
      // Nothing was submitted: either the host has no live activation to key the
      // action in, or the one it had moved before the answer came back. The direct
      // route belongs to an assembly with no fence at all -- decided before
      // `submit` is ever reached -- so a fence that cannot name an activation
      // refuses rather than sending around itself.
      logStaleAction(request.kind);

      return unavailableAction(
        submitted
          ? "the engine changed before this action was answered"
          : "the engine is not ready to carry this action",
      );
    }

    if (submitted) return own ?? unavailableAction("the action produced no answer");

    if (result.joined) {
      const shared = replies.get(key);

      return shared ?? unavailableAction("the joined action produced no answer to share");
    }

    deps.log("PANEL_ACTION_UNANSWERED", { kind: request.kind });

    return unavailableAction("the action was not submitted");
  }

  /**
   * Give one compaction call the claim the page's message stated.
   *
   * The channel turns one message into one call in the same turn `receive` runs,
   * so this cell is written and read without an await between them: it is the
   * link between the page's message, which names the operation, and the command,
   * whose call does not. A message the channel refuses without building a call
   * leaves it unread, and `receiveCompaction` clears it either way.
   *
   * @param call the call the channel built
   * @returns the engine's answer, or the one the document joined
   */
  const compactionInvoke: CompactionInvoker = (call) => {
    const request = nextCompactionAction;
    nextCompactionAction = null;

    if (request === null || deps.fence === undefined) return deps.invoke(call);

    const fence = deps.fence;

    return submitOnce(fence, request, () => deps.invoke(call));
  };

  const compaction = createCompactionChannel({
    invoke: compactionInvoke,
    post: deps.post,
    log: deps.log,
  });

  /**
   * Answer one compaction call id directly, for a refusal that never reached the
   * channel.
   *
   * The shape is the channel's own reply, so the page reads it with the one parser
   * it already uses. A panel that closed between the press and this write is the
   * ordinary case, and its answer is already lost.
   *
   * @param callId the page's own id
   * @param reply the failure arm it waits for
   */
  function answerCompaction(callId: string, reply: CommandReply): void {
    try {
      deps.post({ kind: "compaction.reply", callId, reply });
    } catch {
      deps.log("PANEL_ACTION_POST_FAILED", {});
    }
  }

  /**
   * Answer one compaction message with the fence in front of the channel.
   *
   * The channel stays the normal holder: it validates, budgets and answers the one
   * call it builds, and a document that joined is answered on its own call id with
   * the same reply. Only the step that decides whether the command leaves sits
   * here.
   *
   * @param raw the untrusted message
   */
  function receiveCompaction(raw: unknown): void {
    const fence = deps.fence;

    if (fence === undefined) {
      compaction.receive(raw);

      return;
    }

    const claim = readCompactionClaim(raw, deps.instanceId, deps.target());

    // A message the fence cannot key keeps the channel's own route and wording: a
    // malformed call is the channel's to refuse.
    if (claim === null) {
      compaction.receive(raw);

      return;
    }

    // A step naming a conversation or an agent this document is not showing is not
    // its to send; answering the call id here keeps the page from waiting for a
    // reply no channel will ever produce.
    if (!claim.ok) {
      deps.log("PANEL_ACTION_REFUSED_TARGET", { kind: "compaction" });
      answerCompaction(claim.callId, unavailableAction(claim.detail));

      return;
    }

    if (!documentHomeLive()) {
      logStaleAction("compaction");
      answerCompaction(
        claim.callId,
        unavailableAction("this document no longer belongs to the engine it asked to compact in"),
      );

      return;
    }

    nextCompactionAction = claim.request;

    try {
      compaction.receive(raw);
    } finally {
      nextCompactionAction = null;
    }
  }

  /**
   * Ask the fence for the one "stop this turn" submission.
   *
   * Fire and forget: a stop has no reply, so this path adds none. A press that
   * loses the claim starts nothing -- the one submission already stopped the
   * conversation -- and the flight ends as soon as that submission does, so the
   * next turn can be stopped again.
   */
  function stopTurn(): void {
    const fence = deps.fence;
    const target = deps.target();

    // The direct route belongs to an assembly that never had a fence; every test
    // and build written before the fence existed still takes it.
    if (fence === undefined) {
      if (!documentHomeLive()) {
        logStaleAction("stop");

        return;
      }

      deps.stop();

      return;
    }

    if (!documentHomeLive()) {
      logStaleAction("stop");

      return;
    }

    // The fence is assembled but this document has not resolved a conversation to
    // key the action by: it starts nothing rather than sending around the fence.
    if (target === null) {
      deps.log("PANEL_ACTION_UNCONFIRMED", { kind: "stop" });

      return;
    }

    void fence
      .submit({ kind: "stop", instanceId: deps.instanceId, target }, async () => {
        deps.stop();

        return { state: "submitted" };
      })
      .then((result) => {
        // A stop that lost the claim starts nothing -- the one submission already
        // stopped the conversation -- and a stale scope is not a reason to send a
        // second one.
        if (result.state === "stale") logStaleAction("stop");
      });
  }

  /**
   * The action one approval command names, or `null` when the call cannot be read
   * as one.
   *
   * The ids are carried from the command the approval module built, never
   * re-derived: the request's own agent and conversation travel with the answer,
   * so a request from a subagent is still answerable from a panel that is not
   * showing it.
   *
   * @param call the command the approval module built
   * @returns the fence request, or `null` when the call is not readable as one
   */
  function approvalActionOf(call: CommandCall): WorkspaceActionRequest | null {
    const runtime = call.runtime;
    const payload = call.body["payload"];

    if (runtime === undefined || runtime.agent_id === null || !isRecord(payload)) return null;

    const requestId = payload["request_id"];

    if (typeof requestId !== "string" || requestId === "") return null;

    return {
      kind: "approval",
      instanceId: deps.instanceId,
      target: { agentId: runtime.agent_id, conversationId: runtime.conversation_id },
      subject: requestId,
    };
  }

  /**
   * Submit this answer once, or join the answer another document already gave.
   *
   * @param fence the window's shared fence, or `undefined` in a legacy build
   * @param call the command the approval module built
   * @returns the engine's answer, or the one the document joined
   */
  function invokeApproval(
    fence: WorkspaceActionFence | undefined,
    call: CommandCall,
  ): Promise<CommandReply> {
    if (fence === undefined) return deps.invoke(call);

    const request = approvalActionOf(call);

    // A call this module cannot read is not the fence's to hold: the approval
    // module built it, so it travels the way it always did.
    if (request === null) return deps.invoke(call);

    return submitOnce(fence, request, () => deps.invoke(call));
  }

  /**
   * Answer one waiting approval request.
   *
   * The message is read first, only to tell an answer from every other message: a
   * document bound to a home the host has left must not answer anything in the
   * engine that replaced it, and a message that is not an answer has nothing to
   * refuse.
   *
   * @param raw the untrusted message
   */
  async function answerApproval(raw: unknown): Promise<void> {
    const fence = deps.fence;

    if (readApprovalAnswerRequest(raw) === null) return;

    if (!documentHomeLive()) {
      logStaleAction("approval");

      return;
    }

    await answerPanelApproval(
      { invoke: (call) => invokeApproval(fence, call), log: deps.log },
      raw,
    );
  }

  return { stopTurn, answerApproval, receiveCompaction, compaction };
}
