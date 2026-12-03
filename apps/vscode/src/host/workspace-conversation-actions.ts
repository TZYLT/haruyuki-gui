/**
 * The conversation write verbs: rename, fork, and the creation contract.
 *
 * The delete half -- confirmation, the hide/read/delete/read sequence and its
 * recoverable states -- lives in `workspace-conversation-deletion.ts`; these
 * verbs delegate to it so the whole surface is one object a tree command can
 * hold. What stays here is the two verbs that are a single engine call plus one
 * authoritative read, and the rule that turns a created conversation into a
 * stamped target.
 *
 * Every write is followed by a read. A positive reply means the engine answered,
 * not that the record moved: a rename is done when the record reads back with
 * the new title, a fork when the child can be read back under the same agent.
 * The record shape is checked here rather than trusted.
 *
 * A target carries the home, connection generation, agent and conversation it
 * was read under. Engine ids are plain strings, so the same pair in another home
 * names another record, and a generation moves when the child restarts. A verb
 * whose target no longer matches the live connection writes nothing and asks for
 * a refreshed listing. The engine's update and fork wires carry no runtime
 * scope, so the returned record's agent is the identity proof; a record naming
 * another agent is refused.
 *
 * Each agent has one built-in conversation, never listed and never readable back
 * per agent. Its rename is therefore preceded by an explicit agent read, and the
 * update answer's own record is the identity proof. Its fork names the agent in
 * the fork body (agent-direct mode), and a refusal is explained rather than
 * reported as a generic engine error.
 *
 * The creation contract: a visible creation entry gets the engine's real
 * conversation id from the create answer and calls {@link createdTarget} with the
 * connection read *after* that answer. The result is the only shape these verbs
 * accept, so a freshly created conversation and a listed one are addressed the
 * same way.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import {
  createConversationDeletion,
  type ConversationDeletion,
} from "./workspace-conversation-deletion.js";
import {
  BUILT_IN_CONVERSATION_ID,
  MAX_TITLE_CHARS,
  UPDATE_CONVERSATION,
  FORK_CONVERSATION,
  alreadyDeletedFailure,
  askConversation,
  badTargetFailure,
  busyFailure,
  conversationRecordOf,
  conversationTarget,
  createConversationActionLock,
  forkedIdOf,
  gate,
  isCurrent,
  lostFailure,
  notInHomeFailure,
  readAgentRecord,
  readConversationRecord,
  refusedFailure,
  unreadableFailure,
  unwired,
  validTarget,
  wrongAgentFailure,
  type ConversationActionFailure,
  type ConversationActionLock,
  type ConversationActionLog,
  type ConversationActionRuntime,
  type DeleteConsent,
  type DeletePreparation,
  type DeleteResult,
  type ReplyReading,
  type RestoreResult,
  type ScopedConversationTarget,
} from "./workspace-conversation-action-io.js";
import {
  createDeletionRecoveryPlanner,
  type DeletionRecovery,
  type DeletionRecoveryPlanner,
} from "./workspace-conversation-delete-recovery.js";

/**
 * Re-exported so a caller imports the whole surface from one module.
 *
 * The target and recovery vocabulary is defined in the delete half because that
 * is where the recoverable states live; the creation contract below produces
 * the same target type.
 */
export { conversationTarget, MAX_TITLE_CHARS };
export type { ConversationDeletion } from "./workspace-conversation-deletion.js";
export type {
  ConversationActionFailure,
  ConversationActionLock,
  ConversationActionLog,
  ConversationActionRuntime,
  ConversationActionScope,
  ConversationFailureCode,
  ConversationRecovery,
  ConversationRecoveryAction,
  DeleteConsent,
  DeletePreparation,
  DeleteResult,
  DeleteSuccess,
  DeletionState,
  RestoreResult,
  ScopedConversationTarget,
} from "./workspace-conversation-action-io.js";
export type {
  DeletionRecovery,
  DeletionRecoveryPlanner,
} from "./workspace-conversation-delete-recovery.js";

/** The typed bodies, derived from the shared constants rather than retyped. */
type ConversationUpdateBody = CapabilityInput<typeof UPDATE_CONVERSATION>;
type ConversationForkBody = CapabilityInput<typeof FORK_CONVERSATION>;

/** A write and its read back both landed while the target was current. */
export interface RenameSuccess {
  readonly ok: true;
  readonly code: "RENAMED";
  readonly target: ScopedConversationTarget;
  readonly title: string;
  /** The connection moved before this answer was produced; refresh, do not draw. */
  readonly stale: boolean;
}

/** One fork and the child's own stamped target. */
export interface ForkSuccess {
  readonly ok: true;
  readonly code: "FORKED";
  readonly parent: ScopedConversationTarget;
  readonly conversation: ScopedConversationTarget;
  readonly stale: boolean;
}

/** What one rename did. */
export type RenameResult = RenameSuccess | ConversationActionFailure;

/** What one fork did. */
export type ForkResult = ForkSuccess | ConversationActionFailure;

/** What a creation entry gets back from the engine: the real conversation id. */
export interface CreatedConversation {
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The verbs a visible entry calls.
 *
 * The delete half is exposed through this same object: `prepareDelete` reads and
 * returns the consent the dialogue shows, `remove` runs the fixed sequence, and
 * `recover` returns the structured retry/restore plan for a delete that stopped
 * short. `restore` is the unhide that plan offers.
 */
export interface ConversationActions {
  /** Rename one conversation; the answer is a read back, not an optimism. */
  rename(target: ScopedConversationTarget, title: string): Promise<RenameResult>;

  /** Fork one conversation and read the child back. */
  fork(target: ScopedConversationTarget): Promise<ForkResult>;

  /** Verify a delete target and read what the confirmation dialogue shows. */
  prepareDelete(target: ScopedConversationTarget): Promise<DeletePreparation>;

  /** Delete one conversation: hide, read the flag, delete, read absence. */
  remove(consent: DeleteConsent): Promise<DeleteResult>;

  /** Read where a stopped delete actually is and build its retry/restore plan. */
  recover(consent: DeleteConsent): Promise<DeletionRecovery>;

  /** Unhide a conversation whose hide is proved. */
  restore(consent: DeleteConsent): Promise<RestoreResult>;

  /** Whether this host has already proved the conversation gone, in this scope. */
  isDeleted(target: ScopedConversationTarget): boolean;
}

/** What the options of {@link createConversationActions} need. */
export interface ConversationActionsOptions {
  /** The existing child and its adopted home; never constructed here. */
  readonly runtime: ConversationActionRuntime;
  /** Diagnostic sink; defaults to silence. */
  readonly log?: ConversationActionLog;
  /** The lock shared with the delete half; one is created when omitted. */
  readonly lock?: ConversationActionLock;
}

/**
 * Stamp a conversation a creation entry just created.
 *
 * The entry calls this with the connection read *after* the create answered:
 * that is the scope the real id was produced in, not the one a click started
 * under.
 *
 * @param runtime the live workspace runtime
 * @param created the agent and conversation the create answer named
 * @returns the target the write verbs accept
 */
export function createdTarget(
  runtime: ConversationActionRuntime,
  created: CreatedConversation,
): ScopedConversationTarget {
  return conversationTarget(runtime.connection(), created);
}

/**
 * Build the write verbs for one workspace connection.
 *
 * @param options the runtime, the optional diagnostic sink and the shared lock
 * @returns the verbs; each is safe to call once per click
 */
export function createConversationActions(
  options: ConversationActionsOptions,
): ConversationActions {
  const log = options.log ?? ((): void => undefined);
  const runtime = options.runtime;
  const lock = options.lock ?? createConversationActionLock();
  const deletion: ConversationDeletion = createConversationDeletion({
    runtime,
    ...(options.log === undefined ? {} : { log: options.log }),
    lock,
  });
  const recovery: DeletionRecoveryPlanner = createDeletionRecoveryPlanner({
    stateOf: (consent) => deletion.stateOf(consent),
    retry: (consent) => deletion.remove(consent),
    restore: (consent) => deletion.restore(consent),
  });

  /** The success arm, marked stale when the connection moved before it answered. */
  function renamed(target: ScopedConversationTarget, title: string): RenameSuccess {
    const stale = !sameConnection(target);

    if (stale)
      log("CONVERSATION_ACTION_COMPLETED_STALE", { conversationId: target.conversationId });

    return { ok: true, code: "RENAMED", target, title, stale };
  }

  /** Whether the target's scope is still the live one. */
  function sameConnection(target: ScopedConversationTarget): boolean {
    return isCurrent(runtime, target);
  }

  /** Verify the agent a built-in target names, or the refusal. */
  async function verifyBuiltInAgent(
    target: ScopedConversationTarget,
  ): Promise<ConversationActionFailure | null> {
    const reading = await readAgentRecord(runtime, target.scope.home, target.agentId);

    if (reading.kind === "found") {
      return reading.agentId === target.agentId ? null : wrongAgentFailure(reading.agentId);
    }

    if (reading.kind === "absent") return notInHomeFailure();
    if (reading.kind === "unreadable") return unreadableFailure();

    return lostFailure(reading.reply);
  }

  /** One rename, after the lock. */
  async function runRename(target: ScopedConversationTarget, title: string): Promise<RenameResult> {
    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    const builtInTarget = target.conversationId === BUILT_IN_CONVERSATION_ID;
    const agentFailure = builtInTarget ? await verifyBuiltInAgent(target) : null;

    if (agentFailure !== null) return agentFailure;

    const body: ConversationUpdateBody = {
      conversation_id: target.conversationId,
      body: { summary: title },
    };
    const reply = await askConversation(runtime, target.scope.home, UPDATE_CONVERSATION, {
      ...body,
    });

    // The built-in conversation cannot be read back by id without guessing an
    // agent, so its update answer's own record is the identity proof.
    if (builtInTarget) return renamedBuiltIn(target, title, reply);

    if (reply.kind === "lost") {
      log("CONVERSATION_ACTION_WRITE_LOST", {
        conversationId: target.conversationId,
        verb: "rename",
      });
    }

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "lost") return lostFailure(reading.reply);
    if (reading.kind === "unreadable") return unreadableFailure();
    if (reading.kind === "absent") return notInHomeFailure();

    const record = reading.record;

    if (record.id !== target.conversationId) return unreadableFailure();
    if (record.agentId !== null && record.agentId !== target.agentId) {
      return wrongAgentFailure(record.agentId);
    }

    if (record.summary === title) return renamed(target, title);

    if (reply.kind === "refused") {
      if (unwired(reply)) {
        return refusedFailure(reply, "the engine cannot answer the update command for this build");
      }

      return refusedFailure(reply, "the engine refused the rename");
    }

    log("CONVERSATION_ACTION_RENAME_UNPROVEN", { conversationId: target.conversationId });

    return {
      ok: false,
      code: "UNKNOWN",
      detail: "the engine answered the rename but the record does not read back with the new title",
      engineText: null,
      recovery: {
        action: "retry",
        detail: "Read the conversation again; the rename may not have landed.",
      },
    };
  }

  /** One built-in rename: the update answer alone can prove the record's agent. */
  function renamedBuiltIn(
    target: ScopedConversationTarget,
    title: string,
    reply: ReplyReading,
  ): RenameResult {
    if (reply.kind === "answered") {
      const record = conversationRecordOf(reply.data);

      if (record === null || record.id !== target.conversationId) return unreadableFailure();
      if (record.agentId !== target.agentId) return wrongAgentFailure(record.agentId);

      if (record.summary !== title) {
        return {
          ok: false,
          code: "UNKNOWN",
          detail: "the engine answered the rename but its record does not carry the new title",
          engineText: null,
          recovery: {
            action: "retry",
            detail: "Read the conversation again; the rename may not have landed.",
          },
        };
      }

      return renamed(target, title);
    }

    if (reply.kind === "refused") {
      if (unwired(reply)) {
        return refusedFailure(reply, "the engine cannot answer the update command for this build");
      }

      return {
        ok: false,
        code: "DEFAULT_CONVERSATION",
        detail: "the engine refused to rename the built-in default conversation",
        engineText: reply.engineText,
        recovery: {
          action: "none",
          detail:
            "The built-in conversation belongs to the agent; rename it from the agent's own controls instead.",
        },
      };
    }

    return lostFailure(reply);
  }

  /** One fork, after the lock. */
  async function runFork(target: ScopedConversationTarget): Promise<ForkResult> {
    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    const builtInTarget = target.conversationId === BUILT_IN_CONVERSATION_ID;
    const agentFailure = builtInTarget ? await verifyBuiltInAgent(target) : null;

    if (agentFailure !== null) return agentFailure;

    // Agent-direct mode is the only way the engine forks the built-in
    // conversation: it has no listed row, so the fork body names the agent.
    const body: ConversationForkBody = builtInTarget
      ? { conversation_id: target.conversationId, body: { agent_id: target.agentId } }
      : { conversation_id: target.conversationId };
    const reply = await askConversation(runtime, target.scope.home, FORK_CONVERSATION, {
      ...body,
    });

    if (reply.kind === "refused") {
      if (unwired(reply)) {
        return refusedFailure(reply, "the engine cannot answer the fork command for this build");
      }

      if (builtInTarget) {
        return {
          ok: false,
          code: "DEFAULT_CONVERSATION",
          detail: "the engine refused to fork the built-in default conversation",
          engineText: reply.engineText,
          recovery: {
            action: "none",
            detail:
              "The built-in conversation can only be forked in agent-direct mode; start a new conversation instead.",
          },
        };
      }

      return refusedFailure(reply, "the engine refused the fork");
    }

    if (reply.kind !== "answered") return lostFailure(reply);

    const childId = forkedIdOf(reply.data);

    if (childId === null) {
      return builtInTarget
        ? {
            ok: false,
            code: "DEFAULT_CONVERSATION",
            detail: "the engine answered the fork but named no child conversation",
            engineText: null,
            recovery: {
              action: "none",
              detail:
                "The built-in conversation can only be forked in agent-direct mode; start a new conversation instead.",
            },
          }
        : unreadableFailure();
    }

    const child: ScopedConversationTarget = {
      agentId: target.agentId,
      conversationId: childId,
      scope: target.scope,
    };
    const reading = await readConversationRecord(runtime, target.scope.home, childId);

    if (reading.kind === "lost") return lostFailure(reading.reply);
    if (reading.kind === "unreadable") return unreadableFailure();

    if (reading.kind === "absent") {
      log("CONVERSATION_ACTION_FORK_UNPROVEN", { conversationId: childId });

      return {
        ok: false,
        code: "UNKNOWN",
        detail: "the fork answer named a conversation the engine will not read back",
        engineText: null,
        recovery: {
          action: "refresh-list",
          detail: "Refresh the conversation list; the new conversation may appear there.",
        },
      };
    }

    const record = reading.record;

    if (record.id !== childId) return unreadableFailure();
    if (record.agentId !== null && record.agentId !== target.agentId) {
      return wrongAgentFailure(record.agentId);
    }

    const stale = !sameConnection(target);

    if (stale) log("CONVERSATION_ACTION_COMPLETED_STALE", { conversationId: childId });

    return { ok: true, code: "FORKED", parent: target, conversation: child, stale };
  }

  /** Rename one conversation, refusing a target this host already deleted. */
  async function rename(target: ScopedConversationTarget, rawTitle: string): Promise<RenameResult> {
    if (!validTarget(target)) return badTargetFailure();

    const title = rawTitle.trim();

    if (title === "" || title.length > MAX_TITLE_CHARS) {
      return {
        ok: false,
        code: "BAD_REQUEST",
        detail: `the title must be between 1 and ${String(MAX_TITLE_CHARS)} characters`,
        engineText: null,
        recovery: { action: "none", detail: "Type a shorter title and try again." },
      };
    }

    if (deletion.isDeleted(target)) return alreadyDeletedFailure();

    const outcome = await lock.run(target, "rename", title, () => runRename(target, title));

    return outcome.kind === "busy" ? busyFailure() : outcome.value;
  }

  /** Fork one conversation, refusing a target this host already deleted. */
  async function fork(target: ScopedConversationTarget): Promise<ForkResult> {
    if (!validTarget(target)) return badTargetFailure();
    if (deletion.isDeleted(target)) return alreadyDeletedFailure();

    const outcome = await lock.run(target, "fork", "", () => runFork(target));

    return outcome.kind === "busy" ? busyFailure() : outcome.value;
  }

  return {
    rename,
    fork,
    prepareDelete: (target) => deletion.prepare(target),
    remove: (consent) => deletion.remove(consent),
    recover: (consent) => recovery.recover(consent),
    restore: (consent) => deletion.restore(consent),
    isDeleted: (target) => deletion.isDeleted(target),
  };
}
