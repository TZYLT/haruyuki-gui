/**
 * The session verbs a host entry runs: new, resume, rename, fork and a follow-up on a fork.
 *
 * The tree already owns the write verbs and the create path; a command entry needs
 * the part that is easy to get wrong on top of them. The target the entry names is
 * not trusted until the live engine home and the connection generation confirm it,
 * every write is read back, and the receipt names the conversation the command
 * really landed on rather than the one the editor happens to show.
 *
 * A conversation id is only meaningful inside one engine home and one agent, and
 * the generation names the child that served it: a command that arrives after a
 * reconnect or a home change addresses a record that no longer exists, while an id
 * such as `default` exists in every home. The entry stamps the four facts; this
 * module refuses a moved target and never retargets on its own.
 *
 * Creation, the resume picker and the send are seams: their owners already exist in
 * the shell and read state this module does not hold, and a build without one
 * reports itself unwired. The send seam receives the fork's full target, because a
 * message bound to the parent's pair would land in the original conversation.
 *
 * The successes name the conversation the effect landed on. `refused` and
 * `unknown` carry a code, a next step and whether the draft stays; `unknown` means
 * the engine may have written, so the caller reads the target again instead of
 * resending. Nothing here registers a command, opens a panel or writes a message.
 */

import {
  BUILT_IN_CONVERSATION_ID,
  isCurrent,
  readConversationRecord,
  targetKey,
} from "./workspace-conversation-action-io.js";
import type {
  ConversationActionFailure,
  ConversationActionRuntime,
  ConversationFailureCode,
  ConversationRecoveryAction,
  ScopedConversationTarget,
} from "./workspace-conversation-action-io.js";
import type { ConversationActions } from "./workspace-conversation-actions.js";
import { canonicalHomeKey } from "./settings-first-tier.js";
import type { WorkspaceCommandOutcome } from "./workspace-commands.js";

/** The five verbs this module answers. */
export type SessionCommandName = "new" | "resume" | "rename" | "fork" | "btw";

/** One conversation a host entry addresses; the four facts travel together. */
export interface SessionTarget {
  readonly home: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly generation: number;
}

/** What one command entry hands this module: the target, plus the verb's payload. */
export interface SessionCommandInput {
  readonly target: SessionTarget;
  /** The new title, for the rename verb. */
  readonly title?: string;
  /** The follow-up text, for the fork-and-ask verb. */
  readonly prompt?: string;
}

/**
 * Every code a receipt can name.
 *
 * The action verbs' own codes pass through unchanged, because a caller that
 * already branches on `TARGET_STALE` or `BUSY` must not learn a second spelling
 * for the same fact.
 */
export type SessionFailureCode =
  | ConversationFailureCode
  | "INVALID_ARGUMENT"
  | "STALE_HOME"
  | "STALE_GENERATION"
  | "AGENT_MOVED"
  | "NOT_CONNECTED"
  | "UNWIRED"
  | "NO_TARGET"
  | "NO_PROMPT"
  | "TARGET_MISSING"
  | "CREATE_UNKNOWN"
  | "SEND_FAILED"
  | "SEND_UNKNOWN"
  | "WRONG_SCOPE"
  | "OPEN_FAILED"
  | "UNEXPECTED"
  | "UNAVAILABLE";

/** The next step a surface can offer after a receipt that is not a success. */
export type SessionRecoveryAction = ConversationRecoveryAction | "open-settings";

/** The fields every failed attempt carries. */
interface SessionFailureFields {
  readonly code: SessionFailureCode;
  readonly detail: string;
  /** The catalogue key a surface translates, when the refusal carries one. */
  readonly reasonKey: string | null;
  /** The engine's own words when it wrote any; untrusted, shown verbatim. */
  readonly engineText: string | null;
  readonly recovery: SessionRecoveryAction;
  readonly target: SessionTarget | null;
}

/** One refusal: nothing was written, or the write is proved not to have landed. */
export type SessionRefused = SessionFailureFields & {
  readonly kind: "refused";
  readonly command: SessionCommandName;
  /** The composer keeps its draft: nothing was accepted. */
  readonly draft: "kept";
};

/** One attempt whose write may have landed without an answer that proved it. */
export type SessionUnknown = SessionFailureFields & {
  readonly kind: "unknown";
  readonly command: SessionCommandName;
  /** The composer keeps its draft: the message may already be queued. */
  readonly draft: "kept";
};

/** A quiet ending: the entry asked for nothing to be shown. */
export interface SessionHandled {
  readonly kind: "handled";
  readonly command: SessionCommandName;
  /** `dismissed` is a closed picker; `quiet` is an entry that answered for itself. */
  readonly reason: "dismissed" | "quiet";
}

/** One success: the conversation the effect landed on, in the verb's own terms. */
export interface SessionSuccess {
  readonly kind: "created" | "opened" | "renamed" | "forked" | "sent";
  readonly command: SessionCommandName;
  readonly target: SessionTarget;
  /** The parent a fork moved from. */
  readonly parent?: SessionTarget;
  /** The title a rename read back. */
  readonly title?: string;
  /** Whether an existing empty conversation was adopted (`created`); `null` if unreported. */
  readonly reused?: boolean | null;
  /** Whether the connection moved before the answer was produced. */
  readonly stale?: boolean;
  /** `consumed` when the follow-up was accepted, so the composer may clear it. */
  readonly draft?: "consumed";
}

/** What one command settled on. Failure is a value, never a rejection. */
export type SessionOutcome = SessionSuccess | SessionRefused | SessionUnknown | SessionHandled;

/** One row the resume picker offers. */
export interface SessionResumeRow {
  readonly agentId: string;
  readonly conversationId: string;
  readonly title: string | null;
}

/**
 * The resume picker, as the native tree already draws it.
 *
 * `rows` lists the addressable conversations of one owner and leaves out the
 * built-in primary conversation, which is reached by starting a new chat.
 */
export interface SessionResumeSeams {
  rows(owner: { readonly home: string; readonly agentId: string }): readonly SessionResumeRow[];
  /** Ask the reader to choose; `undefined` means the picker was dismissed. */
  pick(rows: readonly SessionResumeRow[]): Promise<SessionResumeRow | undefined>;
  /** Reveal the confirmed target. */
  open(target: SessionTarget): void | Promise<void>;
}

/** What one send reported; a receipt names the conversation it was queued under. */
export type SessionSendReceipt =
  | { readonly ok: true; readonly conversationId: string }
  | {
      readonly ok: false;
      readonly code: "DISCONNECTED" | "FAILED" | "UNKNOWN";
      readonly detail: string;
    };

/**
 * Deliver one follow-up into a conversation's own scope.
 *
 * The target is the fork's full stamp, not the parent's: a sender that binds the
 * pair it is given states that the stream belongs to the branch.
 */
export type SessionSend = (target: SessionTarget, text: string) => Promise<SessionSendReceipt>;

/** Everything the session commands read or call. */
export interface WorkspaceSessionOptions {
  /** The live child, for the trust check and the record read. */
  readonly runtime: ConversationActionRuntime;
  /** The same write verbs the native tree uses. */
  readonly actions: Pick<ConversationActions, "rename" | "fork">;
  /** The create-and-open command, e.g. `WorkspaceCommands.newConversation`. */
  readonly create?: () => Promise<WorkspaceCommandOutcome>;
  /** The resume picker; absent when no list is drawable. */
  readonly resume?: SessionResumeSeams;
  /** The one send path a follow-up uses; absent when nothing can be sent. */
  readonly send?: SessionSend;
  /** Re-read the native list after a write this module performed. */
  readonly refresh?: () => void | Promise<void>;
  /** The agent the window currently selects, when the shell can state it. */
  readonly currentAgent?: () => string | null;
  /** Diagnostic sink: codes and ids, never message text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a command entry holds. */
export interface WorkspaceSessionCommands {
  /** Create or reuse a conversation for the trusted target's owner, then show it. */
  newConversation(requested?: unknown): Promise<SessionOutcome>;
  /** Offer the owner's real conversations, confirm the chosen one and show it. */
  resumeConversation(requested?: unknown): Promise<SessionOutcome>;
  /** Rename one conversation; the answer is the read back, not an optimism. */
  renameConversation(requested?: unknown): Promise<SessionOutcome>;
  /** Fork one conversation and read the child back. */
  forkConversation(requested?: unknown): Promise<SessionOutcome>;
  /** Fork, then send the follow-up into the branch's own scope. */
  btw(requested?: unknown): Promise<SessionOutcome>;
}

/** The live connection, as the runtime states it. */
interface LiveConnection {
  readonly home: string;
  readonly generation: number;
  readonly phase: string;
}

/** What the trust check settled on. */
type TrustReading =
  | {
      readonly kind: "ready";
      readonly live: LiveConnection;
      readonly scoped: ScopedConversationTarget;
    }
  | {
      readonly kind: "refused";
      readonly code: SessionFailureCode;
      readonly detail: string;
      readonly recovery: SessionRecoveryAction;
    };

/** One confirmed reading, as a verb receives it. */
type Confirmed = Extract<TrustReading, { readonly kind: "ready" }>;

/** The refusal sentence each verb uses when its seam is absent. */
const UNWIRED_DETAILS = {
  new: "conversation creation is not wired in this build",
  resume: "the conversation list is not drawable in this build",
  rename: "the rename verb is not installed in this build",
  fork: "the fork verb is not installed in this build",
  btw: "sending into a conversation is not wired in this build",
} as const satisfies Record<SessionCommandName, string>;

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-empty string */
function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** Read one target out of an untrusted argument, or `null` when a fact is missing. */
function readTarget(raw: unknown): SessionTarget | null {
  if (!isRecord(raw)) return null;

  const { home, agentId, conversationId, generation } = raw;

  if (
    !nonEmptyString(home) ||
    !nonEmptyString(agentId) ||
    !nonEmptyString(conversationId) ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  ) {
    return null;
  }

  return { home, agentId, conversationId, generation };
}

/** Read one entry argument; the target is required, the payloads are not. */
function readInput(raw: unknown): SessionCommandInput | null {
  if (!isRecord(raw)) return null;

  const target = readTarget(raw["target"]);

  if (target === null) return null;

  const title = raw["title"];
  const prompt = raw["prompt"];

  if (title !== undefined && typeof title !== "string") return null;
  if (prompt !== undefined && typeof prompt !== "string") return null;

  return {
    target,
    ...(title === undefined ? {} : { title }),
    ...(prompt === undefined ? {} : { prompt }),
  };
}

/** Read the live connection; a throwing runtime is read as absent, never guessed at. */
function liveConnection(runtime: ConversationActionRuntime): LiveConnection | null {
  try {
    return runtime.connection();
  } catch {
    return null;
  }
}

/** Stamp a target with the connection that serves it. */
function scopeOf(target: SessionTarget, live: LiveConnection): ScopedConversationTarget {
  return {
    agentId: target.agentId,
    conversationId: target.conversationId,
    scope: { home: live.home, generation: live.generation },
  };
}

/** Publish one stamped target in the receipt's vocabulary. */
function refOf(scoped: ScopedConversationTarget): SessionTarget {
  return {
    home: scoped.scope.home,
    agentId: scoped.agentId,
    conversationId: scoped.conversationId,
    generation: scoped.scope.generation,
  };
}

/**
 * Build the session commands one entry calls.
 *
 * @param options the live child, the write verbs and the injected seams
 * @returns the handle; every method settles a value and never rejects
 */
export function createWorkspaceSessionCommands(
  options: WorkspaceSessionOptions,
): WorkspaceSessionCommands {
  /** The verb requests already in flight, so a double trigger shares one answer. */
  const inflight = new Map<string, Promise<SessionOutcome>>();

  /** Emit one diagnostic line; a throwing sink never changes an outcome. */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      options.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /** One refusal, with the draft kept. */
  function refused(
    command: SessionCommandName,
    code: SessionFailureCode,
    detail: string,
    recovery: SessionRecoveryAction,
    target: SessionTarget | null = null,
    engineText: string | null = null,
  ): SessionRefused {
    report("SESSION_COMMAND_REFUSED", { command, code });

    return {
      kind: "refused",
      command,
      code,
      detail,
      reasonKey: null,
      engineText,
      recovery,
      draft: "kept",
      target,
    };
  }

  /** One attempt whose write may have landed; the caller reads the target again. */
  function unknown(
    command: SessionCommandName,
    code: SessionFailureCode,
    detail: string,
    recovery: SessionRecoveryAction,
    target: SessionTarget | null = null,
    engineText: string | null = null,
  ): SessionUnknown {
    report("SESSION_COMMAND_UNKNOWN", { command, code });

    return {
      kind: "unknown",
      command,
      code,
      detail,
      reasonKey: null,
      engineText,
      recovery,
      draft: "kept",
      target,
    };
  }

  /** One neutral ending: nothing was shown and nothing is wrong. */
  function handled(command: SessionCommandName, reason: SessionHandled["reason"]): SessionHandled {
    report("SESSION_COMMAND_HANDLED", { command, reason });

    return { kind: "handled", command, reason };
  }

  /** The agent the window selects, or `null` when the shell cannot state one. */
  function selectedAgent(): string | null {
    try {
      return options.currentAgent?.() ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Confirm the entry's target against the live connection.
   *
   * The home is compared canonically because one directory can be spelled two
   * ways; the generation is compared exactly because it names one child. A moved
   * generation is a refusal, never a repair: the record was served by a child that
   * is gone.
   */
  function trust(target: SessionTarget): TrustReading {
    const live = liveConnection(options.runtime);

    if (live === null || live.phase !== "connected") {
      return {
        kind: "refused",
        code: "NOT_CONNECTED",
        detail: "the engine connection is not available, so no conversation can be addressed",
        recovery: "reconnect-then-read",
      };
    }

    if (canonicalHomeKey(target.home) !== canonicalHomeKey(live.home)) {
      report("SESSION_COMMAND_STALE_HOME", { agentId: target.agentId });

      return {
        kind: "refused",
        code: "STALE_HOME",
        detail: "the target belongs to an engine home this window no longer serves",
        recovery: "refresh-list",
      };
    }

    if (target.generation !== live.generation) {
      report("SESSION_COMMAND_STALE_GENERATION", { agentId: target.agentId });

      return {
        kind: "refused",
        code: "STALE_GENERATION",
        detail: "the engine connection was replaced after the target was read",
        recovery: "refresh-list",
      };
    }

    const selected = selectedAgent();

    if (selected !== null && selected !== target.agentId) {
      return {
        kind: "refused",
        code: "AGENT_MOVED",
        detail: "the conversation belongs to another agent than the one selected now",
        recovery: "retry",
      };
    }

    return { kind: "ready", live, scoped: scopeOf(target, live) };
  }

  /** Re-read the native list after a write; a failed refresh is logged, never fatal. */
  async function refresh(): Promise<void> {
    const seam = options.refresh;

    if (seam === undefined) return;

    try {
      await seam();
    } catch {
      report("SESSION_COMMAND_REFRESH_FAILED", {});
    }
  }

  /** Publish one action refusal in this module's vocabulary. */
  function fromActionFailure(
    command: SessionCommandName,
    failure: ConversationActionFailure,
    target: SessionTarget | null,
  ): SessionRefused | SessionUnknown {
    if (failure.code === "UNKNOWN") {
      return unknown(command, failure.code, failure.detail, failure.recovery.action, target);
    }

    return refused(
      command,
      failure.code,
      failure.detail,
      failure.recovery.action,
      target,
      failure.engineText,
    );
  }

  /**
   * Publish one create-and-open answer.
   *
   * `newConversation` has already refreshed the list and opened the conversation
   * when it answers, so only the stamp is added here. A `done` answer covers the
   * empty-engine hand-off and a dismissed picker alike, and neither is an error.
   */
  function fromCommandOutcome(
    outcome: WorkspaceCommandOutcome,
    trusted: SessionTarget,
  ): SessionOutcome {
    if (outcome.kind === "done") return handled("new", "quiet");

    if (outcome.kind === "unavailable") {
      report("SESSION_COMMAND_REFUSED", { command: "new", code: "UNAVAILABLE" });

      // The create entry carries a catalogue key rather than a sentence, so the
      // refusal keeps it in the field a surface translates.
      return {
        kind: "refused",
        command: "new",
        code: "UNAVAILABLE",
        detail: "the create entry reports it cannot proceed",
        reasonKey: outcome.reason.reasonKey,
        engineText: null,
        recovery: "none",
        draft: "kept",
        target: null,
      };
    }

    if (outcome.kind === "refused") {
      switch (outcome.code) {
        case "UNWIRED":
          return refused("new", "UNWIRED", UNWIRED_DETAILS.new, "none");
        case "UNCONFIRMED_HOME":
          return refused(
            "new",
            "NOT_CONNECTED",
            "the create could not confirm the live home",
            "reconnect-then-read",
          );
        case "INVALID_ARGUMENT":
        case "UNEXPECTED_ARGUMENT":
          return refused("new", "INVALID_ARGUMENT", "the create refused its argument", "none");
        case "STALE_HOME":
          return unknown(
            "new",
            "STALE_HOME",
            "the create answered after the engine home moved",
            "refresh-list",
          );
        default:
          return unknown(
            "new",
            "CREATE_UNKNOWN",
            "the create failed; the conversation may exist",
            "refresh-list",
          );
      }
    }

    const live = liveConnection(options.runtime);

    if (live === null || live.phase !== "connected") {
      return unknown(
        "new",
        "CREATE_UNKNOWN",
        "the conversation was created but the connection cannot be read",
        "reconnect-then-read",
      );
    }

    if (canonicalHomeKey(outcome.target.home ?? live.home) !== canonicalHomeKey(live.home)) {
      return unknown(
        "new",
        "STALE_HOME",
        "the conversation was created in a home this window no longer serves",
        "refresh-list",
      );
    }

    if (outcome.target.agentId !== trusted.agentId) {
      return refused(
        "new",
        "WRONG_AGENT",
        "the conversation was created for another agent than the requested one",
        "refresh-list",
      );
    }

    return {
      kind: "created",
      command: "new",
      target: {
        home: live.home,
        agentId: outcome.target.agentId,
        conversationId: outcome.target.conversationId,
        generation: live.generation,
      },
      reused: null,
    };
  }

  /** Create or reuse the owner's conversation, then show it. */
  async function createFor(target: SessionTarget): Promise<SessionOutcome> {
    const create = options.create;

    if (create === undefined) {
      return refused("new", "UNWIRED", UNWIRED_DETAILS.new, "none");
    }

    let outcome: WorkspaceCommandOutcome;

    try {
      outcome = await create();
    } catch {
      return unknown(
        "new",
        "CREATE_UNKNOWN",
        "the create entry threw; the conversation may exist",
        "refresh-list",
      );
    }

    return fromCommandOutcome(outcome, target);
  }

  /**
   * Offer the owner's listed conversations, read the chosen one and show it.
   *
   * The picked row is a listing entry, not proof the record still exists: another
   * window can delete, hide or move it between the listing and the click. The record
   * is therefore read before the target is confirmed, and the connection is read
   * again after the pick because a restart during the picker makes the row stale.
   */
  async function resumeFor(target: SessionTarget, live: LiveConnection): Promise<SessionOutcome> {
    const seam = options.resume;

    if (seam === undefined) {
      return refused("resume", "UNWIRED", UNWIRED_DETAILS.resume, "none");
    }

    let rows: readonly SessionResumeRow[];

    try {
      rows = seam.rows({ home: live.home, agentId: target.agentId });
    } catch {
      return refused("resume", "UNEXPECTED", "the conversation list could not be read", "retry");
    }

    const offered = rows.filter(
      (row) =>
        row.agentId === target.agentId &&
        row.conversationId !== "" &&
        row.conversationId !== BUILT_IN_CONVERSATION_ID,
    );

    if (offered.length === 0) {
      return refused(
        "resume",
        "NO_TARGET",
        "this agent has no listed conversation to resume",
        "refresh-list",
      );
    }

    let picked: SessionResumeRow | undefined;

    try {
      picked = await seam.pick(offered);
    } catch {
      return refused("resume", "UNEXPECTED", "the picker failed before it answered", "retry");
    }

    if (picked === undefined) return handled("resume", "dismissed");

    const reading = await readConversationRecord(options.runtime, live.home, picked.conversationId);

    if (reading.kind === "lost") {
      if (reading.reply.kind === "lost" && reading.reply.code === "NOT_CONNECTED") {
        return refused(
          "resume",
          "NOT_CONNECTED",
          "the engine channel closed while the conversation was read back",
          "reconnect-then-read",
        );
      }

      return unknown(
        "resume",
        "UNKNOWN",
        "the conversation read did not answer, so the target is unconfirmed",
        "reconnect-then-read",
      );
    }

    if (reading.kind === "unreadable") {
      return refused(
        "resume",
        "UNREADABLE",
        "the answer did not carry the record the read was about",
        "reconnect-then-read",
      );
    }

    if (reading.kind === "absent") {
      return refused(
        "resume",
        "TARGET_MISSING",
        "the chosen conversation is not in this engine home",
        "refresh-list",
      );
    }

    const record = reading.record;

    if (record.id !== picked.conversationId) {
      return refused("resume", "UNREADABLE", "the read answered about another record", "retry");
    }

    if (record.agentId !== null && record.agentId !== target.agentId) {
      return refused(
        "resume",
        "WRONG_AGENT",
        "the chosen conversation is owned by another agent",
        "refresh-list",
      );
    }

    if (record.hidden === true) {
      return refused(
        "resume",
        "TARGET_MISSING",
        "the chosen conversation is hidden",
        "refresh-list",
      );
    }

    const current = liveConnection(options.runtime);

    if (
      current === null ||
      current.phase !== "connected" ||
      current.home !== live.home ||
      current.generation !== live.generation
    ) {
      return refused(
        "resume",
        "STALE_GENERATION",
        "the connection was replaced while the conversation was confirmed",
        "refresh-list",
      );
    }

    const confirmed: SessionTarget = {
      home: current.home,
      agentId: target.agentId,
      conversationId: picked.conversationId,
      generation: current.generation,
    };

    try {
      await seam.open(confirmed);
    } catch {
      return refused(
        "resume",
        "OPEN_FAILED",
        "the chosen conversation exists but could not be shown",
        "retry",
        confirmed,
      );
    }

    return { kind: "opened", command: "resume", target: confirmed };
  }

  /** Rename one conversation through the same verb the tree uses, then re-read the list. */
  async function renameFor(
    scoped: ScopedConversationTarget,
    title: string | undefined,
  ): Promise<SessionOutcome> {
    if (title === undefined) {
      return refused("rename", "INVALID_ARGUMENT", "the rename command carries no title", "none");
    }

    const result = await options.actions.rename(scoped, title);

    if (!result.ok) return fromActionFailure("rename", result, null);

    await refresh();

    return {
      kind: "renamed",
      command: "rename",
      target: refOf(result.target),
      title: result.title,
      stale: result.stale,
    };
  }

  /** Fork one conversation and read the child back. */
  async function forkFor(scoped: ScopedConversationTarget): Promise<SessionOutcome> {
    const result = await options.actions.fork(scoped);

    if (!result.ok) return fromActionFailure("fork", result, null);

    await refresh();

    return {
      kind: "forked",
      command: "fork",
      target: refOf(result.conversation),
      parent: refOf(result.parent),
      stale: result.stale,
    };
  }

  /**
   * Fork, then send the follow-up into the branch's own scope.
   *
   * The fork is created first because a follow-up without a branch would write into
   * the conversation the reader is trying to keep out of. Once the fork exists
   * nothing undoes it: a delivery that could not be proved reports the branch so the
   * reader can open it, and keeps the draft so the sentence can be resent.
   */
  async function btwFor(
    scoped: ScopedConversationTarget,
    prompt: string | undefined,
  ): Promise<SessionOutcome> {
    if (prompt === undefined || prompt.trim() === "") {
      return refused(
        "btw",
        "NO_PROMPT",
        "the command carries no follow-up, so nothing was forked",
        "none",
      );
    }

    const send = options.send;

    if (send === undefined) return refused("btw", "UNWIRED", UNWIRED_DETAILS.btw, "none");

    const forked = await options.actions.fork(scoped);

    if (!forked.ok) return fromActionFailure("btw", forked, null);

    const branch = refOf(forked.conversation);

    // The branch is a row the loaded list predates; read the list before saying
    // anything about delivery, so a failed send still leaves the branch visible.
    await refresh();

    if (forked.stale || !isCurrent(options.runtime, forked.conversation)) {
      return unknown(
        "btw",
        "STALE_GENERATION",
        "the fork was created but the connection moved before the follow-up was sent",
        "refresh-list",
        branch,
      );
    }

    let receipt: SessionSendReceipt;

    try {
      receipt = await send(branch, prompt);
    } catch {
      return unknown(
        "btw",
        "SEND_UNKNOWN",
        "the follow-up may have been sent but the answer never arrived",
        "reconnect-then-read",
        branch,
      );
    }

    if (!receipt.ok) {
      const disconnected = receipt.code === "DISCONNECTED";

      if (receipt.code === "UNKNOWN") {
        return unknown("btw", "SEND_UNKNOWN", receipt.detail, "reconnect-then-read", branch);
      }

      return refused(
        "btw",
        disconnected ? "NOT_CONNECTED" : "SEND_FAILED",
        receipt.detail,
        disconnected ? "reconnect-then-read" : "retry",
        branch,
      );
    }

    if (receipt.conversationId !== branch.conversationId) {
      return unknown(
        "btw",
        "WRONG_SCOPE",
        "the follow-up was accepted by a conversation other than the fork",
        "refresh-list",
        branch,
      );
    }

    return {
      kind: "sent",
      command: "btw",
      target: branch,
      parent: refOf(forked.parent),
      draft: "consumed",
    };
  }

  /** The payload a repeated trigger must share to be one request. */
  function payloadKey(input: SessionCommandInput): string {
    return JSON.stringify([input.title ?? null, input.prompt ?? null]);
  }

  /**
   * Run one verb: parse, confirm the target, then share a repeated trigger.
   *
   * @param command the verb
   * @param requested whatever the entry passed
   * @param body the verb itself
   */
  async function run(
    command: SessionCommandName,
    requested: unknown,
    body: (input: SessionCommandInput, reading: Confirmed) => Promise<SessionOutcome>,
  ): Promise<SessionOutcome> {
    report("SESSION_COMMAND_REQUESTED", { command });

    const input = readInput(requested);

    if (input === null) {
      return refused(
        command,
        "INVALID_ARGUMENT",
        "the argument names no scoped conversation",
        "none",
      );
    }

    const reading = trust(input.target);

    if (reading.kind === "refused") {
      return refused(command, reading.code, reading.detail, reading.recovery);
    }

    const key = `${command}|${targetKey(reading.scoped)}|${payloadKey(input)}`;
    const running = inflight.get(key);

    if (running !== undefined) {
      report("SESSION_COMMAND_SHARED", { command });

      return running;
    }

    const request: Promise<SessionOutcome> = (async (): Promise<SessionOutcome> => {
      try {
        return await body(input, reading);
      } catch {
        return refused(command, "UNEXPECTED", "the command failed before it could answer", "retry");
      }
    })().finally(() => {
      inflight.delete(key);
    });

    inflight.set(key, request);

    return request;
  }

  return {
    newConversation(requested?: unknown) {
      return run("new", requested, (input) => createFor(input.target));
    },
    resumeConversation(requested?: unknown) {
      return run("resume", requested, (input, reading) => resumeFor(input.target, reading.live));
    },
    renameConversation(requested?: unknown) {
      return run("rename", requested, (input, reading) => renameFor(reading.scoped, input.title));
    },
    forkConversation(requested?: unknown) {
      return run("fork", requested, (_input, reading) => forkFor(reading.scoped));
    },
    btw(requested?: unknown) {
      return run("btw", requested, (input, reading) => btwFor(reading.scoped, input.prompt));
    },
  };
}
