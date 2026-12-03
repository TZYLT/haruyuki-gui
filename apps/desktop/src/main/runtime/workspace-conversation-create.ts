/**
 * Creating an empty conversation for an agent, or adopting the empty one it
 * already has.
 *
 * Why this decision needs an owner
 *   The engine has no "this call created it" flag. `conversation.create` answers
 *   with the conversation it made, and a listing row would say exactly the same
 *   thing, so the reply proves nothing a listing does not. Two consequences
 *   follow. A surface that asks again after a lost answer creates a second
 *   conversation that nothing shows. And a surface that creates on every click
 *   leaves one empty conversation per click, each of which the reader then has to
 *   identify by its summary. The request id does not help either: it is not an
 *   idempotency key, so the same frame sent twice creates twice. A duplicate
 *   therefore cannot be prevented at the wire, only here -- by looking before
 *   writing, and by reconciling after a write whose answer never arrived.
 *
 * Why the untouched conversation is found on the message page
 *   `conversation.list` reports `context_message_count`, which is the cheap
 *   evidence and the only prefilter this module uses, but it is derived state: an
 *   empty record and a record whose count was never filled in look the same. The
 *   authoritative answer is one message page -- `limit: 1` with `messages: []` --
 *   so the count only narrows the list, and every candidate is then asked.
 *   `last_message_at` is not evidence at all: a conversation has it from the
 *   moment it is created, which is exactly the state this module is looking for,
 *   so a rule built on it would classify every fresh conversation as used.
 *
 * Why the agent-direct conversation is never a candidate
 *   The engine's `default` conversation is a separate history entry that the
 *   listing does not return; treating it as a target would bind a turn to a
 *   conversation the listing never offered. It is excluded by name as well as by
 *   the listing's own behaviour, so a build that starts returning it cannot turn
 *   it into the reuse target.
 *
 * Why an unanswered write is reconciled instead of retried
 *   A create that threw, was refused, answered without a usable conversation, or
 *   outlived the channel may still have written a row: the frame travels before
 *   the answer does, and the recorder's own experience is that a conversation
 *   created across a dropped link is still there afterwards. So "no answer" is
 *   not "no conversation". The reconciliation takes the visible id set before the
 *   frame and the visible id set afterwards, and adopts only what it can defend:
 *   exactly one new visible conversation of this agent whose history is empty.
 *
 * Why even that one row is not adopted on the row's word alone
 *   "Exactly one new row" is evidence only if this process is the only writer. If
 *   another window, another shell or another process can create for the same
 *   agent, a lone new row may be somebody else's, and adopting it would hand the
 *   reader a conversation this module did not make and cannot vouch for. The
 *   engine offers no field that identifies the writer, so the proof has to come
 *   from outside: this module holds one process-wide claim on creation (a second
 *   creator is refused, so there is no in-process bypass), and the composition
 *   root states whether the process is the only writer at all. Both are read
 *   again at the moment of adoption, not remembered from construction. When
 *   either is missing the answer is `uncertain` -- never an adoption, never a
 *   second frame.
 *
 * Why an open question is not retried by itself
 *   After a create whose outcome could not be settled, the module records the
 *   visible id set that preceded it and stops writing for that agent. A later
 *   call still reuses a conversation that predates the create (nothing new is
 *   written, so nothing can be duplicated) but it does not adopt a row that
 *   appeared with it and it does not create: the surface shows "refresh before
 *   retrying" and calls {@link WorkspaceConversationCreator.refresh} when the
 *   reader does. Refreshing is the decision of a caller that has seen the
 *   question, which is why it is the only way past it.
 *
 * Why every outcome is a value
 *   The caller is main-process IPC, and its renderer draws one line per code. A
 *   rejected promise would be caught in every handler, and the one fact worth
 *   carrying across the bridge -- whether a conversation exists and may be
 *   written into next -- would be lost in a stack trace. The codes are a closed
 *   set so the mapping cannot grow a branch that no refusal produces.
 *
 * What this module never does
 *   It writes no `summary` and no other field of a conversation: `summary` is
 *   user-visible text, and a private marker in it would be shown to the reader.
 *   It states no capability the contract does not already have, and it logs
 *   nothing -- the `detail` strings below carry this module's own sentences and
 *   the engine's error code, never a user's content.
 */

import { listedConversations, type CommandReply } from "@haruyuki/core";

import type { ConversationCommandInvoker } from "./conversation.js";

/**
 * The capability that creates a conversation.
 *
 * A capability name may only appear in the module that issues the call, and this
 * file is that module. The body carries `{ agent_id }` and no runtime scope: the
 * wire has no scope for a create, so the agent travels inside the body.
 */
const CONVERSATION_CREATE = "conversation.create";

/** The listing read before a create, and again to reconcile one. */
const CONVERSATION_LIST = "conversation.list";

/** The one-message page whose emptiness decides whether a conversation is empty. */
const MESSAGE_LIST = "message.list";

/** The engine's id for an agent's agent-direct conversation. Never a candidate. */
const DEFAULT_CONVERSATION_ID = "default";

/**
 * How many recent conversations one read asks for.
 *
 * Stated explicitly because the listing's options are only partly honoured: the
 * measured engine applies `limit`, ignores `order` (the listing is newest first
 * either way), and silently drops a cursor it does not know -- which is why no
 * cursor is sent and every attempt starts from the newest row.
 */
const LISTED_CONVERSATIONS = 50;

/** The page size of the emptiness probe: one row answers the whole question. */
const EMPTY_PROBE_LIMIT = 1;

/** The refusal text for a creator locked without a stated reason. */
const LOCKED_DETAIL = "the creator is locked";

/** The refusal text for a creator whose lifetime ended. */
const DISPOSED_DETAIL = "the creator was disposed";

/**
 * Every way a creation request can end without a conversation to name.
 *
 * - `uncertain` -- a create may have happened and cannot be attributed. The
 *   caller should show the question and let the reader refresh; it must not retry
 *   the write on its own.
 * - `failed` -- this attempt did not produce a conversation. Retryable, but only
 *   by a new request after `refresh`, never by a loop inside this module.
 * - `locked` -- this creator is not allowed to act at all: it was locked, its
 *   lifetime ended, or another creator in this process holds the creation claim.
 *
 * The order is the order a caller should check first, and the tuple is the single
 * source of truth for the type so a code cannot be added to one without the
 * other.
 */
export const CREATE_REFUSAL_CODES = ["uncertain", "failed", "locked"] as const;

/** The closed set of refusals {@link ConversationCreateResult} can carry. */
export type CreateRefusalCode = (typeof CREATE_REFUSAL_CODES)[number];

/**
 * How one creation request ended.
 *
 * `reused` says whether the conversation was already there. It is `false` when a
 * create frame was issued by this request, including the case where the frame's
 * answer was lost and the row it left behind was adopted by reconciliation: the
 * conversation was made for this request either way, and the caller's "new chat"
 * affordance is the one that follows the difference.
 */
export type ConversationCreateResult =
  | {
      readonly ok: true;
      /** The engine's id for the conversation to write into. */
      readonly conversationId: string;
      /** Whether an existing empty conversation was adopted. */
      readonly reused: boolean;
      /**
       * Whether this agent had no history at all before this request.
       *
       * Present only when it was established: a home from before the created-agent
       * marker existed can hold an agent that was never initialized, and the
       * caller needs that fact to run the same first-conversation hand-off. Absent
       * means the question was not answered, never that history exists.
       */
      readonly zeroHistory?: boolean;
    }
  | {
      readonly ok: false;
      /** The stable branch key an IPC mapper switches on. */
      readonly code: CreateRefusalCode;
      /** One English sentence for a log. Never a user's content. */
      readonly detail: string;
    };

/** What the runtime injects into the creator. */
export interface WorkspaceConversationCreateOptions {
  /** The one command client the main process holds. */
  readonly invoke: ConversationCommandInvoker;
  /**
   * Whether this process is the only writer to this engine's conversations.
   *
   * The module cannot observe "another shell" or "another process": the engine
   * reports no writer, and a second application instance is invisible from here.
   * So the answer has to be stated by the composition root -- after it holds the
   * application's single-instance lock and once no other product writes to the
   * same engine -- and an unstated guarantee is treated as unproven. Unproven
   * means a lone new row after a lost answer is reported as `uncertain` instead
   * of being adopted. The conservative default is deliberate: adopting a
   * conversation this process cannot prove it made is the mistake a reader
   * notices, while an extra refresh is one click.
   */
  readonly exclusiveWriter?: boolean;
}

/**
 * The handle the main process keeps for one engine.
 *
 * A creator belongs to one command path: the claim it holds is process-wide, and
 * a creator built for a replaced engine is disposed rather than reused.
 */
export interface WorkspaceConversationCreator {
  /**
   * Resolve the conversation a new chat should write into.
   *
   * The newest empty visible conversation of that agent is adopted when one
   * exists; otherwise one conversation is created. Concurrent calls for the same
   * agent share one request -- the second caller waits for the first and receives
   * the same answer -- while different agents never share anything.
   *
   * @param agentId the engine's id for the agent whose conversation is wanted
   * @returns the conversation, or the refusal; never rejects
   */
  createOrReuse(agentId: string): Promise<ConversationCreateResult>;

  /**
   * Forget that this agent's last create could not be attributed.
   *
   * Called when the reader has seen the question and asked for another attempt.
   * It clears the open question only: nothing is written here, and the next
   * `createOrReuse` starts again from the current listing.
   *
   * @param agentId the agent whose open question is closed
   */
  refresh(agentId: string): void;

  /**
   * Stop acting on new requests, keeping the creation claim.
   *
   * A request that arrives after this is answered `locked` without touching the
   * engine. A request already in flight is not cancelled -- it cannot be -- but
   * it may no longer adopt a row it cannot defend.
   *
   * @param reason the sentence a refusal should carry; a default is used when none is given
   */
  lock(reason?: string): void;

  /**
   * End this creator's lifetime and release the creation claim.
   *
   * The claim is what makes "one creator, one guard" true, so it is released only
   * when the engine behind it is being replaced or the shell is going away. After
   * this the creator answers `locked`; a later creator may take the claim.
   */
  dispose(): void;
}

/**
 * The process-wide claim on conversation creation.
 *
 * One creator per process, so "this module looked before writing" is a property
 * of the process and not of one code path: a second creator cannot write past the
 * first one's reconciliation, because it never gets to write at all. The claim is
 * released by {@link WorkspaceConversationCreator.dispose} alone, which is what
 * lets a replacement engine be wired without a restart.
 *
 * The limit is stated rather than hidden: this is a module-level cell, so a build
 * that bundled two copies of this module into one process would give each copy
 * its own claim. The composition root owns that fact -- one import path, one
 * creator -- and the `exclusiveWriter` option asks it the part the module cannot
 * answer from inside.
 */
let processOwner: symbol | null = null;

/** One conversation the listing reported, as far as this module reads it. */
interface ListedConversation {
  /** The engine's id for the conversation. */
  readonly id: string;
  /** Whether `context_message_count` stated zero, the only cheap evidence. */
  readonly emptyByCount: boolean;
}

/** One listing read: the visible rows of one agent, or why there are none. */
type ListingOutcome =
  | { readonly kind: "listed"; readonly rows: readonly ListedConversation[] }
  | { readonly kind: "failed"; readonly detail: string };

/** One emptiness probe. */
type ProbeOutcome =
  | { readonly kind: "empty" }
  | { readonly kind: "used" }
  | { readonly kind: "failed"; readonly detail: string };

/** Where a reuse scan ended. */
type ScanOutcome =
  | { readonly kind: "reused"; readonly id: string }
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly detail: string };

/** What one create frame turned out to be. */
type CreateOutcome =
  | { readonly kind: "created"; readonly id: string }
  | { readonly kind: "unconfirmed"; readonly detail: string };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Whether a listing row states that it was archived.
 *
 * Both spellings are read because the engine has both: a flag, and the timestamp
 * of the archiving. A row that carries either is not a conversation a new chat
 * may continue.
 *
 * @param row one listing row, untrusted
 * @returns whether the row is archived
 */
function isArchived(row: Record<string, unknown>): boolean {
  if (row["archived"] === true) return true;

  const archivedAt = row["archived_at"];

  return typeof archivedAt === "string" && archivedAt !== "";
}

/**
 * Read one create answer as a receipt, or as a question.
 *
 * The receipt is checked on the answer rather than on the request: the request
 * cannot be wrong (this module built it), while the answer is data from another
 * process. A conversation for another agent is refused outright -- adopting it
 * would bind one agent's next turn to another agent's history -- and so is one
 * without an id, because an id is the only thing a caller can use.
 *
 * @param reply the create call's answer, untrusted
 * @param agentId the agent this call asked for
 * @returns the created conversation, or why the answer did not prove one
 */
function readReceipt(reply: CommandReply, agentId: string): CreateOutcome {
  if (!reply.ok) {
    // The engine's own words are not repeated here: this detail is a log line,
    // and the classification is the answer's to state.
    return { kind: "unconfirmed", detail: `the create call was refused (${reply.code})` };
  }

  if (reply.completion !== "answered") {
    return {
      kind: "unconfirmed",
      detail: "the create call was written but the engine sent no answer",
    };
  }

  const data = isRecord(reply.data) ? reply.data : null;
  const conversation = data === null ? null : data["conversation"];

  if (!isRecord(conversation)) {
    return { kind: "unconfirmed", detail: "the answer carried no conversation" };
  }

  const id = conversation["id"];

  if (!isNonEmptyString(id)) {
    return { kind: "unconfirmed", detail: "the answer carried a conversation without an id" };
  }

  if (conversation["agent_id"] !== agentId) {
    return { kind: "unconfirmed", detail: "the answer named a conversation for another agent" };
  }

  return { kind: "created", id };
}

/**
 * Build the creator for one command path.
 *
 * @param options the command client and the writer guarantee the root can state
 * @returns the creator whose `createOrReuse` is safe to call on every new chat
 */
export function createWorkspaceConversationCreator(
  options: WorkspaceConversationCreateOptions,
): WorkspaceConversationCreator {
  /** This creator's identity in the process-wide claim (see `processOwner`). */
  const token = Symbol("workspace-conversation-create");

  // Taken at construction so a second creator is visible before it issues
  // anything: a guard that only noticed the duplicate while creating would
  // already have written a row.
  if (processOwner === null) processOwner = token;

  /**
   * The requests in flight, keyed by agent.
   *
   * One entry per agent and never one per caller: a double click is one request
   * with two waiters, while two agents are two requests that share nothing.
   */
  const inFlight = new Map<string, Promise<ConversationCreateResult>>();

  /**
   * Agents whose last create left a question open, with the visible id set that
   * preceded that create.
   *
   * The set is what tells a reuse candidate apart from a row that may be this
   * module's own unanswered write: only a conversation that predates the create
   * may be reused while the question is open.
   */
  const openQuestions = new Map<string, ReadonlySet<string>>();

  /** Why this creator refuses, or `null` while it may still act. */
  let lockedReason: string | null = null;

  /**
   * Whether this creator may attribute a lone new row to its own create.
   *
   * Read now rather than remembered from construction: a creator that gave the
   * claim away -- a handover, a teardown -- is no longer the guard, and a request
   * still in flight when that happened must not adopt. The writer guarantee is
   * asked the same way, so a root that could not state it is never credited with
   * it by omission.
   *
   * @returns whether both halves of the proof hold at this moment
   */
  function mayAdopt(): boolean {
    return processOwner === token && options.exclusiveWriter === true;
  }

  /**
   * Read the visible conversations of one agent.
   *
   * Hidden and archived rows are dropped, as is anything the listing attributes
   * to another agent: the query already scopes the agent, so a row naming a
   * different one is not this agent's history and must not enter a reuse decision
   * or a reconciliation's id sets.
   *
   * @param agentId the agent whose conversations are listed
   * @returns the rows, or why the listing could not be read
   */
  async function readVisible(agentId: string): Promise<ListingOutcome> {
    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: CONVERSATION_LIST,
        body: {
          query: {
            agent_id: agentId,
            include_hidden: false,
            limit: LISTED_CONVERSATIONS,
            order: "desc",
          },
        },
      });
    } catch {
      return {
        kind: "failed",
        detail: "the conversation listing failed before the engine answered",
      };
    }

    if (!reply.ok) {
      return { kind: "failed", detail: `the conversation listing was refused (${reply.code})` };
    }

    const listed = listedConversations(reply);

    if (listed === null) {
      return { kind: "failed", detail: "the answer carried no conversation list" };
    }

    const rows: ListedConversation[] = [];

    for (const value of listed) {
      if (!isRecord(value)) {
        return { kind: "failed", detail: "the listing carried a row that is not an object" };
      }

      const id = value["id"];

      if (!isNonEmptyString(id)) {
        return { kind: "failed", detail: "the listing carried a conversation without an id" };
      }

      const statedAgent = value["agent_id"];

      if (isNonEmptyString(statedAgent) && statedAgent !== agentId) continue;
      if (value["hidden"] === true) continue;
      if (isArchived(value)) continue;
      if (id === DEFAULT_CONVERSATION_ID) continue;

      rows.push({ id, emptyByCount: value["context_message_count"] === 0 });
    }

    return { kind: "listed", rows };
  }

  /**
   * Ask one conversation whether it holds any message at all.
   *
   * One row is the whole question, so the page is one row. An answer this module
   * cannot read is reported as a failure rather than as "used": "the engine did
   * not answer" and "the conversation has messages" lead to opposite decisions,
   * and creating on top of that doubt is the duplicate this module prevents.
   *
   * @param conversationId the conversation to ask about
   * @returns whether it is empty, or why that could not be established
   */
  async function probe(conversationId: string): Promise<ProbeOutcome> {
    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: MESSAGE_LIST,
        body: { conversation_id: conversationId, query: { limit: EMPTY_PROBE_LIMIT } },
      });
    } catch {
      return { kind: "failed", detail: "the message listing failed before the engine answered" };
    }

    if (!reply.ok) {
      return { kind: "failed", detail: `the message listing was refused (${reply.code})` };
    }

    if (reply.completion !== "answered") {
      return { kind: "failed", detail: "the engine sent no message page" };
    }

    const data = isRecord(reply.data) ? reply.data : null;
    const messages = data === null ? null : data["messages"];

    if (!Array.isArray(messages)) {
      return { kind: "failed", detail: "the message page carried no rows" };
    }

    return messages.length === 0 ? { kind: "empty" } : { kind: "used" };
  }

  /**
   * Ask the agent-direct conversation whether it has ever held a message.
   *
   * The marker store says whether this process still owes an agent its first
   * hand-off. A home from before that store existed holds agents with no marker,
   * and for those the only evidence of "never initialized" is that the agent has
   * no history anywhere. The direct conversation is the one history source the
   * listing omits, so it is asked separately -- and only after the listing
   * already came back empty, which is why this costs one read on a first chat
   * rather than on every new conversation.
   *
   * @param agentId the agent whose direct conversation is asked
   * @returns whether it is empty, or `null` when the engine did not answer
   */
  async function directHistoryIsEmpty(agentId: string): Promise<boolean | null> {
    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: MESSAGE_LIST,
        body: {
          conversation_id: DEFAULT_CONVERSATION_ID,
          query: { agent_id: agentId, limit: EMPTY_PROBE_LIMIT },
        },
      });
    } catch {
      return null;
    }

    if (!reply.ok || reply.completion !== "answered") return null;

    const data = isRecord(reply.data) ? reply.data : null;
    const messages = data === null ? null : data["messages"];

    return Array.isArray(messages) ? messages.length === 0 : null;
  }

  /**
   * The evidence a returned conversation carries about a first chat.
   *
   * @param agentId the agent whose conversation was just resolved
   * @param visibleBefore the visible conversations that predated the request
   * @returns the result fields to add
   */
  async function firstConversationEvidence(
    agentId: string,
    visibleBefore: number,
  ): Promise<{ readonly zeroHistory?: boolean }> {
    if (visibleBefore > 0) return {};

    return (await directHistoryIsEmpty(agentId)) === true ? { zeroHistory: true } : {};
  }

  /**
   * Look for a conversation this attempt may adopt instead of creating one.
   *
   * The listing is newest first and its order is kept: the newest empty
   * conversation is the one a reader expects to continue.
   *
   * @param agentId the agent whose conversations are listed
   * @param known the visible ids that preceded an unanswered create, while that
   *   question is open; `null` on a first attempt
   * @returns the conversation to reuse, none, or why the scan could not finish
   */
  async function findReusable(
    agentId: string,
    known: ReadonlySet<string> | null,
  ): Promise<ScanOutcome> {
    const listing = await readVisible(agentId);

    if (listing.kind === "failed") return { kind: "failed", detail: listing.detail };

    for (const row of listing.rows) {
      // The count is the cheap prefilter, not the judge: a row that states a
      // count above zero is not even asked.
      if (!row.emptyByCount) continue;

      // A row that appeared with an unanswered create is not reusable while that
      // question is open: adopting it would attribute a conversation this process
      // cannot prove it made. A row that predates the create is safe, because
      // reusing it writes nothing.
      if (known !== null && !known.has(row.id)) continue;

      const emptiness = await probe(row.id);

      if (emptiness.kind === "failed") return { kind: "failed", detail: emptiness.detail };
      if (emptiness.kind === "empty") return { kind: "reused", id: row.id };
    }

    return { kind: "none" };
  }

  /**
   * Issue exactly one create frame.
   *
   * No retry, on purpose: the frame may already have been written when the
   * channel reports a failure, and the engine's request id is not an idempotency
   * key, so a second frame is a second conversation. Everything a retry could
   * buy is bought by the reconciliation instead.
   *
   * @param agentId the agent to create a conversation for
   * @returns the conversation the answer proved, or why it proved none
   */
  async function create(agentId: string): Promise<CreateOutcome> {
    let reply: CommandReply;

    try {
      reply = await options.invoke({
        capability: CONVERSATION_CREATE,
        body: { body: { agent_id: agentId } },
      });
    } catch {
      return {
        kind: "unconfirmed",
        detail: "the create request failed before the engine answered",
      };
    }

    return readReceipt(reply, agentId);
  }

  /**
   * Settle a create whose answer did not name a conversation.
   *
   * The id sets are the only evidence the engine gives: it reports no created
   * flag and no writer. So the question is answered from the difference, and the
   * answer is adopted only when nothing else could explain it.
   *
   * @param agentId the agent the create was issued for
   * @param before the visible ids read immediately before the frame
   * @param detail why the create's own answer could not be used
   * @returns the conversation the row proves, or the refusal
   */
  async function reconcile(
    agentId: string,
    before: ReadonlySet<string>,
    detail: string,
  ): Promise<ConversationCreateResult> {
    const listing = await readVisible(agentId);

    if (listing.kind === "failed") {
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; the listing could not be read to attribute the result`,
      };
    }

    const added = listing.rows.filter((row) => !before.has(row.id));

    if (added.length === 0) {
      // The frame left nothing behind, so the create did not happen. This module
      // still does not try again on its own: a second frame is exactly the
      // duplicate a lost answer can cause, and a caller that wants another
      // attempt says so through `refresh`.
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "failed",
        detail: `${detail}; no conversation appeared in the listing`,
      };
    }

    if (added.length > 1) {
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; ${added.length} conversations appeared, so none of them can be attributed to this call`,
      };
    }

    const only = added[0];

    if (only === undefined) {
      // Unreachable -- a one-element array has an element -- but stated so the
      // narrowing is explicit rather than asserted.
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; the listing could not be reconciled`,
      };
    }

    if (!mayAdopt()) {
      // One row is only evidence when this process is the only writer: another
      // window, shell or process could have made it. The engine cannot say which
      // one, so the proof has to come from the guard and from the root, and
      // without both the row stays somebody's maybe.
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; one conversation appeared, but this process cannot prove it is the only writer`,
      };
    }

    const emptiness = await probe(only.id);

    if (emptiness.kind === "failed") {
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; ${emptiness.detail}`,
      };
    }

    if (emptiness.kind === "used") {
      // A conversation this call made is empty, so a new row with messages is not
      // it. Something wrote into it, or it was never ours.
      openQuestions.set(agentId, before);

      return {
        ok: false,
        code: "uncertain",
        detail: `${detail}; the conversation that appeared already has messages`,
      };
    }

    openQuestions.delete(agentId);

    return {
      ok: true,
      conversationId: only.id,
      reused: false,
      ...(await firstConversationEvidence(agentId, before.size)),
    };
  }

  /**
   * One attempt: reuse, or one create, or one reconciliation.
   *
   * @param agentId the agent whose conversation is wanted
   * @returns the conversation, or the refusal
   */
  async function attempt(agentId: string): Promise<ConversationCreateResult> {
    const open = openQuestions.get(agentId) ?? null;
    const scan = await findReusable(agentId, open);

    if (scan.kind === "failed") return { ok: false, code: "failed", detail: scan.detail };

    if (scan.kind === "reused") {
      // Reusing a conversation that predates the unanswered create writes
      // nothing, so it is safe while the question is open. The question stays
      // open all the same: an unattributed row may still exist, and a later call
      // that closed the question here would be free to create a third
      // conversation next to it.
      return { ok: true, conversationId: scan.id, reused: true };
    }

    if (open !== null) {
      // The listing was read again while the question is open and offered nothing
      // that predates the create, so there is nothing to adopt and nothing new is
      // written. Only the reader can end this, through `refresh`.
      return {
        ok: false,
        code: "uncertain",
        detail:
          "an earlier creation could not be attributed to this process; refresh before retrying",
      };
    }

    const baseline = await readVisible(agentId);

    if (baseline.kind === "failed") {
      // Without a baseline the frame could not be reconciled, so it is not sent:
      // an unanswerable question is worse than a refusal the caller can show and
      // retry.
      return {
        ok: false,
        code: "failed",
        detail: `${baseline.detail}, so no conversation was created`,
      };
    }

    // Its own read, not the scan's: the scan may have spent probes since, and a
    // row that appeared during them must not be counted as this call's.
    const before = new Set(baseline.rows.map((row) => row.id));
    const outcome = await create(agentId);

    if (outcome.kind === "created") {
      return {
        ok: true,
        conversationId: outcome.id,
        reused: false,
        ...(await firstConversationEvidence(agentId, baseline.rows.length)),
      };
    }

    return reconcile(agentId, before, outcome.detail);
  }

  /**
   * Run one attempt and clear the in-flight entry, whatever it returns.
   *
   * @param agentId the agent whose conversation is wanted
   * @returns the attempt's result, or a refusal when it threw unexpectedly
   */
  async function run(agentId: string): Promise<ConversationCreateResult> {
    try {
      return await attempt(agentId);
    } catch {
      // Every failure above is a value; a throw here is a wiring bug. It is still
      // one more way the question went unanswered, so it is reported rather than
      // surfaced.
      return { ok: false, code: "failed", detail: "the creation attempt failed unexpectedly" };
    } finally {
      inFlight.delete(agentId);
    }
  }

  return {
    createOrReuse(agentId: string): Promise<ConversationCreateResult> {
      if (!isNonEmptyString(agentId)) {
        return Promise.resolve({
          ok: false,
          code: "failed",
          detail: "an empty agent id cannot name an agent",
        });
      }

      if (lockedReason !== null) {
        return Promise.resolve({ ok: false, code: "locked", detail: lockedReason });
      }

      if (processOwner !== token) {
        // Another creator owns creation in this process. Refusing here is what
        // keeps "the guard is the only writer" true; a creator that wrote anyway
        // would make every later reconciliation unattributable.
        return Promise.resolve({
          ok: false,
          code: "locked",
          detail: "another creator in this process owns conversation creation",
        });
      }

      const running = inFlight.get(agentId);

      // A second request for the same agent waits for the first rather than
      // issuing its own: two frames for one click is two conversations, and the
      // second request's question is the first request's question.
      if (running !== undefined) return running;

      const request = run(agentId);

      inFlight.set(agentId, request);

      return request;
    },

    refresh(agentId: string): void {
      openQuestions.delete(agentId);
    },

    lock(reason?: string): void {
      lockedReason = reason ?? LOCKED_DETAIL;
    },

    dispose(): void {
      lockedReason = DISPOSED_DETAIL;

      // The claim is the module's, not the instance's, so it is given back: a
      // creator for a replaced engine has to be able to take it.
      if (processOwner === token) processOwner = null;
    },
  };
}
