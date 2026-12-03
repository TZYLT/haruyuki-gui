/**
 * The delete half of the conversation actions.
 *
 * Deletion is not one write: the engine's delete command removes a hidden
 * record, so the product sequence is hide, read the hidden flag back, delete,
 * read the absence back. Every prefix is a state a user can land in, and this
 * module states those states and their reads; the retry/restore plan built from
 * them lives in `workspace-conversation-delete-recovery.ts`.
 *
 * What the user is told always comes from a record the engine returned: a hide
 * is done when the record reads back hidden, a delete when it cannot be read
 * back. A target carries the home, connection generation, agent and conversation
 * it was read under, and every write and read is fenced on that stamp, so a
 * recovery step re-writes the *original* target rather than whatever is selected
 * now. Each agent has one built-in conversation, never listed and never readable
 * back per agent; its existence is verified through its agent first, and its
 * delete stops at the hide step with an explanation.
 */

import type { CapabilityInput } from "@haruyuki/protocol";

import {
  BUILT_IN_CONVERSATION_ID,
  type ConversationActionFailure,
  type ConversationActionLock,
  type ConversationActionLog,
  type ConversationActionRuntime,
  DELETE_CONVERSATION,
  type DeleteConsent,
  type DeletePreparation,
  type DeleteResult,
  type DeletionStateReading,
  type ReplyReading,
  type RestoreResult,
  type ScopedConversationTarget,
  UPDATE_CONVERSATION,
  alreadyDeletedFailure,
  askConversation,
  badTargetFailure,
  builtInFailure,
  busyFailure,
  conversationRecordOf,
  createConversationActionLock,
  failure,
  gate,
  isCurrent,
  lostFailure,
  notInHomeFailure,
  readAgentRecord,
  readConversationRecord,
  refusedFailure,
  targetKey,
  unansweredFailure,
  unreadableFailure,
  unwired,
  validTarget,
  wrongAgentFailure,
} from "./workspace-conversation-action-io.js";

/** How the hide step ended. */
type HideOutcome =
  | { readonly kind: "hidden" }
  | { readonly kind: "gone" }
  | { readonly kind: "failure"; readonly failure: ConversationActionFailure };

/** The delete half's options. */
export interface ConversationDeletionOptions {
  readonly runtime: ConversationActionRuntime;
  readonly log?: ConversationActionLog;
  /** The lock shared with the rename/fork half; one is created when omitted. */
  readonly lock?: ConversationActionLock;
}

/** The delete verbs this half owns. */
export interface ConversationDeletion {
  /** Verify a target and read what the confirmation dialogue will show. Reads only. */
  prepare(target: ScopedConversationTarget): Promise<DeletePreparation>;
  /** Hide, read the flag, delete, read absence. */
  remove(consent: DeleteConsent): Promise<DeleteResult>;
  /** Unhide a target whose hide is proved. */
  restore(consent: DeleteConsent): Promise<RestoreResult>;
  /** Measure where the target actually is; the recovery plan is built from this. */
  stateOf(consent: DeleteConsent): Promise<DeletionStateReading>;
  /** Whether this host has already proved the target gone, in this scope. */
  isDeleted(target: ScopedConversationTarget): boolean;
}

/**
 * Build the delete verbs for one workspace connection.
 *
 * @param options the runtime, the optional diagnostic sink and the shared lock
 * @returns the delete half
 */
export function createConversationDeletion(
  options: ConversationDeletionOptions,
): ConversationDeletion {
  const log = options.log ?? ((): void => undefined);
  const runtime = options.runtime;
  const lock = options.lock ?? createConversationActionLock();
  const deleted = new Set<string>();
  const hiddenBuiltIn = new Set<string>();

  /** Whether the built-in path's agent read names the target's agent. */
  async function verifyBuiltInAgent(
    target: ScopedConversationTarget,
  ): Promise<ConversationActionFailure | null> {
    const reading = await readAgentRecord(runtime, target.scope.home, target.agentId);

    if (reading.kind === "found")
      return reading.agentId === target.agentId ? null : wrongAgentFailure(reading.agentId);
    if (reading.kind === "absent") return notInHomeFailure();
    if (reading.kind === "unreadable") return unreadableFailure();

    return lostFailure(reading.reply);
  }

  /** Prepare one delete: verify the target, then read what the dialogue shows. */
  async function prepare(target: ScopedConversationTarget): Promise<DeletePreparation> {
    if (!validTarget(target)) return badTargetFailure();
    if (deleted.has(targetKey(target))) return alreadyDeletedFailure();

    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    if (target.conversationId === BUILT_IN_CONVERSATION_ID) {
      const agentFailure = await verifyBuiltInAgent(target);

      if (agentFailure !== null) return agentFailure;

      // No record read: a retrieve of the built-in id would name whichever
      // agent's record the engine picked, which is the guess this path refuses.
      return { ok: true, consent: { target, title: null, alreadyHidden: false, builtIn: true } };
    }

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "lost") return lostFailure(reading.reply);
    if (reading.kind === "absent") return notInHomeFailure();
    if (reading.kind === "unreadable") return unreadableFailure();

    const record = reading.record;

    if (record.id !== target.conversationId) return unreadableFailure();
    if (record.agentId !== null && record.agentId !== target.agentId)
      return wrongAgentFailure(record.agentId);

    return {
      ok: true,
      consent: {
        target,
        title: record.summary,
        alreadyHidden: record.hidden === true,
        builtIn: false,
      },
    };
  }

  /** The hide step: hide, then read the record back and prove the hidden flag. */
  async function hide(target: ScopedConversationTarget): Promise<HideOutcome> {
    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return { kind: "failure", failure: gateFailure };

    const body: CapabilityInput<typeof UPDATE_CONVERSATION> = {
      conversation_id: target.conversationId,
      body: { hidden: true },
    };
    const reply = await askConversation(runtime, target.scope.home, UPDATE_CONVERSATION, {
      ...body,
    });

    if (reply.kind === "lost")
      log("CONVERSATION_DELETE_WRITE_LOST", {
        conversationId: target.conversationId,
        step: "hide",
      });

    if (target.conversationId === BUILT_IN_CONVERSATION_ID) return hideBuiltIn(target, reply);

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "lost") return { kind: "failure", failure: lostFailure(reading.reply) };
    if (reading.kind === "unreadable") return { kind: "failure", failure: unreadableFailure() };

    if (reading.kind === "absent") {
      // The record vanished while it was being hidden. There is nothing left to
      // delete, and the caller learns it from the same absence a delete read
      // back would give.
      return { kind: "gone" };
    }

    const record = reading.record;

    if (record.id !== target.conversationId)
      return { kind: "failure", failure: unreadableFailure() };
    if (record.agentId !== null && record.agentId !== target.agentId)
      return { kind: "failure", failure: wrongAgentFailure(record.agentId) };
    if (record.hidden === true) return { kind: "hidden" };

    if (reply.kind === "refused") {
      if (unwired(reply))
        return {
          kind: "failure",
          failure: refusedFailure(
            reply,
            "the engine cannot answer the update command for this build",
          ),
        };

      return {
        kind: "failure",
        failure: refusedFailure(reply, "the engine refused to hide the conversation"),
      };
    }

    log("CONVERSATION_DELETE_HIDE_UNPROVEN", { conversationId: target.conversationId });

    return {
      kind: "failure",
      failure: failure(
        "HIDE_UNCONFIRMED",
        "the hide was sent but the record does not read back as hidden",
        "retry",
        "Retry the delete; nothing was removed.",
      ),
    };
  }

  /** The built-in hide: the update answer's record is the only identity proof. */
  function hideBuiltIn(target: ScopedConversationTarget, reply: ReplyReading): HideOutcome {
    if (reply.kind === "answered") {
      const record = conversationRecordOf(reply.data);

      if (record === null || record.id !== target.conversationId)
        return { kind: "failure", failure: unreadableFailure() };
      if (record.agentId !== target.agentId)
        return { kind: "failure", failure: wrongAgentFailure(record.agentId) };

      if (record.hidden === true) {
        hiddenBuiltIn.add(targetKey(target));

        return { kind: "hidden" };
      }

      return { kind: "failure", failure: builtInHiddenFailure() };
    }

    if (reply.kind === "refused") {
      if (unwired(reply))
        return {
          kind: "failure",
          failure: refusedFailure(
            reply,
            "the engine cannot answer the update command for this build",
          ),
        };

      return { kind: "failure", failure: builtInHiddenFailure(reply.engineText) };
    }

    return { kind: "failure", failure: lostFailure(reply) };
  }

  /** The one explanation the built-in hide limit gets, whichever way it fails. */
  function builtInHiddenFailure(engineText: string | null = null): ConversationActionFailure {
    return builtInFailure(
      "the engine does not report the built-in default conversation as hidden",
      "The built-in conversation cannot be hidden, so this build cannot delete it; start a named conversation instead.",
      engineText,
    );
  }

  /** The delete step and its absence read back. */
  async function deleteAndConfirm(consent: DeleteConsent): Promise<DeleteResult> {
    const target = consent.target;
    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    const body: CapabilityInput<typeof DELETE_CONVERSATION> = {
      conversation_id: target.conversationId,
    };
    const reply = await askConversation(runtime, target.scope.home, DELETE_CONVERSATION, {
      ...body,
    });

    if (reply.kind === "lost")
      log("CONVERSATION_DELETE_WRITE_LOST", {
        conversationId: target.conversationId,
        step: "delete",
      });

    // The built-in record cannot be read back per agent, so its correlated
    // delete answer is the strongest proof this path has; the success arm says
    // so instead of claiming a read back.
    if (consent.builtIn) return deletedBuiltIn(target, reply);

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "lost") return lostFailure(reading.reply);
    if (reading.kind === "unreadable") return hiddenNotDeleted(reply);

    if (reading.kind === "absent") {
      deleted.add(targetKey(target));
      log("CONVERSATION_DELETE_DELETED", { conversationId: target.conversationId });

      return {
        ok: true,
        code: "DELETED",
        target,
        proof: "readback",
        stale: !isCurrent(runtime, target),
      };
    }

    const record = reading.record;

    if (record.id !== target.conversationId) return hiddenNotDeleted(reply);
    if (record.agentId !== null && record.agentId !== target.agentId)
      return wrongAgentFailure(record.agentId);

    if (record.hidden !== true) {
      log("CONVERSATION_DELETE_UNCONFIRMED", { conversationId: target.conversationId });

      return failure(
        "DELETE_UNCONFIRMED",
        "the engine answered the delete but the record still reads back visible",
        "retry-delete",
        "Retry the delete; the conversation is visible again.",
      );
    }

    log("CONVERSATION_DELETE_HIDDEN_NOT_DELETED", { conversationId: target.conversationId });

    return failure(
      "HIDDEN_NOT_DELETED",
      "the conversation is hidden but the engine did not delete it",
      "retry-delete",
      "Retry the delete; the hide is already done.",
    );
  }

  /** The one hidden-not-deleted explanation, for both a refusal and an unreadable read. */
  function hiddenNotDeleted(reply: ReplyReading): ConversationActionFailure {
    if (reply.kind === "refused" && unwired(reply)) {
      return failure(
        "HIDDEN_NOT_DELETED",
        "the conversation is hidden, but this engine cannot answer the delete command",
        "none",
        "The conversation is hidden; deletion is not available on this engine build.",
        reply.engineText,
      );
    }

    if (reply.kind === "refused") {
      return failure(
        "HIDDEN_NOT_DELETED",
        "the engine refused the delete of the hidden conversation",
        "retry-delete",
        "Retry the delete; the hide is already done.",
        reply.engineText,
      );
    }

    return unansweredFailure(reply);
  }

  /** The built-in delete: the answer is accepted, and the limitation is stated. */
  function deletedBuiltIn(target: ScopedConversationTarget, reply: ReplyReading): DeleteResult {
    if (reply.kind === "answered") {
      deleted.add(targetKey(target));
      hiddenBuiltIn.delete(targetKey(target));
      log("CONVERSATION_DELETE_DELETED", { conversationId: target.conversationId });

      return {
        ok: true,
        code: "DELETED",
        target,
        proof: "acknowledged",
        stale: !isCurrent(runtime, target),
      };
    }

    if (reply.kind === "refused" && !unwired(reply)) {
      return failure(
        "HIDDEN_NOT_DELETED",
        "the engine refused the delete of the hidden built-in conversation",
        "retry-delete",
        "Retry the delete; the hide is already done.",
        reply.engineText,
      );
    }

    if (reply.kind === "refused") {
      return hiddenNotDeleted(reply);
    }

    return failure(
      "UNKNOWN",
      "the built-in conversation's delete answer never arrived, and its absence cannot be read back per agent",
      "refresh-list",
      "Reconnect and refresh the conversation list; this build cannot read the built-in conversation back.",
    );
  }

  /** The full delete sequence, after the lock. */
  async function runRemove(consent: DeleteConsent): Promise<DeleteResult> {
    const target = consent.target;

    if (!validTarget(target)) return badTargetFailure();
    if (deleted.has(targetKey(target))) return alreadyDeletedFailure();

    // The confirmation dialogue sits between prepare and this call, so the stamp
    // is re-checked before the first write: a home switch there writes nothing.
    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    if (!consent.alreadyHidden) {
      const hidden = await hide(target);

      if (hidden.kind === "failure") return hidden.failure;

      if (hidden.kind === "gone") {
        deleted.add(targetKey(target));
        log("CONVERSATION_DELETE_ALREADY_GONE", { conversationId: target.conversationId });

        return {
          ok: true,
          code: "ALREADY_GONE",
          target,
          proof: "readback",
          stale: !isCurrent(runtime, target),
        };
      }
    }

    return deleteAndConfirm(consent);
  }

  /** One locked delete. */
  async function remove(consent: DeleteConsent): Promise<DeleteResult> {
    const outcome = await lock.run(consent.target, "delete", "", () => runRemove(consent));

    return outcome.kind === "busy" ? busyFailure() : outcome.value;
  }

  /** Whether the record now reads back as visible, hidden, gone or unknown. */
  async function stateOf(consent: DeleteConsent): Promise<DeletionStateReading> {
    const target = consent.target;

    if (!validTarget(target)) return { state: "unknown", agentMismatch: true };
    if (deleted.has(targetKey(target))) return { state: "deleted", agentMismatch: false };
    if (!isCurrent(runtime, target)) return { state: "stale", agentMismatch: false };

    if (consent.builtIn) {
      return {
        state: hiddenBuiltIn.has(targetKey(target)) ? "hidden" : "unknown",
        agentMismatch: false,
      };
    }

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "found") {
      const mismatch = reading.record.agentId !== null && reading.record.agentId !== target.agentId;

      if (mismatch) return { state: "unknown", agentMismatch: true };

      return { state: reading.record.hidden === true ? "hidden" : "visible", agentMismatch: false };
    }

    if (reading.kind === "absent") {
      deleted.add(targetKey(target));

      return { state: "deleted", agentMismatch: false };
    }

    return { state: "unknown", agentMismatch: false };
  }

  /** The restore sequence: unhide, then read the visible flag back. */
  async function runRestore(consent: DeleteConsent): Promise<RestoreResult> {
    const target = consent.target;

    if (!validTarget(target)) return badTargetFailure();
    if (deleted.has(targetKey(target))) return alreadyDeletedFailure();

    const gateFailure = gate(runtime, target);

    if (gateFailure !== null) return gateFailure;

    const body: CapabilityInput<typeof UPDATE_CONVERSATION> = {
      conversation_id: target.conversationId,
      body: { hidden: false },
    };
    const reply = await askConversation(runtime, target.scope.home, UPDATE_CONVERSATION, {
      ...body,
    });

    if (reply.kind === "refused" && unwired(reply))
      return refusedFailure(reply, "the engine cannot answer the update command for this build");

    if (target.conversationId === BUILT_IN_CONVERSATION_ID) return restoredBuiltIn(target, reply);

    const reading = await readConversationRecord(runtime, target.scope.home, target.conversationId);

    if (reading.kind === "lost") return lostFailure(reading.reply);
    if (reading.kind === "unreadable") return unreadableFailure();
    if (reading.kind === "absent") return notInHomeFailure();

    const record = reading.record;

    if (record.id !== target.conversationId) return unreadableFailure();
    if (record.agentId !== null && record.agentId !== target.agentId)
      return wrongAgentFailure(record.agentId);

    if (record.hidden !== true) {
      hiddenBuiltIn.delete(targetKey(target));

      return { ok: true, code: "RESTORED", target, stale: !isCurrent(runtime, target) };
    }

    if (reply.kind === "refused")
      return refusedFailure(reply, "the engine refused to unhide the conversation");

    log("CONVERSATION_DELETE_RESTORE_UNPROVEN", { conversationId: target.conversationId });

    return failure(
      "UNKNOWN",
      "the unhide was sent but the record still reads back as hidden",
      "retry",
      "Retry the restore; the conversation may still be hidden.",
    );
  }

  /** The built-in restore: the update answer's record is the only identity proof. */
  function restoredBuiltIn(target: ScopedConversationTarget, reply: ReplyReading): RestoreResult {
    if (reply.kind === "answered") {
      const record = conversationRecordOf(reply.data);

      if (record === null || record.id !== target.conversationId) return unreadableFailure();
      if (record.agentId !== target.agentId) return wrongAgentFailure(record.agentId);

      if (record.hidden === true) {
        return failure(
          "UNKNOWN",
          "the unhide was sent but the engine's record still reads back as hidden",
          "retry",
          "Retry the restore; the conversation may still be hidden.",
        );
      }

      hiddenBuiltIn.delete(targetKey(target));

      return { ok: true, code: "RESTORED", target, stale: !isCurrent(runtime, target) };
    }

    if (reply.kind === "refused") {
      if (unwired(reply))
        return refusedFailure(reply, "the engine cannot answer the update command for this build");

      return builtInFailure(
        "the engine refused to unhide the built-in default conversation",
        "The built-in conversation belongs to the agent; change its visibility from the agent's own controls.",
        reply.engineText,
      );
    }

    return lostFailure(reply);
  }

  /** One locked restore. */
  async function restore(consent: DeleteConsent): Promise<RestoreResult> {
    const outcome = await lock.run(consent.target, "restore", "", () => runRestore(consent));

    return outcome.kind === "busy" ? busyFailure() : outcome.value;
  }

  return {
    prepare,
    remove,
    restore,
    stateOf,
    isDeleted(target: ScopedConversationTarget): boolean {
      return deleted.has(targetKey(target));
    },
  };
}
