/**
 * The desktop window's half of the conversation commands a page can run.
 *
 * Why this is a separate module
 *   The shared page owns the command table, the parsing and the receipt line; it
 *   never learns which shell it is running in. What it does need is one object per
 *   confirmed binding that answers "may this path run here" and "run it, and tell
 *   me what it came to". Everything that makes those two answers safe -- which
 *   conversation the command acts on, which agent owns it, and what happens when
 *   the window moves while an answer travels -- belongs to the window, which is
 *   the only side holding the binding.
 *
 * Why the binding is the host's and not the page's
 *   A page can only say which conversation id it draws. It cannot say which home
 *   that id belongs to, which connection generation the window is on, or which
 *   agent owns the conversation: those are facts the composition root settled when
 *   it bound the runtime. A command that trusted the page's own words for them
 *   could act on a conversation the reader is not looking at, and the difference is
 *   invisible until a create lands in somebody else's workspace. So the four facts
 *   travel in from the host, and the page contributes a path and arguments only.
 *
 * Why a command never opens another agent's conversation
 *   The resume half of the session actions resolves a named conversation against
 *   the listing the window reads for the agent it shows. A pane may be pinned to a
 *   different agent's conversation, so a resolved target is compared with the
 *   binding's owner before it is opened: a mismatch is answered as a refusal, and
 *   nothing navigates. The same rule applies to an answer that arrives after the
 *   reader switched agents: it is reported as unestablished rather than applied to
 *   the workspace now on screen. A pinned pane is not that reader switching: the
 *   binding it was built with is the target it draws and acts on, so the window's
 *   agent is only a witness for a pane that follows the window. The host states
 *   which pane it is with `SessionCommandPorts.followsWindow`; `portsForPane`
 *   reads that fact rather than inferring it from the current agent, because a
 *   pinned pane can happen to show the same agent the window does when a command
 *   is pressed.
 *
 * What is deliberately absent
 *   No wire vocabulary: the verbs that create, resolve, reopen and read are
 *   functions the window passes in, so this module stays testable without a
 *   bridge. Rename and fork are optional: the routes exist, but the adapter that
 *   presents one pane's claim for them is not part of this module. A window that
 *   supplies no such adapter simply does not advertise those paths, and the shared
 *   layer draws its own "not wired here" sentence instead of a completion nobody
 *   produced.
 */

import { createContext, useContext, type ReactElement, type ReactNode } from "react";

import type { Block } from "@haruyuki/protocol";
import type { ConversationCommandTransport, ReloadCommandResult } from "@haruyuki/ui";

import { CONVERSATION_HISTORY_CHANNEL, type ConversationHistoryReply } from "../shared/bridge.js";
import { clearSupportNow } from "./clear-support-store.js";
import type { WorkspaceConversationCommandIo } from "./workspace-conversation-command-io.js";
import type {
  WorkspaceCreateOutcome,
  WorkspaceResumeOutcome,
} from "./workspace-session-commands.js";

/**
 * The confirmed binding a command is filed under.
 *
 * These are the four facts the shared run store keys a receipt by. `homeId` and
 * `connectionGeneration` are the engine home and the activation of it, so a
 * restart or a home switch is a different binding even when the agent and
 * conversation ids read the same. `agentId` is never absent: a command with no
 * owner to act on is not offered at all.
 */
export interface SessionCommandBinding {
  /** The engine home the window reads, as the renderer's opaque token. */
  readonly homeId: string | null;
  /** Which activation of that home the command was issued under. */
  readonly connectionGeneration: string | null;
  /** The agent that owns the conversation the page shows. */
  readonly agentId: string;
  /** The conversation the page shows, or `null` before one is bound. */
  readonly conversationId: string | null;
}

/** One confirmed conversation pair, as a navigation request names it. */
export interface SessionCommandTarget {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What one fork attempt produced, in the shapes a caller can act on. */
export type SessionForkReply =
  | {
      readonly kind: "forked";
      /** The branch's own conversation id; the caller decides whether to open it. */
      readonly conversationId: string;
    }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unknown" };

/**
 * What one branch-and-ask attempt produced.
 *
 * The branch travels even when the question did not leave: the fork landed, and
 * the reader can recover from a failed send by using the branch rather than by
 * asking for a second fork. `unknown` is the absence of an answer, not a refusal.
 */
export type SessionBtwReply =
  | { readonly kind: "sent"; readonly branch: SessionCommandTarget }
  | {
      readonly kind: "failed";
      readonly branch: SessionCommandTarget | null;
      readonly reason: string | null;
    }
  | { readonly kind: "unknown"; readonly branch: SessionCommandTarget | null };

/**
 * What the window supplies to a command.
 *
 * Every function is already live: creating and resume resolution are the same
 * session actions the rail's own button calls, opening is the frame's ordinary
 * navigation, and history is the channel the transcript already reads. `rename`
 * and `fork` are optional because their adapter has to present the pane's verified
 * claim; this module never sees a token and never names a channel.
 */
export interface SessionCommandPorts {
  /** Ask for one agent's conversation, through the window's shared session action. */
  readonly create: (agentId: string) => Promise<WorkspaceCreateOutcome>;
  /**
   * Resolve a resume argument against the listing for one agent.
   *
   * The pane names its own confirmed owner, so a pinned pane's `/resume` reads
   * that agent's listing instead of the workspace the rail shows. A window that
   * has not wired the second argument ignores it and keeps resolving for the
   * agent it shows; the command surface never restates the pane's binding.
   */
  readonly resume: (query: string | null, agentId?: string) => Promise<WorkspaceResumeOutcome>;
  /** Navigate the frame to one confirmed pair. */
  readonly open: (target: SessionCommandTarget) => void;
  /** Read one page of one conversation's history, newest page first. */
  readonly readHistory: (
    target: SessionCommandTarget,
    before: string | null,
  ) => Promise<ConversationHistoryReply>;
  /**
   * The agent the window shows now, for the target guard.
   *
   * A witness only for a pane that follows the window. The host states which
   * pane this is with {@link SessionCommandPorts.followsWindow}; `portsForPane`
   * below hands a pinned pane its own agent here instead.
   */
  readonly currentAgentId: () => string | null;
  /**
   * Whether this pane's commands act on the window's agent or on its own.
   *
   * The window hands one set of verbs to every pane it draws, but whether this
   * pane follows the window is a per-pane fact its assembly already holds. It is
   * stated on the verbs the pane reads (`false` for a pinned pane) instead of
   * being inferred from the window's current agent: a pinned pane that happens
   * to name the window's agent at press time is still pinned, and a later window
   * move must not be read as this pane moving.
   */
  readonly followsWindow?: boolean;
  /** Rename one confirmed conversation, when this window has the route wired. */
  readonly rename?: (target: SessionCommandTarget, title: string) => Promise<ReloadCommandResult>;
  /** Fork one confirmed conversation, when this window has the route wired. */
  readonly fork?: (target: SessionCommandTarget) => Promise<SessionForkReply>;
  /** Fork one confirmed conversation and ask a question in the branch alone. */
  readonly btw?: (target: SessionCommandTarget, question: string) => Promise<SessionBtwReply>;
  /**
   * Build the conversation write verbs for this pane.
   *
   * The pane supplies the claim its own bind was issued, because a write route
   * names one verified claim rather than a pair any caller can restate. The token
   * never crosses this module: the factory's closures present it, and the replies
   * mapped here carry only what a surface can act on.
   */
  readonly conversationIo?: (claimToken: () => string | null) => WorkspaceConversationCommandIo;
}

/**
 * Map the conversation write verbs onto the port shapes a command judges.
 *
 * The write module reports three states per verb -- the record proved, a refusal,
 * or an effect nobody could establish -- and each maps to the one arm the page
 * already draws. Nothing is re-read or retried here: a write that answered
 * `unknown` may have landed, and asking again is the surface's decision, not
 * this adapter's.
 *
 * @param ports the window's verbs
 * @param io the write verbs for this pane
 * @returns the same verbs with `rename`, `fork` and `btw` supplied
 */
export function sessionCommandPortsWithConversationIo(
  ports: SessionCommandPorts,
  io: WorkspaceConversationCommandIo,
): SessionCommandPorts {
  return {
    ...ports,
    rename: async (target, title) => {
      const outcome = await io.rename(target, title);

      switch (outcome.status) {
        case "renamed":
          return { kind: "completed", output: null };
        case "refused":
          return { kind: "refused", reason: outcome.reason };
        case "unknown":
          return { kind: "unknown" };
      }
    },
    fork: async (target) => {
      const outcome = await io.fork(target);

      switch (outcome.status) {
        case "forked":
          return { kind: "forked", conversationId: outcome.branch.conversationId };
        case "refused":
          return { kind: "refused", reason: outcome.reason };
        case "unknown":
          return { kind: "unknown" };
      }
    },
    btw: async (target, question) => {
      const outcome = await io.btw(target, question);

      switch (outcome.status) {
        case "sent":
          return { kind: "sent", branch: outcome.branch };
        case "failed":
          return { kind: "failed", branch: outcome.branch, reason: outcome.reason };
        case "unknown":
          return { kind: "unknown", branch: outcome.branch };
      }
    },
  };
}

/**
 * State one pane's target fact on the verbs its commands read.
 *
 * The window's verbs are shared by every pane, so the one fact that differs --
 * whether this pane follows the window -- has to travel with them. It is set
 * here rather than inferred later: a pane pinned to the window's own agent at
 * press time is still pinned, and the guard must not read a later window move as
 * this pane moving.
 *
 * @param ports the window's verbs
 * @param io this pane's write handle, when it has one
 * @param followsWindow whether this pane follows the window's agent
 * @returns the verbs with the pane's target fact stated
 */
export function sessionCommandPortsForPane(
  ports: SessionCommandPorts,
  io: WorkspaceConversationCommandIo | undefined,
  followsWindow: boolean,
): SessionCommandPorts {
  const verbs = io === undefined ? ports : sessionCommandPortsWithConversationIo(ports, io);

  return { ...verbs, followsWindow };
}

/**
 * The bridge surface one history read needs.
 *
 * Spelled here rather than imported from the preload so a test can answer with a
 * plain object: the module never touches `window`, it is handed the bridge.
 */
export interface SessionHistoryBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/**
 * Read one page of one conversation's history over the shell's bridge.
 *
 * The payload carries the pair the host confirmed and never anything the page
 * said. The answer is narrowed before it crosses into this module: an unreadable
 * page is a question nobody answered, and the runner reports it as such rather
 * than drawing an empty transcript nobody produced.
 *
 * @param bridge the preload bridge
 * @param target the conversation to read
 * @param before the oldest id the caller already holds, or `null` for the newest page
 * @returns the page the main process read
 */
export async function readConversationHistory(
  bridge: SessionHistoryBridge,
  target: SessionCommandTarget,
  before: string | null,
): Promise<ConversationHistoryReply> {
  const reply = await bridge.invoke(CONVERSATION_HISTORY_CHANNEL, {
    agentId: target.agentId,
    conversationId: target.conversationId,
    ...(before === null ? {} : { before }),
  });

  if (typeof reply !== "object" || reply === null) throw new Error("the shell answered nothing");

  const record = reply as Record<string, unknown>;
  const blocks = record["blocks"];
  const hasMore = record["hasMore"];
  const cursor = record["cursor"];
  const error = record["error"];

  if (
    !Array.isArray(blocks) ||
    typeof hasMore !== "boolean" ||
    (cursor !== null && typeof cursor !== "string") ||
    (error !== null && typeof error !== "string")
  ) {
    throw new Error("the shell answered an unreadable page");
  }

  return { blocks: blocks as readonly Block[], hasMore, cursor, error };
}

/**
 * The paths this build can always perform.
 *
 * Only paths with a real Desktop destination are listed. A path that is absent is
 * answered by the shared layer with its own "not wired here" copy, which is the
 * truthful answer; advertising one that this module would then refuse would draw
 * a completion the reader never got.
 *
 * `/messages clear` stays absent: it is a different command, the local backend
 * refuses it by name, and it sits behind its own barrier. `/clear` is not in this
 * list either, and for a different reason: it is advertised only while the main
 * process has published proof that the live engine is the local build the
 * equivalence was measured on, so its availability is read rather than declared.
 */
const SESSION_COMMAND_PATHS: readonly string[] = [
  "new",
  "resume",
  "session id",
  "messages history",
];

/** @param value any value @returns the trimmed string it is, or `null` when blank */
function textOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const text = value.trim();

  return text === "" ? null : text;
}

/** @param raw the argument text the reader typed @returns its first word, or `null` */
function firstArg(raw: string): string | null {
  return textOf(raw.split(/\s+/, 1)[0]);
}

/**
 * Whether this command's target is still the one the pane shows.
 *
 * The binding is the pane's own confirmed pair, and a window that shows the same
 * agent is a second witness: a page that follows the window moves with it, so a
 * current agent that no longer names the binding is a page that moved. A pinned
 * pane has no such witness -- it does not follow the window -- and
 * {@link portsForPane} hands the guard the pane's own agent in that case, so an
 * answer is unestablished only when the binding itself can no longer be
 * established.
 *
 * @param binding the binding the command was issued under
 * @param ports the target guard's verbs, as the pane narrowed them
 * @returns whether the two still agree
 */
function stillBound(binding: SessionCommandBinding, ports: SessionCommandPorts): boolean {
  return ports.currentAgentId() === binding.agentId;
}

/**
 * The window's verbs with the target this pane's commands act on.
 *
 * A pinned pane does not follow the window, so the window's current agent says
 * nothing about whether this pane moved: the pane's own confirmed binding is the
 * target its commands read and write, and a window move while an answer travels
 * is not a reason to report that answer as unestablished. The host states the
 * fact when it hands the pane its verbs; it is not inferred from the current
 * agent, because a pinned pane can happen to show the same agent the window does
 * at press time and move with nothing afterwards.
 *
 * A pane that follows the window is its window: the live agent is the witness,
 * and a current agent that changes afterwards means the page moved with the
 * window, so the answer must not land in the new workspace. A window that names
 * no agent is not evidence either way, so the live value is kept and the run
 * reports unestablished rather than guessing.
 *
 * @param binding the pane's confirmed binding
 * @param ports the window's verbs, with this pane's target fact stated
 * @returns the verbs the run's target guard reads
 */
function portsForPane(
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): SessionCommandPorts {
  if (ports.followsWindow === false) return { ...ports, currentAgentId: () => binding.agentId };

  return ports;
}

/**
 * Ask for a new conversation and show it.
 *
 * The create is the window's single-flight action, so a repeated press cannot
 * create twice: the second is answered as a refusal and nothing opens. A created
 * conversation is opened only when the reader is still on the agent it belongs to;
 * otherwise the outcome is reported as unestablished and the reader keeps the
 * draft they typed, because only a completion lets the page consume it.
 *
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runNew(
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  const outcome = await ports.create(binding.agentId);

  if (outcome.status === "unknown") return { kind: "unknown" };

  if (outcome.status === "refused") {
    // Nothing was created: the input stays exactly where the reader left it.
    return { kind: "refused", reason: null };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };

  ports.open({ agentId: outcome.agentId, conversationId: outcome.conversationId });

  // The page consumes the line only on a completion, and the new conversation
  // gets its own draft slot, so the text typed here is not carried over.
  return { kind: "completed", output: null };
}

/**
 * Resolve a resume argument and show the confirmed conversation it names.
 *
 * A bare request has no target: the destination is the conversation list the
 * window already draws, so the answer names that list's ids rather than a guessed
 * conversation. A named request that resolves to another agent's pair is refused
 * and never opened.
 *
 * The pane's own agent travels with the request: the listing is read for the
 * binding the command acts on, not for whatever agent the window's rail shows.
 *
 * @param raw the argument text the reader typed
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runResume(
  raw: string,
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  const wanted = firstArg(raw);
  const outcome = await ports.resume(wanted, binding.agentId);

  switch (outcome.status) {
    case "resolved": {
      if (!stillBound(binding, ports)) return { kind: "unknown" };
      if (outcome.target.agentId !== binding.agentId) return { kind: "refused", reason: null };

      ports.open(outcome.target);

      return { kind: "completed", output: null };
    }
    case "choices": {
      // The rail already lists these rows; the receipt names the ids that can be
      // handed back to this same command, and nothing navigates on its own.
      return {
        kind: "completed",
        output:
          outcome.rows.length === 0
            ? null
            : outcome.rows.map((row) => row.conversationId).join(", "),
      };
    }
    case "not-found":
      return { kind: "refused", reason: null };
    case "refused":
      return { kind: "refused", reason: outcome.reason };
    case "unknown":
      return { kind: "unknown" };
  }
}

/**
 * Answer the conversation id the page is showing.
 *
 * The id is the host's own binding value, not anything the page or the input said,
 * so the reader can compare it with the session the shell believes it shows.
 *
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
function runSessionId(
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): ReloadCommandResult {
  if (binding.conversationId === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  return { kind: "completed", output: binding.conversationId };
}

/**
 * Read one page of the conversation's history, for the pair the host confirmed.
 *
 * The destination of `/messages history` is the transcript the page is already
 * showing, so the reading itself is the result: a successful page confirms the
 * command acted on the target the reader is looking at, and a refused read carries
 * the engine's own sentence because this side has no vocabulary to translate it.
 *
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runMessagesHistory(
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  if (binding.conversationId === null) return { kind: "refused", reason: null };
  if (!stillBound(binding, ports)) return { kind: "unknown" };

  let reply: ConversationHistoryReply;

  try {
    reply = await ports.readHistory(
      { agentId: binding.agentId, conversationId: binding.conversationId },
      null,
    );
  } catch {
    // A call that threw is a question nobody answered, not the engine's refusal.
    return { kind: "unknown" };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (typeof reply?.error === "string") return { kind: "refused", reason: reply.error };
  if (!Array.isArray(reply?.blocks)) return { kind: "unknown" };

  return { kind: "completed", output: null };
}

/**
 * Rename the conversation the page shows.
 *
 * The title is the reader's free text, so it is kept as typed rather than
 * re-tokenised. The write itself is the adapter's: this module supplies the
 * confirmed pair and judges the answer, and the adapter supplies the claim the
 * main process verified for this pane.
 *
 * @param raw the title text the reader typed
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runSessionRename(
  raw: string,
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  const rename = ports.rename;
  const title = textOf(raw);

  if (rename === undefined || title === null || binding.conversationId === null) {
    return { kind: "refused", reason: null };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };

  try {
    return await rename(
      { agentId: binding.agentId, conversationId: binding.conversationId },
      title,
    );
  } catch {
    return { kind: "unknown" };
  }
}

/**
 * Fork the conversation the page shows and open the branch.
 *
 * The branch is opened only after the fork is reported, and only while the reader
 * is still on the agent it belongs to: a fork that lands after a switch is
 * reported as unestablished instead of pulling the window into another workspace.
 *
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runFork(
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  const fork = ports.fork;

  if (fork === undefined || binding.conversationId === null) {
    return { kind: "refused", reason: null };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };

  let reply: SessionForkReply;

  try {
    reply = await fork({ agentId: binding.agentId, conversationId: binding.conversationId });
  } catch {
    return { kind: "unknown" };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };
  if (reply.kind === "unknown") return { kind: "unknown" };
  if (reply.kind === "refused") return { kind: "refused", reason: reply.reason };

  ports.open({ agentId: binding.agentId, conversationId: reply.conversationId });

  return { kind: "completed", output: null };
}

/**
 * Fork the conversation and ask the question in the branch alone.
 *
 * The question never goes into the conversation the reader asked to leave, so a
 * branch that could not be named is a refusal rather than a send to the parent.
 * When the fork landed but the question did not leave, the branch is opened and
 * the failure is reported: the reader can ask again from the branch instead of
 * forking a second time.
 *
 * @param raw the question text the reader typed
 * @param binding the confirmed binding
 * @param ports the window's verbs
 * @returns what the command came to
 */
async function runBtw(
  raw: string,
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  const btw = ports.btw;
  const question = textOf(raw);

  if (btw === undefined || question === null || binding.conversationId === null) {
    return { kind: "refused", reason: null };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };

  let reply: SessionBtwReply;

  try {
    reply = await btw(
      { agentId: binding.agentId, conversationId: binding.conversationId },
      question,
    );
  } catch {
    return { kind: "unknown" };
  }

  if (!stillBound(binding, ports)) return { kind: "unknown" };

  if (reply.kind === "sent") {
    ports.open(reply.branch);

    return { kind: "completed", output: null };
  }

  // A branch that exists is where the failure belongs: leaving the reader on the
  // parent would hide the work the fork already did.
  if (reply.branch !== null) ports.open(reply.branch);

  return reply.kind === "failed" ? { kind: "refused", reason: reply.reason } : { kind: "unknown" };
}

/**
 * Run one command in one binding.
 *
 * Exported for the test that drives each path without a DOM: the transport built
 * below is a thin wrapper over this function, and every mapping a reader can see
 * is decided here.
 *
 * @param path the canonical path the shared table resolved
 * @param rawArgs the argument text the reader typed
 * @param binding the confirmed binding the host captured
 * @param ports the window's verbs
 * @returns what the command came to
 */
export async function runSessionCommand(
  path: string,
  rawArgs: string,
  binding: SessionCommandBinding,
  ports: SessionCommandPorts,
): Promise<ReloadCommandResult> {
  switch (path) {
    case "new":
      return runNew(binding, ports);
    case "clear":
      // The proof's verdict names the shell's create-and-open navigation, which is
      // this same action. It is not an alias in the command table and the word the
      // reader typed is never rewritten; only the action is shared.
      return runNew(binding, ports);
    case "resume":
      return runResume(rawArgs, binding, ports);
    case "session id":
      return runSessionId(binding, ports);
    case "session rename":
      return runSessionRename(rawArgs, binding, ports);
    case "fork":
      return runFork(binding, ports);
    case "btw":
      return runBtw(rawArgs, binding, ports);
    case "messages history":
      return runMessagesHistory(binding, ports);
    default:
      // The shared layer only calls a path this transport advertised, so this is
      // an unreachable branch rather than a second answer for a known command.
      return { kind: "refused", reason: null };
  }
}

/**
 * The paths one window advertises for one binding.
 *
 * A path is advertised when this window has a real destination for it and the
 * binding names what the destination needs. `new` and a bare `resume` work without
 * a bound conversation; everything that acts on the conversation the page shows
 * requires one.
 *
 * @param ports the window's verbs
 * @param binding the confirmed binding
 * @returns the paths the page may offer as runnable here
 */
export function sessionCommandAvailability(
  ports: SessionCommandPorts,
  binding: SessionCommandBinding,
): ReadonlySet<string> {
  const paths = new Set(SESSION_COMMAND_PATHS);

  if (ports.rename !== undefined) paths.add("session rename");
  if (ports.fork !== undefined) paths.add("fork");
  if (ports.btw !== undefined) paths.add("btw");

  for (const path of paths) {
    if (path !== "new" && path !== "resume" && binding.conversationId === null) paths.delete(path);
  }

  // `/clear` is advertised only while the runtime has published proof for it. The
  // verdict is the same for every pane a window draws, so it is read from the
  // status-derived store instead of being carried in from the pane.
  if (clearSupportNow()) paths.add("clear");

  return paths;
}

/**
 * Build the transport one page reads.
 *
 * `scopeKey` is supplied by the caller rather than composed here: the host owns
 * the binding key, and two spellings of one binding would file one command's
 * receipt under two slots.
 *
 * @param input the binding, the window's verbs, and the host's binding key
 * @returns the commands the page may run in this binding
 */
export function buildConversationCommandTransport(input: {
  readonly binding: SessionCommandBinding;
  readonly ports: SessionCommandPorts;
  readonly scopeKey: string;
}): ConversationCommandTransport {
  const { binding, ports, scopeKey } = input;
  const advertised = sessionCommandAvailability(ports, binding);

  return {
    scopeKey,
    supports: (path: string) => (path === "clear" ? clearSupportNow() : advertised.has(path)),
    run: (path: string, args: string) =>
      runSessionCommand(path, args, binding, portsForPane(binding, ports)),
  };
}

/** The window's verbs, as the page subtree reads them. */
const PortsContext = createContext<SessionCommandPorts | null>(null);

/** Props of {@link SessionCommandProvider}. */
export interface SessionCommandProviderProps {
  /** The window's verbs, or `null` when this window has none. */
  readonly ports: SessionCommandPorts | null;
  /** The subtree that may run a session command. */
  readonly children: ReactNode;
}

/**
 * Provide one window's session-command verbs to its page subtree.
 *
 * @param props the verbs and the subtree
 * @returns the provider element
 */
export function SessionCommandProvider(props: SessionCommandProviderProps): ReactElement {
  return <PortsContext.Provider value={props.ports}>{props.children}</PortsContext.Provider>;
}

/**
 * Read the session-command verbs of the surrounding window.
 *
 * @returns the verbs, or `null` when the page is mounted outside a window that
 *   offers them; never throws
 */
export function useSessionCommandPorts(): SessionCommandPorts | null {
  return useContext(PortsContext);
}
