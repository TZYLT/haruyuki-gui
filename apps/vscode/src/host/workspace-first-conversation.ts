/**
 * The first-run entry: adopt the current agent and resolve the conversation a
 * new chat writes into.
 *
 * Why one owner
 *   "New conversation" is one visible action but two facts: which agent is
 *   current, and which conversation of that agent is empty. A surface that
 *   answered either itself would answer it a second way. This module is the one
 *   entry: it asks the agent selection that already owns the current scope, asks
 *   the engine through the workspace runtime, and answers with the stamped target
 *   the existing new-conversation command opens.
 *
 * Why the agent is never chosen here
 *   The selection is the only place a current agent is decided; this module reads
 *   its snapshot and re-reads its stamp after every await, never lists agents
 *   itself and never falls back to the first row. A scope that moved is a
 *   refusal, not a quiet retarget. A home with no agent settles as
 *   `needs-setup`: creating an agent, connecting its provider and recording its
 *   starting tier belong to the settings page.
 *
 * Why the conversation is created here
 *   The create answer is the only place a real conversation id comes from, and it
 *   is the caller that issues the call. This module reads the real id out of the
 *   answer and stamps it with {@link createdTarget} -- the connection read *after*
 *   the answer. The command then opens the one Composer for that target; no
 *   second runtime or conversation is started here.
 *
 * Why an existing empty conversation is reused
 *   The engine has no "this call created it" flag, so creating on every click
 *   leaves one empty conversation per click. The newest visible conversation of
 *   the agent whose one-message probe is empty is adopted instead.
 *   `context_message_count` narrows the list but is not the judge; the empty
 *   message page is the only evidence this module trusts. A create whose answer
 *   was lost is reported unconfirmed, and the next attempt adopts the row that
 *   create may have left, so a retry never creates a second one.
 *
 * Why the association is kept, and never trusted blind
 *   In-flight calls are shared, and a settled target is remembered per agent. A
 *   remembered target is not an answer by itself: a repeat click first reads the
 *   record back (still visible, not hidden, same agent) and then asks the
 *   authoritative message page whether it is still empty. Only both answers
 *   repeat the same target. A record that is gone or hidden is reconciled like a
 *   new request; a record that grew a message is replaced by a new conversation
 *   id. The current agent is never changed, and the Composer is not involved.
 *
 * What this module does not do
 *   It binds no runtime, writes no permission field and sends no message. The
 *   Composer's bind path owns the created agent's safe tier and its read-back,
 *   and its send path owns the first sentence. It also does not start, stop or
 *   reconnect a child: an unreachable connection is reported with a `reconnect`
 *   recovery, and the connection owner acts on it.
 */

import {
  CONVERSATION_ACTION_CAPABILITIES,
  listedConversations,
  type CommandReply,
} from "@haruyuki/core";

import { CONVERSATION_LIST, MESSAGE_LIST } from "./conversation-commands.js";
import {
  conversationTarget,
  createdTarget,
  type ConversationActionRuntime,
  type ScopedConversationTarget,
} from "./workspace-conversation-actions.js";
import { BUILT_IN_CONVERSATION_ID, isCurrent } from "./workspace-conversation-action-io.js";
import type { WorkspaceAgentSelection } from "./workspace-agent-selection.js";

/** The capability that creates a conversation for one agent. */
const CREATE_CONVERSATION = CONVERSATION_ACTION_CAPABILITIES.create;

/** How many recent conversations one reuse scan asks for; no cursor is sent. */
const LISTED_CONVERSATIONS = 50;

/** The page size of the emptiness probe: one row answers the whole question. */
const EMPTY_PROBE_LIMIT = 1;

/**
 * One resolved conversation, stamped with the connection that produced it.
 *
 * The command that opens the Composer reads `agentId` and `conversationId`; the
 * `target` is the same pair with the home and generation it was read under, for
 * a caller that must check it again before writing.
 */
export interface FirstConversationTarget {
  /** The engine's id for the agent whose conversation is shown. */
  readonly agentId: string;
  /** The engine's id for the conversation to write into. */
  readonly conversationId: string;
  /** Whether an existing empty conversation was adopted instead of created. */
  readonly reused: boolean;
  /** The pair with the scope it was read under. */
  readonly target: ScopedConversationTarget;
}

/**
 * The next action a surface offers for a result that is not `ready`.
 *
 * A code, not a sentence: the surface translates it. `open-settings` is not an
 * arm here because `needs-setup` already names the settings hand-off; the
 * recoverable failures below are retried through this same entry.
 */
export type FirstConversationRecovery = "retry" | "reconnect" | "reselect";

/** Why the entry could not name a conversation. */
export type FirstConversationFailureCode =
  /** The agent listing answered and could not be read. */
  | "AGENT_LIST_FAILED"
  /** The chosen agent is no longer in the listing: pick another. */
  | "AGENT_LOST"
  /** The engine connection is not up; nothing can be asked. */
  | "NOT_CONNECTED"
  /** The selected agent or its scope generation moved while this entry worked. */
  | "SCOPE_MOVED"
  /** The connection generation moved after the pair was stamped. */
  | "TARGET_STALE"
  /** The conversation listing or the emptiness probe could not be read. */
  | "LIST_FAILED"
  /** A remembered conversation's own record could not be read back. */
  | "READ_FAILED"
  /** The create was refused; retrying is a new request, not an automatic resend. */
  | "CREATE_FAILED"
  /** The create may have written but its answer proved no conversation. */
  | "CREATE_UNCONFIRMED"
  /** An unexpected throw; the result is a value, never a rejection. */
  | "UNEXPECTED";

/**
 * What one entry attempt settled on. `ready` is the only arm a caller may open;
 * `needs-setup` means the home has no agent and Settings creates one; `failed`
 * carries a stable code and a recovery code for the surface.
 */
export type FirstConversationResult =
  | { readonly status: "ready"; readonly conversation: FirstConversationTarget }
  | {
      readonly status: "needs-setup";
      readonly code: "NO_AGENT";
      readonly detail: string;
    }
  | {
      readonly status: "failed";
      readonly code: FirstConversationFailureCode;
      readonly detail: string;
      readonly recovery: FirstConversationRecovery;
      /** The agent this attempt was about, when it got that far. */
      readonly agentId: string | null;
    };

/** Everything the entry reads. */
export interface FirstConversationOptions {
  /** The only owner of "which agent is current". */
  readonly selection: WorkspaceAgentSelection;
  /** The live child, for the listing, the create and its stamp. */
  readonly runtime: ConversationActionRuntime;
  /** Diagnostic sink: codes and ids, never message content. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a visible entry holds. */
export interface WorkspaceFirstConversation {
  /**
   * Resolve the conversation a new chat writes into.
   *
   * One attempt, and failure is a value. Two calls share one request; a settled
   * target answers again only after its record and message page are read back.
   * Nothing is bound, written or sent.
   *
   * @returns the target the existing new-conversation command opens
   */
  prepare(): Promise<FirstConversationResult>;

  /** The last result this entry settled on, or `null` before the first attempt. */
  last(): FirstConversationResult | null;

  /** Forget the remembered association, so the next attempt reads again. */
  forget(): void;

  /** Drop the remembered association and any shared request. */
  dispose(): void;
}

/** One listing read: the reuse candidates, or why there are none. */
type ListingOutcome =
  | { readonly kind: "listed"; readonly rows: readonly string[] }
  | { readonly kind: "failed"; readonly failure: FirstConversationFailure };

/** What one create frame turned out to name. */
type CreateOutcome =
  | { readonly kind: "created"; readonly conversationId: string }
  | { readonly kind: "failed"; readonly failure: FirstConversationFailure };

/** The failure arm of a result, before it is published. */
interface FirstConversationFailure {
  readonly code: FirstConversationFailureCode;
  readonly detail: string;
  readonly recovery: FirstConversationRecovery;
}

/** One emptiness probe. */
type ProbeOutcome =
  | { readonly kind: "empty" }
  | { readonly kind: "used" }
  | { readonly kind: "failed"; readonly failure: FirstConversationFailure };

/** Where resolving the conversation ended. */
type EnsureOutcome =
  | { readonly kind: "ready"; readonly conversation: FirstConversationTarget }
  | { readonly kind: "failed"; readonly failure: FirstConversationFailure };

/**
 * What the read-back of a remembered target decided.
 *
 * `reconcile` and `superseded` both drop the memory; a record that is gone or
 * hidden is treated like a new request, while a record with messages is
 * replaced by a freshly created id.
 */
type RememberedOutcome =
  | { readonly kind: "reuse" }
  | { readonly kind: "reconcile" }
  | { readonly kind: "superseded" }
  | { readonly kind: "failed"; readonly failure: FirstConversationFailure };

/** The connection facts this module reads, as the runtime reports them. */
interface LiveConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read the live connection, or `null` when the runtime refused to state it.
 *
 * A runtime that throws while being asked what it serves is a connection this
 * entry cannot vouch for; treating that as "not connected" keeps every write
 * behind a positive answer.
 *
 * @param runtime the live child
 * @returns the connection facts, or `null`
 */
function readConnection(runtime: ConversationActionRuntime): LiveConnection | null {
  try {
    return runtime.connection();
  } catch {
    return null;
  }
}

/**
 * Ask one command, with a thrown call counted as silence.
 *
 * @param runtime the live child
 * @param home the home this call belongs to
 * @param capability the wire to use
 * @param body the forwarded body
 * @returns the answer, or `null` when the call threw
 */
async function ask(
  runtime: ConversationActionRuntime,
  home: string,
  capability: string,
  body: Record<string, unknown>,
): Promise<CommandReply | null> {
  try {
    return await runtime.invoke(home, { capability, body });
  } catch {
    return null;
  }
}

/**
 * Create the first-conversation entry for one workspace connection.
 *
 * @param options the two owners this entry reads
 * @returns the entry the new-conversation command calls
 */
export function createWorkspaceFirstConversation(
  options: FirstConversationOptions,
): WorkspaceFirstConversation {
  const log = options.log ?? ((): void => undefined);
  /** The conversation this entry already resolved, per agent. */
  const remembered = new Map<string, FirstConversationTarget>();

  let last: FirstConversationResult | null = null;
  let running: Promise<FirstConversationResult> | null = null;

  /** Settle one result, remember a ready one for its agent, and answer it. */
  function settle(result: FirstConversationResult): FirstConversationResult {
    last = result;

    if (result.status === "ready") remembered.set(result.conversation.agentId, result.conversation);
    if (result.status !== "ready") {
      log(`FIRST_CONVERSATION_${result.code}`, {
        ...(result.status === "failed" && result.agentId !== null
          ? { agentId: result.agentId }
          : {}),
      });
    }

    return result;
  }

  /** Settle one failure arm. */
  function fail(
    code: FirstConversationFailureCode,
    detail: string,
    recovery: FirstConversationRecovery,
    agentId: string | null = null,
  ): FirstConversationResult {
    return settle({ status: "failed", code, detail, recovery, agentId });
  }

  /**
   * Read one conversation's own record back.
   *
   * The record is what says the remembered target still exists and is still
   * visible: a listing page can be stale, while the record a read returns is the
   * engine's current answer for that id. A hidden record, a record for another
   * agent and an absent record are all "gone" for this entry -- a new chat must
   * not write into a conversation the reader archived or that another agent owns.
   *
   * @param home the home the call belongs to
   * @param agentId the agent the target belongs to
   * @param conversationId the conversation to read
   * @returns whether the record is still a visible target, or why it could not be read
   */
  async function readVisibleConversation(
    home: string,
    agentId: string,
    conversationId: string,
  ): Promise<
    | { readonly kind: "visible" }
    | { readonly kind: "gone" }
    | { readonly kind: "failed"; readonly failure: FirstConversationFailure }
  > {
    const reply = await ask(
      options.runtime,
      home,
      CONVERSATION_ACTION_CAPABILITIES.readConversation,
      { conversation_id: conversationId },
    );

    if (reply === null) {
      return {
        kind: "failed",
        failure: {
          code: "READ_FAILED",
          detail: "the conversation read failed before the engine answered",
          recovery: "retry",
        },
      };
    }

    // The engine answers a read of an id it no longer holds as a refusal; that
    // is the record proving itself gone, not a read this entry could retry.
    if (!reply.ok && reply.code === "REJECTED") return { kind: "gone" };

    if (!reply.ok) {
      const disconnected = reply.code === "NOT_CONNECTED";

      return {
        kind: "failed",
        failure: {
          code: disconnected ? "NOT_CONNECTED" : "READ_FAILED",
          detail: disconnected
            ? "the engine channel closed while reading the conversation"
            : `the conversation read was refused (${reply.code})`,
          recovery: disconnected ? "reconnect" : "retry",
        },
      };
    }

    if (reply.completion !== "answered") {
      return {
        kind: "failed",
        failure: {
          code: "READ_FAILED",
          detail: "the engine accepted the conversation read but sent no answer",
          recovery: "retry",
        },
      };
    }

    const data = isRecord(reply.data) ? reply.data : null;
    const record = data === null ? null : data["conversation"];

    if (!isRecord(record)) return { kind: "gone" };
    if (record["id"] !== conversationId) return { kind: "gone" };
    if (record["agent_id"] !== agentId) return { kind: "gone" };
    if (record["hidden"] === true) return { kind: "gone" };

    return { kind: "visible" };
  }

  /**
   * Decide whether a remembered target may answer again.
   *
   * Both questions the engine can answer are asked: the record still reads back
   * as a visible target of this agent, and its message page is still empty. Only
   * both together answer the same id; a used conversation is replaced by a new
   * one, and a record that is gone or hidden is reconciled like a new request.
   *
   * @param entry the remembered target
   * @returns what the read-back decided
   */
  async function verifyRemembered(entry: FirstConversationTarget): Promise<RememberedOutcome> {
    if (!isCurrent(options.runtime, entry.target)) return { kind: "reconcile" };

    const home = entry.target.scope.home;
    const visible = await readVisibleConversation(home, entry.agentId, entry.conversationId);

    if (visible.kind === "failed") return { kind: "failed", failure: visible.failure };
    if (visible.kind === "gone") return { kind: "reconcile" };

    const probe = await probeEmpty(home, entry.conversationId);

    if (probe.kind === "failed") return { kind: "failed", failure: probe.failure };

    return probe.kind === "empty" ? { kind: "reuse" } : { kind: "superseded" };
  }

  /** Map a selection snapshot that is not `ready` onto this entry's result. */
  function notReady(
    snapshot: ReturnType<WorkspaceAgentSelection["snapshot"]>,
  ): FirstConversationResult {
    const agentId = snapshot.scope.agentId;

    switch (snapshot.state.status) {
      case "empty":
        return settle({
          status: "needs-setup",
          code: "NO_AGENT",
          detail: "the engine lists no agent; create one in Settings",
        });
      case "lost":
        return fail("AGENT_LOST", snapshot.state.detail, "reselect", agentId);
      case "failed":
        return fail("AGENT_LIST_FAILED", snapshot.state.detail, "retry", agentId);
      case "unknown":
        return fail("NOT_CONNECTED", snapshot.state.detail, "reconnect", agentId);
      default:
        return fail(
          "AGENT_LIST_FAILED",
          "the agent listing did not settle; ask again",
          "retry",
          agentId,
        );
    }
  }

  /**
   * Read the visible conversations of one agent that are cheap reuse candidates.
   *
   * A row whose `context_message_count` is not the number zero is not asked at
   * all; the count is the prefilter, never the proof. Hidden rows, archived
   * rows, the agent-direct conversation and rows naming another agent are
   * excluded here so a later probe cannot adopt them.
   *
   * @param home the home the call belongs to
   * @param agentId the agent whose conversations are wanted
   * @returns the candidate rows, or why the listing could not be read
   */
  async function readReuseCandidates(home: string, agentId: string): Promise<ListingOutcome> {
    const reply = await ask(options.runtime, home, CONVERSATION_LIST, {
      query: {
        agent_id: agentId,
        include_hidden: false,
        limit: LISTED_CONVERSATIONS,
        order: "desc",
      },
    });

    if (reply === null) {
      return {
        kind: "failed",
        failure: {
          code: "LIST_FAILED",
          detail: "the conversation listing failed before the engine answered",
          recovery: "retry",
        },
      };
    }

    if (!reply.ok) {
      const disconnected = reply.code === "NOT_CONNECTED";

      return {
        kind: "failed",
        failure: {
          code: disconnected ? "NOT_CONNECTED" : "LIST_FAILED",
          detail: disconnected
            ? "the engine channel closed while listing conversations"
            : `the conversation listing was refused (${reply.code})`,
          recovery: disconnected ? "reconnect" : "retry",
        },
      };
    }

    const listed = listedConversations(reply);

    if (listed === null) {
      return {
        kind: "failed",
        failure: {
          code: "LIST_FAILED",
          detail: "the answer carried no conversation list",
          recovery: "retry",
        },
      };
    }

    const rows: string[] = [];

    for (const value of listed) {
      if (!isRecord(value)) {
        return {
          kind: "failed",
          failure: {
            code: "LIST_FAILED",
            detail: "the listing carried a row that is not an object",
            recovery: "retry",
          },
        };
      }

      const id = value["id"];

      if (!isNonEmptyString(id)) {
        return {
          kind: "failed",
          failure: {
            code: "LIST_FAILED",
            detail: "the listing carried a conversation without an id",
            recovery: "retry",
          },
        };
      }

      const statedAgent = value["agent_id"];

      if (isNonEmptyString(statedAgent) && statedAgent !== agentId) continue;
      if (value["hidden"] === true) continue;
      if (value["archived"] === true) continue;
      if (isNonEmptyString(value["archived_at"])) continue;
      if (id === BUILT_IN_CONVERSATION_ID) continue;
      if (value["context_message_count"] !== 0) continue;

      rows.push(id);
    }

    return { kind: "listed", rows };
  }

  /**
   * Ask one conversation whether it holds any message at all.
   *
   * An answer this module cannot read is a failure rather than "used": "the
   * engine did not answer" and "the conversation has messages" lead to opposite
   * decisions, and creating on top of that doubt is the duplicate this module
   * prevents.
   *
   * @param home the home the call belongs to
   * @param conversationId the conversation to ask about
   * @returns whether it is empty, or why that could not be established
   */
  async function probeEmpty(home: string, conversationId: string): Promise<ProbeOutcome> {
    const reply = await ask(options.runtime, home, MESSAGE_LIST, {
      conversation_id: conversationId,
      query: { limit: EMPTY_PROBE_LIMIT },
    });

    if (reply === null) {
      return {
        kind: "failed",
        failure: {
          code: "LIST_FAILED",
          detail: "the message listing failed before the engine answered",
          recovery: "retry",
        },
      };
    }

    if (!reply.ok) {
      const disconnected = reply.code === "NOT_CONNECTED";

      return {
        kind: "failed",
        failure: {
          code: disconnected ? "NOT_CONNECTED" : "LIST_FAILED",
          detail: disconnected
            ? "the engine channel closed while probing a conversation"
            : `the message listing was refused (${reply.code})`,
          recovery: disconnected ? "reconnect" : "retry",
        },
      };
    }

    if (reply.completion !== "answered") {
      return {
        kind: "failed",
        failure: {
          code: "LIST_FAILED",
          detail: "the engine accepted the message listing but sent no page",
          recovery: "retry",
        },
      };
    }

    const data = isRecord(reply.data) ? reply.data : null;
    const messages = data === null ? null : data["messages"];

    if (!Array.isArray(messages)) {
      return {
        kind: "failed",
        failure: {
          code: "LIST_FAILED",
          detail: "the message page carried no rows",
          recovery: "retry",
        },
      };
    }

    return messages.length === 0 ? { kind: "empty" } : { kind: "used" };
  }

  /**
   * Issue one create frame and read the real conversation id out of its answer.
   *
   * No retry lives here, on purpose: the frame may already have been written
   * when the channel reports a failure, so a second frame would be a second
   * conversation. The next attempt reconciles through the listing instead.
   *
   * @param home the home the call belongs to
   * @param agentId the agent the conversation belongs to
   * @returns the real conversation id, or why the answer proved none
   */
  async function createConversation(home: string, agentId: string): Promise<CreateOutcome> {
    const reply = await ask(options.runtime, home, CREATE_CONVERSATION, {
      body: { agent_id: agentId },
    });

    const unconfirmed = (detail: string): CreateOutcome => ({
      kind: "failed",
      failure: { code: "CREATE_UNCONFIRMED", detail, recovery: "retry" },
    });

    if (reply === null) {
      return unconfirmed("the create request failed before the engine answered");
    }

    if (!reply.ok) {
      const disconnected = reply.code === "NOT_CONNECTED";

      return {
        kind: "failed",
        failure: {
          code: disconnected ? "NOT_CONNECTED" : "CREATE_FAILED",
          detail: disconnected
            ? "the engine channel closed before the create was answered"
            : `the conversation could not be created (${reply.code})`,
          recovery: disconnected ? "reconnect" : "retry",
        },
      };
    }

    if (reply.completion !== "answered") {
      return unconfirmed("the create was written but the engine sent no answer");
    }

    const data = isRecord(reply.data) ? reply.data : null;
    const conversation = data === null ? null : data["conversation"];

    if (!isRecord(conversation)) {
      return unconfirmed("the create answer carried no conversation");
    }

    const conversationId = conversation["id"];

    if (!isNonEmptyString(conversationId)) {
      return unconfirmed("the create answer carried a conversation without an id");
    }

    // A conversation for another agent would bind this agent's next turn to
    // somebody else's history, so the answer's own owner is checked rather than
    // assumed from the request.
    if (conversation["agent_id"] !== agentId) {
      return unconfirmed("the create answer named a conversation for another agent");
    }

    return { kind: "created", conversationId };
  }

  /**
   * Resolve the conversation a new entry writes into: reuse, or one create.
   *
   * @param stamp the scope captured before this attempt
   * @param agentId the current agent
   * @returns the stamped conversation, or the refusal
   */
  async function ensureConversation(
    stamp: NonNullable<ReturnType<WorkspaceAgentSelection["stamp"]>>,
    agentId: string,
  ): Promise<EnsureOutcome> {
    const live = readConnection(options.runtime);

    if (live === null || live.phase !== "connected") {
      return {
        kind: "failed",
        failure: {
          code: "NOT_CONNECTED",
          detail: "the engine connection is not up, so no conversation can be resolved",
          recovery: "reconnect",
        },
      };
    }

    const candidates = await readReuseCandidates(live.home, agentId);

    if (candidates.kind === "failed") return { kind: "failed", failure: candidates.failure };

    for (const conversationId of candidates.rows) {
      if (!options.selection.isCurrent(stamp)) {
        return {
          kind: "failed",
          failure: {
            code: "SCOPE_MOVED",
            detail: "the agent scope moved while the conversation was being resolved",
            recovery: "retry",
          },
        };
      }

      const probe = await probeEmpty(live.home, conversationId);

      if (probe.kind === "failed") return { kind: "failed", failure: probe.failure };
      if (probe.kind === "used") continue;

      const connection = readConnection(options.runtime);

      if (connection === null || connection.phase !== "connected") {
        return {
          kind: "failed",
          failure: {
            code: "NOT_CONNECTED",
            detail: "the engine connection dropped while the conversation was being adopted",
            recovery: "reconnect",
          },
        };
      }

      // Stamped with the connection the scan was issued under, not the one that
      // happens to be live now: the candidate was chosen from that child's
      // listing, and a restart during the probe means the new child's answer was
      // never asked for. The check below turns that into a retry.
      const target = conversationTarget(live, { agentId, conversationId });

      if (!isCurrent(options.runtime, target)) {
        return {
          kind: "failed",
          failure: {
            code: "TARGET_STALE",
            detail: "the connection generation moved while the conversation was being adopted",
            recovery: "retry",
          },
        };
      }

      log("FIRST_CONVERSATION_REUSED", { agentId, conversationId });

      return { kind: "ready", conversation: { agentId, conversationId, reused: true, target } };
    }

    return createFresh(stamp, agentId);
  }

  /**
   * Create one conversation and stamp the real id with the connection it came
   * from.
   *
   * @param stamp the scope captured before this attempt
   * @param agentId the agent the conversation belongs to
   * @returns the stamped conversation, or the refusal
   */
  async function createFresh(
    stamp: NonNullable<ReturnType<WorkspaceAgentSelection["stamp"]>>,
    agentId: string,
  ): Promise<EnsureOutcome> {
    const live = readConnection(options.runtime);

    if (live === null || live.phase !== "connected") {
      return {
        kind: "failed",
        failure: {
          code: "NOT_CONNECTED",
          detail: "the engine connection is not up, so no conversation can be created",
          recovery: "reconnect",
        },
      };
    }

    const created = await createConversation(live.home, agentId);

    if (created.kind === "failed") return created;

    // The create answered for the scope this attempt captured; a scope that moved
    // while the answer travelled cannot adopt it, and the row is left for a later
    // listing read to find if it is really there.
    if (!options.selection.isCurrent(stamp)) {
      return {
        kind: "failed",
        failure: {
          code: "SCOPE_MOVED",
          detail: "the agent scope moved while the conversation was being created",
          recovery: "retry",
        },
      };
    }

    const target = createdTarget(options.runtime, {
      agentId,
      conversationId: created.conversationId,
    });

    if (!isCurrent(options.runtime, target)) {
      return {
        kind: "failed",
        failure: {
          code: "TARGET_STALE",
          detail: "the connection generation moved while the conversation was being created",
          recovery: "retry",
        },
      };
    }

    log("FIRST_CONVERSATION_CREATED", { agentId, conversationId: created.conversationId });

    return {
      kind: "ready",
      conversation: { agentId, conversationId: created.conversationId, reused: false, target },
    };
  }

  /** One attempt, from the agent listing to the stamped target. */
  async function attempt(): Promise<FirstConversationResult> {
    // A child that is not serving has nothing to answer. The entry reports the
    // reconnect rather than starting a child: that is the connection owner's
    // action, not a conversation's.
    const before = readConnection(options.runtime);

    if (before === null || before.phase !== "connected") {
      return fail(
        "NOT_CONNECTED",
        "the engine connection is not up, so no conversation can be resolved",
        "reconnect",
      );
    }

    await options.selection.refresh();

    const after = readConnection(options.runtime);

    if (after === null || after.phase !== "connected") {
      return fail(
        "NOT_CONNECTED",
        "the engine connection dropped while the agent listing was being read",
        "reconnect",
      );
    }

    const snapshot = options.selection.snapshot();

    if (snapshot.state.status !== "ready" || snapshot.scope.agentId === null) {
      return notReady(snapshot);
    }

    const stamp = options.selection.stamp();

    if (stamp === null) {
      // The snapshot said `ready` and then named no agent: the scope moved
      // between the two reads, so there is no target to stamp anything with.
      return fail("AGENT_LOST", "the selected agent is no longer current", "reselect");
    }

    const agentId = snapshot.scope.agentId;
    const known = remembered.get(agentId);
    let ensured: EnsureOutcome;

    if (known === undefined) {
      ensured = await ensureConversation(stamp, agentId);
    } else {
      // A remembered target answers again only after the engine says it is still
      // a visible target of this agent and still empty. Anything else drops the
      // memory and continues as a new request, under the same current agent.
      const verdict = await verifyRemembered(known);

      if (verdict.kind === "failed") {
        return fail(
          verdict.failure.code,
          verdict.failure.detail,
          verdict.failure.recovery,
          agentId,
        );
      }

      if (verdict.kind === "reuse") {
        if (!options.selection.isCurrent(stamp)) {
          return fail(
            "SCOPE_MOVED",
            "the agent scope moved while the conversation was being confirmed",
            "retry",
            agentId,
          );
        }

        if (!isCurrent(options.runtime, known.target)) {
          remembered.delete(agentId);

          return fail(
            "TARGET_STALE",
            "the connection generation moved while the conversation was being confirmed",
            "retry",
            agentId,
          );
        }

        ensured = { kind: "ready", conversation: known };
      } else {
        remembered.delete(agentId);
        log(
          verdict.kind === "superseded"
            ? "FIRST_CONVERSATION_REPLACED"
            : "FIRST_CONVERSATION_TARGET_GONE",
          { agentId, conversationId: known.conversationId },
        );

        ensured =
          verdict.kind === "superseded"
            ? await createFresh(stamp, agentId)
            : await ensureConversation(stamp, agentId);
      }
    }

    if (ensured.kind === "failed") {
      return fail(
        ensured.failure.code,
        ensured.failure.detail,
        ensured.failure.recovery,
        snapshot.scope.agentId,
      );
    }

    return settle({ status: "ready", conversation: ensured.conversation });
  }

  /** One attempt, with an unexpected throw settled as a value. */
  async function run(): Promise<FirstConversationResult> {
    try {
      return await attempt();
    } catch {
      return fail("UNEXPECTED", "the first-conversation entry failed unexpectedly", "retry");
    }
  }

  return {
    prepare(): Promise<FirstConversationResult> {
      if (running !== null) return running;

      const pending = run().finally(() => {
        running = null;
      });
      running = pending;

      return pending;
    },

    last: () => last,

    forget(): void {
      remembered.clear();
    },

    dispose(): void {
      remembered.clear();
      running = null;
    },
  };
}
