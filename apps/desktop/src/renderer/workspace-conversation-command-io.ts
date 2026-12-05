/**
 * The workspace's conversation write verbs: rename, fork, and the branch-and-ask
 * pair built from them, for one window.
 *
 * Why this module exists
 *   A slash command is not the only entry that renames or branches a
 *   conversation: the rail's row menu asks the same questions, and the session
 *   actions module already owns creation and resume for both. These two verbs are
 *   the other half of that vocabulary, in one object so the command entry and the
 *   row menu cannot grow two different answers for one press.
 *
 * What a write answers
 *   Nothing here trusts an engine answer to mean the record moved. A rename is
 *   done when the listing reads the conversation back with the new title; a fork
 *   is done when the listing reads the child back under the same agent. The
 *   update and fork wires carry no runtime scope, so the listing is the identity
 *   proof this window already knows how to read. The one write this host will not
 *   make through an agent's built-in conversation is a rename: its record belongs
 *   to the agent, and the local store refuses the update. Forking it stays
 *   supported through the agent-direct pair, which the main process turns into a
 *   fork body naming the agent.
 *
 * What an unproved answer is
 *   A write that reached the engine and cannot be read back is `unknown`, never
 *   `refused`: the record may have moved, and that distinction is what a surface
 *   needs before it decides to retry. A closed transport verdict -- not
 *   connected, timed out, malformed response, send failed -- is unknown for the
 *   same reason: only an accepted write or an explicit rejection is a definite
 *   conclusion, and nothing here repeats a request that may have landed. The
 *   branch-and-ask pair carries the branch it created even when the question that
 *   followed it did not leave, so a failure after a successful fork can be
 *   recovered from instead of repeated.
 *
 * What an entry must bring
 *   The pair is trusted as the caller read it, because the caller is a pane's
 *   command port and the pair is that pane's host-confirmed binding: a pinned pane
 *   acts on the conversation it draws, not on the workspace the window's rail
 *   happens to show. The window's agent is a witness only for a pane that follows
 *   the window, and that comparison stays with the ports that hold the binding
 *   (`portsForPane` in the session command transport), so this module never grows a
 *   second answer for the same pair. What it does keep is the generation taken
 *   before every request: an answer that arrives after the window's target moved is
 *   not applied to the new target, and a window with no workspace at all refuses
 *   the write before the runtime is asked. Home fencing, and the pane claim a write
 *   route may require, stay in the main process; this seam is token-free so one
 *   adapter can attach a token without the shared logic knowing about it.
 *
 * What is deliberately absent
 *   No wire vocabulary and no capability call: the four functions a caller
 *   passes in are the page's own channels, so this module stays testable without
 *   a bridge and the shell keeps owning its IPC. It also never reads history,
 *   opens a tab, or writes a draft. A draft belongs to the surface that holds it,
 *   and a failure here must leave it exactly as the surface found it -- which is
 *   why {@link WorkspaceConversationCommandIo.btw} reports what it did and never
 *   retries on its own. The narrowing those reports need lives beside this file
 *   in `workspace-conversation-command-readback.ts`, so this module stays the
 *   decisions and that one stays the parsing.
 */

import { isRecord } from "./workspace-conversation-list-reading.js";
import type {
  ConversationListRequest,
  ConversationOpenTarget,
} from "./workspace-conversation-list-state.js";
import {
  createListedRowReader,
  forkedIdOf,
  readSendAnswer,
  readWriteAnswer,
  textOf,
} from "./workspace-conversation-command-readback.js";

/**
 * The longest title a rename may carry.
 *
 * The limit matches the host's own guard, so a command produces the same
 * refusal a row menu does rather than a shorter or longer one.
 */
const MAX_TITLE_CHARS = 200;

/** The engine's id for an agent's built-in conversation (agent-direct mode). */
const DEFAULT_CONVERSATION_ID = "default";

/** Why a write produced no change on this attempt. */
export type WorkspaceWriteRefusalCode =
  | "no-agent"
  | "unavailable"
  | "in-flight"
  | "bad-target"
  | "bad-title"
  | "default-conversation"
  | "write-refused";

/** Why a write's outcome could not be established. */
export type WorkspaceWriteUnknownCode =
  "transport" | "malformed" | "target-changed" | "read-refused" | "unproven";

/** A request this window refused to send, or one the engine refused. */
export interface WorkspaceWriteRefusal {
  readonly status: "refused";
  /** The agent the request named, or `null` when it named none. */
  readonly agentId: string | null;
  readonly code: WorkspaceWriteRefusalCode;
  /** The engine's or listing's own sentence, when the answer carried one. */
  readonly reason: string | null;
}

/** A request whose effect on the record could not be established. */
export interface WorkspaceWriteUnknown {
  readonly status: "unknown";
  /** The agent the request named, or `null` when it named none. */
  readonly agentId: string | null;
  readonly code: WorkspaceWriteUnknownCode;
  /** The listing's own refusal sentence, for the one code that carries one. */
  readonly reason: string | null;
}

/** What one rename did. */
export type WorkspaceRenameOutcome =
  | {
      readonly status: "renamed";
      /** The pair the title was proved for. */
      readonly target: ConversationOpenTarget;
      readonly title: string;
    }
  | WorkspaceWriteRefusal
  | WorkspaceWriteUnknown;

/** What one fork did. */
export type WorkspaceForkOutcome =
  | {
      readonly status: "forked";
      readonly parent: ConversationOpenTarget;
      /** The child the fork named and the listing read back under the parent's agent. */
      readonly branch: ConversationOpenTarget;
      /** The child's listed title, or `null` when the listing states none yet. */
      readonly title: string | null;
    }
  | WorkspaceWriteRefusal
  | WorkspaceWriteUnknown;

/** Which step of a branch-and-ask attempt a report belongs to. */
export type WorkspaceBtwStage = "request" | "fork" | "send";

/** Why a branch-and-ask attempt produced no accepted message. */
export type WorkspaceBtwFailureCode = WorkspaceWriteRefusalCode | "bad-question" | "send-refused";

/** Why a branch-and-ask attempt's effect could not be established. */
export type WorkspaceBtwUnknownCode = WorkspaceWriteUnknownCode | "send-unconfirmed";

/** What one branch-and-ask attempt did, in the three states a surface can act on. */
export type WorkspaceBtwOutcome =
  | {
      readonly status: "sent";
      readonly parent: ConversationOpenTarget;
      /** The branch the question was sent into; never the parent's own pair. */
      readonly branch: ConversationOpenTarget;
      readonly title: string | null;
    }
  | {
      readonly status: "failed";
      readonly stage: WorkspaceBtwStage;
      /** The pair the request named, or `null` when it named none. */
      readonly parent: ConversationOpenTarget | null;
      /**
       * The branch this attempt created, when the fork landed.
       *
       * Non-null here is the recoverable case: the branch exists, the question
       * did not leave, and the surface can offer the reader the branch instead
       * of asking again.
       */
      readonly branch: ConversationOpenTarget | null;
      readonly code: WorkspaceBtwFailureCode;
      readonly reason: string | null;
    }
  | {
      readonly status: "unknown";
      readonly stage: WorkspaceBtwStage;
      readonly parent: ConversationOpenTarget | null;
      /** The branch this attempt created, when one can be named. */
      readonly branch: ConversationOpenTarget | null;
      readonly code: WorkspaceBtwUnknownCode;
      readonly reason: string | null;
    };

/**
 * One rename request, in the shape the page's update channel takes.
 *
 * The page names the agent as well as the conversation because the update wire
 * carries no scope: the main process needs the pair to fence the home and the
 * agent, and this module needs it to refuse a target the window no longer shows.
 */
export interface WorkspaceConversationRenameRequest {
  readonly agentId: string;
  readonly conversationId: string;
  /** The trimmed title the reader asked for. */
  readonly title: string;
}

/** One fork request; the pair is the conversation to branch. */
export interface WorkspaceConversationForkRequest {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * One send request into an explicit pair.
 *
 * The target is always named. A request without one is the page's primary
 * conversation, and a branch is never that: a fallback here would put the
 * reader's question into the conversation they asked to leave.
 */
export interface WorkspaceConversationSendRequest {
  readonly agentId: string;
  readonly conversationId: string;
  readonly text: string;
}

/**
 * What the write verbs need from outside; every function is already live.
 *
 * `updateConversation` and `forkConversation` are the page's own routes: each
 * forwards the engine's command reply unread, because the renderer may only
 * type-import the packages that parse the wire. The listing and send routes are
 * the ones the rail and the composer already use.
 */
export interface WorkspaceConversationCommandIoOptions {
  /** Hand one update request to the main process; its answer stays untrusted. */
  readonly updateConversation: (request: WorkspaceConversationRenameRequest) => Promise<unknown>;
  /** Hand one fork request to the main process; its answer stays untrusted. */
  readonly forkConversation: (request: WorkspaceConversationForkRequest) => Promise<unknown>;
  /** Read one page of the listing the rail reads, for one agent. */
  readonly readConversations: (request: ConversationListRequest) => Promise<unknown>;
  /** Send one message into the named pair; an explicit target is required. */
  readonly sendMessage: (request: WorkspaceConversationSendRequest) => Promise<unknown>;
  /**
   * The agent the window shows now, or `null` when it shows none.
   *
   * Read only to refuse a write while the window has no workspace at all. The pair
   * a verb receives is the target, because the caller is the pane's command port
   * and the pair is the pane's host-confirmed binding; a window that names another
   * agent describes a workspace this pane does not follow, not a moved target.
   */
  readonly currentAgentId: () => string | null;
  /**
   * A counter that moves when the window's target does.
   *
   * Compared before and after every request, so an answer that arrives after the
   * reader switched agents is never applied to the new one.
   */
  readonly generation: () => number;
  /** Whether this window can reach the main process at all; defaults to yes. */
  readonly available?: (() => boolean) | undefined;
  /** Diagnostic sink; codes and ids only, never an answer's log sentence. */
  readonly log?: ((code: string, detail?: Readonly<Record<string, unknown>>) => void) | undefined;
}

/** The handle a surface holds for the lifetime of one window. */
export interface WorkspaceConversationCommandIo {
  /**
   * Rename one conversation and read the title back.
   *
   * A blank or over-long title, and an agent's built-in conversation, are
   * refused before anything travels. The conversation is renamed when the
   * listing reads its row back with the new title.
   *
   * @param target the trusted pair, as the surface read it
   * @param title the reader's words; surrounding whitespace is dropped
   * @returns what the request did
   */
  rename(target: ConversationOpenTarget, title: string): Promise<WorkspaceRenameOutcome>;
  /**
   * Fork one conversation and read the child back.
   *
   * The child's id is the one the fork answer named; the listing is what proves
   * the child belongs to the parent's agent, because the wire carries no agent
   * field for it. The agent's built-in conversation is forked in agent-direct
   * mode: the page names the pair, and the main process adds the agent to the
   * fork body. A fork answer that names no child is `malformed`: the fork may
   * have happened, so it is not reported as a refusal.
   *
   * @param target the trusted pair, as the surface read it
   * @returns the branch, a refusal, or why neither could be established
   */
  fork(target: ConversationOpenTarget): Promise<WorkspaceForkOutcome>;
  /**
   * Fork, then send the reader's question into the branch alone.
   *
   * One write travels at a time per conversation. The question is sent with the
   * child's explicit pair and is never retried: when the send fails or its
   * outcome is unknown, the returned result still names the branch, and the
   * caller keeps the draft it asked with. A fork that did not complete reports
   * `stage: "fork"` with no branch, so the two failures cannot be confused.
   *
   * @param target the trusted pair, as the surface read it
   * @param text the question; surrounding whitespace is dropped
   * @returns sent, failed, or unknown, with the branch when one was created
   */
  btw(target: ConversationOpenTarget, text: string): Promise<WorkspaceBtwOutcome>;
  /** Whether one conversation has a write travelling right now. */
  isWriting(target: ConversationOpenTarget): boolean;
  /** Make every later receipt a no-op; the window that owned this is gone. */
  dispose(): void;
}

/**
 * Narrow one pair a caller handed in.
 *
 * A surface passes this module a value it built from its own state, but a
 * command's target can come from tokenised input, so the pair is read rather
 * than asserted: an empty or non-string half is a bad target, not a runtime
 * error inside a promise callback.
 *
 * @param value any value
 * @returns the pair, or `null` when either half is missing
 */
function readTarget(value: unknown): ConversationOpenTarget | null {
  if (!isRecord(value)) return null;

  const agentId = textOf(value["agentId"]);
  const conversationId = textOf(value["conversationId"]);

  if (agentId === null || conversationId === null) return null;

  return { agentId, conversationId };
}

/** @param pair one conversation pair @returns the key one write is serialised under */
function keyOf(pair: ConversationOpenTarget): string {
  return `${pair.agentId}\u0000${pair.conversationId}`;
}

/** Where one attempt stands after the target guards. */
type TargetGate =
  | {
      readonly kind: "ok";
      readonly pair: ConversationOpenTarget;
      readonly epoch: number;
      readonly key: string;
    }
  | { readonly kind: "refused"; readonly refusal: WorkspaceWriteRefusal };

/** One fork attempt, before the public outcome is chosen. */
type BranchAttempt =
  | {
      readonly kind: "branched";
      readonly branch: ConversationOpenTarget;
      readonly title: string | null;
    }
  | {
      readonly kind: "refused";
      readonly code: WorkspaceWriteRefusalCode;
      readonly reason: string | null;
    }
  | {
      readonly kind: "unknown";
      readonly code: WorkspaceWriteUnknownCode;
      readonly reason: string | null;
      /** The child the fork named, when the answer named one. */
      readonly branch: ConversationOpenTarget | null;
    };

/** One refusal answer. */
function refused(
  agentId: string | null,
  code: WorkspaceWriteRefusalCode,
  reason: string | null,
): WorkspaceWriteRefusal {
  return { status: "refused", agentId, code, reason };
}

/** One unknown answer. */
function unknown(
  agentId: string | null,
  code: WorkspaceWriteUnknownCode,
  reason: string | null,
): WorkspaceWriteUnknown {
  return { status: "unknown", agentId, code, reason };
}

/** One failed branch-and-ask answer. */
function btwFailed(
  stage: WorkspaceBtwStage,
  parent: ConversationOpenTarget | null,
  branch: ConversationOpenTarget | null,
  code: WorkspaceBtwFailureCode,
  reason: string | null,
): WorkspaceBtwOutcome {
  return { status: "failed", stage, parent, branch, code, reason };
}

/** One branch-and-ask answer whose effect could not be established. */
function btwUncertain(
  stage: WorkspaceBtwStage,
  parent: ConversationOpenTarget | null,
  branch: ConversationOpenTarget | null,
  code: WorkspaceBtwUnknownCode,
  reason: string | null,
): WorkspaceBtwOutcome {
  return { status: "unknown", stage, parent, branch, code, reason };
}

/**
 * Build the conversation write verbs for one window.
 *
 * Nothing is read or written here: the caller decides when a surface asks, which
 * is what keeps this a seam rather than an owner of I/O.
 *
 * @param options the channels, the live target and the diagnostic sink
 * @returns the handle every entry calls
 */
export function createWorkspaceConversationCommandIo(
  options: WorkspaceConversationCommandIoOptions,
): WorkspaceConversationCommandIo {
  const log = options.log ?? ((): void => undefined);
  const available = options.available ?? ((): boolean => true);

  /** Conversations with a write in flight; one entry means one write. */
  const writing = new Set<string>();
  let disposed = false;

  /** Whether the window's target moved, or the handle was released, since `epoch`. */
  function stale(epoch: number): boolean {
    return disposed || options.generation() !== epoch;
  }

  /** The agent the window shows, or `null` when it shows none. */
  function currentAgent(): string | null {
    return textOf(options.currentAgentId());
  }

  /**
   * Read one target and the generation it is made under.
   *
   * The pair is the target. Its caller is the pane's command port, and the pair it
   * hands in is that pane's host-confirmed binding: whether the window's agent is a
   * witness for this pane is already decided where the binding is held, so comparing
   * the two here would be a second target rule that answers differently for exactly
   * the pinned panes this pair describes. The pair is not re-listed either -- the
   * listing read after a write is what proves the record, and asking twice would be
   * two reads for one answer. What remains here is the pair's shape, the one fact the
   * window still owns (whether it has a workspace at all), and the epoch a late
   * answer is judged against.
   *
   * @param value the caller's target
   * @returns the pair with its epoch, or why it cannot be written
   */
  function gate(value: unknown): TargetGate {
    const pair = readTarget(value);

    if (pair === null) {
      return { kind: "refused", refusal: refused(null, "bad-target", null) };
    }

    if (currentAgent() === null) {
      return { kind: "refused", refusal: refused(pair.agentId, "no-agent", null) };
    }

    return { kind: "ok", pair, epoch: options.generation(), key: keyOf(pair) };
  }

  /** The listing searcher every proof uses, over the page's own channel. */
  const readRows = createListedRowReader(options.readConversations);

  /** One rename, after the guards. */
  async function performRename(
    pair: ConversationOpenTarget,
    title: string,
    epoch: number,
  ): Promise<WorkspaceRenameOutcome> {
    let reply: unknown;

    try {
      reply = await options.updateConversation({
        agentId: pair.agentId,
        conversationId: pair.conversationId,
        title,
      });
    } catch {
      return unknown(pair.agentId, stale(epoch) ? "target-changed" : "transport", null);
    }

    const answer = readWriteAnswer(reply);

    if (answer.kind === "unreadable") {
      return unknown(pair.agentId, stale(epoch) ? "target-changed" : "malformed", null);
    }

    if (answer.kind === "unconfirmed") {
      return unknown(pair.agentId, stale(epoch) ? "target-changed" : answer.code, null);
    }

    if (answer.kind === "refused") {
      if (stale(epoch)) return unknown(pair.agentId, "target-changed", null);

      return refused(pair.agentId, "write-refused", answer.reason);
    }

    if (stale(epoch)) return unknown(pair.agentId, "target-changed", null);

    const reading = await readRows.findRow(pair.agentId, pair.conversationId);

    if (stale(epoch)) return unknown(pair.agentId, "target-changed", null);

    if (reading.kind === "refused") {
      return unknown(pair.agentId, "read-refused", reading.reason);
    }

    if (reading.kind === "unreadable") return unknown(pair.agentId, reading.code, null);

    if (reading.kind === "absent") {
      log("CONVERSATION_RENAME_UNPROVEN", { conversationId: pair.conversationId });

      return unknown(pair.agentId, "unproven", null);
    }

    if (reading.agentId !== pair.agentId) {
      log("CONVERSATION_RENAME_FOREIGN_ROW", { agentId: reading.agentId });

      return unknown(pair.agentId, "unproven", null);
    }

    if (reading.title !== title) {
      log("CONVERSATION_RENAME_UNPROVEN", { conversationId: pair.conversationId });

      return unknown(pair.agentId, "unproven", null);
    }

    return { status: "renamed", target: pair, title };
  }

  /** One fork, after the target guards but without the write lock. */
  async function runFork(pair: ConversationOpenTarget, epoch: number): Promise<BranchAttempt> {
    let reply: unknown;

    try {
      reply = await options.forkConversation({
        agentId: pair.agentId,
        conversationId: pair.conversationId,
      });
    } catch {
      return {
        kind: "unknown",
        code: stale(epoch) ? "target-changed" : "transport",
        reason: null,
        branch: null,
      };
    }

    const answer = readWriteAnswer(reply);

    if (answer.kind === "unreadable") {
      return {
        kind: "unknown",
        code: stale(epoch) ? "target-changed" : "malformed",
        reason: null,
        branch: null,
      };
    }

    if (answer.kind === "unconfirmed") {
      return {
        kind: "unknown",
        code: stale(epoch) ? "target-changed" : answer.code,
        reason: null,
        branch: null,
      };
    }

    if (answer.kind === "refused") {
      if (stale(epoch)) {
        return { kind: "unknown", code: "target-changed", reason: null, branch: null };
      }

      return { kind: "refused", code: "write-refused", reason: answer.reason };
    }

    const childId = forkedIdOf(answer.data);

    if (childId === null) {
      log("CONVERSATION_FORK_UNNAMED", { conversationId: pair.conversationId });

      return { kind: "unknown", code: "malformed", reason: null, branch: null };
    }

    const branch: ConversationOpenTarget = { agentId: pair.agentId, conversationId: childId };

    if (stale(epoch)) {
      return { kind: "unknown", code: "target-changed", reason: null, branch };
    }

    const reading = await readRows.findRow(pair.agentId, childId);

    if (stale(epoch)) {
      return { kind: "unknown", code: "target-changed", reason: null, branch };
    }

    if (reading.kind === "refused") {
      return { kind: "unknown", code: "read-refused", reason: reading.reason, branch };
    }

    if (reading.kind === "unreadable") {
      return { kind: "unknown", code: reading.code, reason: null, branch };
    }

    if (reading.kind === "absent") {
      log("CONVERSATION_FORK_UNLISTED", { conversationId: childId });

      return { kind: "unknown", code: "unproven", reason: null, branch };
    }

    if (reading.agentId !== pair.agentId) {
      log("CONVERSATION_FORK_FOREIGN_ROW", { agentId: reading.agentId });

      return { kind: "unknown", code: "unproven", reason: null, branch };
    }

    return { kind: "branched", branch, title: reading.title };
  }

  /** Turn one fork attempt into the public outcome. */
  function forkOutcomeOf(
    attempt: BranchAttempt,
    parent: ConversationOpenTarget,
  ): WorkspaceForkOutcome {
    if (attempt.kind === "branched") {
      return { status: "forked", parent, branch: attempt.branch, title: attempt.title };
    }

    if (attempt.kind === "refused") {
      return refused(parent.agentId, attempt.code, attempt.reason);
    }

    return unknown(parent.agentId, attempt.code, attempt.reason);
  }

  /** One branch-and-ask attempt, after the request guards. */
  async function performBtw(
    pair: ConversationOpenTarget,
    text: string,
    epoch: number,
  ): Promise<WorkspaceBtwOutcome> {
    const attempt = await runFork(pair, epoch);

    if (attempt.kind === "refused") {
      return btwFailed("fork", pair, null, attempt.code, attempt.reason);
    }

    if (attempt.kind === "unknown") {
      return btwUncertain("fork", pair, attempt.branch, attempt.code, attempt.reason);
    }

    const branch = attempt.branch;

    // The child exists now: the branch is reported even when the window moved
    // before the question could leave, so the surface can offer it back.
    if (stale(epoch)) {
      return btwUncertain("send", pair, branch, "target-changed", null);
    }

    let reply: unknown;

    try {
      reply = await options.sendMessage({
        agentId: branch.agentId,
        conversationId: branch.conversationId,
        text,
      });
    } catch {
      // The message may have left before the channel threw. Nothing here retries
      // and nothing here claims a failure it cannot prove.
      log("CONVERSATION_BTW_SEND_UNCONFIRMED", { conversationId: branch.conversationId });

      return btwUncertain("send", pair, branch, "send-unconfirmed", null);
    }

    const answer = readSendAnswer(reply);

    if (answer.kind === "sent") {
      return { status: "sent", parent: pair, branch, title: attempt.title };
    }

    if (answer.kind === "refused") {
      return btwFailed("send", pair, branch, "send-refused", answer.reason);
    }

    log("CONVERSATION_BTW_SEND_UNCONFIRMED", { conversationId: branch.conversationId });

    return btwUncertain("send", pair, branch, "send-unconfirmed", null);
  }

  return {
    async rename(target, rawTitle) {
      if (!available()) return refused(null, "unavailable", null);

      const gateReading = gate(target);

      if (gateReading.kind === "refused") return gateReading.refusal;

      const pair = gateReading.pair;

      // The built-in conversation's record is the agent's own; neither verb
      // writes through it on this host, and neither borrows another row.
      if (pair.conversationId === DEFAULT_CONVERSATION_ID) {
        return refused(pair.agentId, "default-conversation", null);
      }

      const title = textOf(rawTitle);

      if (title === null || title.length > MAX_TITLE_CHARS) {
        return refused(pair.agentId, "bad-title", null);
      }

      if (disposed) return unknown(pair.agentId, "target-changed", null);
      if (writing.has(gateReading.key)) return refused(pair.agentId, "in-flight", null);

      writing.add(gateReading.key);

      try {
        return await performRename(pair, title, gateReading.epoch);
      } finally {
        writing.delete(gateReading.key);
      }
    },

    async fork(target) {
      if (!available()) return refused(null, "unavailable", null);

      const gateReading = gate(target);

      if (gateReading.kind === "refused") return gateReading.refusal;

      const pair = gateReading.pair;

      if (disposed) return unknown(pair.agentId, "target-changed", null);
      if (writing.has(gateReading.key)) return refused(pair.agentId, "in-flight", null);

      writing.add(gateReading.key);

      try {
        return forkOutcomeOf(await runFork(pair, gateReading.epoch), pair);
      } finally {
        writing.delete(gateReading.key);
      }
    },

    async btw(target, rawText) {
      if (!available()) return btwFailed("request", null, null, "unavailable", null);

      const gateReading = gate(target);

      if (gateReading.kind === "refused") {
        return btwFailed(
          "request",
          null,
          null,
          gateReading.refusal.code,
          gateReading.refusal.reason,
        );
      }

      const pair = gateReading.pair;

      const text = textOf(rawText);

      if (text === null) return btwFailed("request", pair, null, "bad-question", null);

      if (disposed) return btwUncertain("request", pair, null, "target-changed", null);
      if (writing.has(gateReading.key)) return btwFailed("request", pair, null, "in-flight", null);

      writing.add(gateReading.key);

      try {
        return await performBtw(pair, text, gateReading.epoch);
      } finally {
        writing.delete(gateReading.key);
      }
    },

    isWriting(target) {
      const pair = readTarget(target);

      return pair !== null && writing.has(keyOf(pair));
    },

    dispose() {
      disposed = true;
      writing.clear();
    },
  };
}
