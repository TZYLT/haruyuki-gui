/**
 * The VS Code host's half of `/memory memfs …` and `/memory remote …`.
 *
 * ## Why it reuses the memory page's direction
 *
 * Both words are the lifecycle verbs the memory page mounts, and this shell
 * already answers them in `./memory-lifecycle-link.ts`: one confirmed binding,
 * one command sender, the shared reset orchestrator with the host's own verified
 * copy, and the page's failure vocabulary. A command that reached the same store
 * by a second route would be a second answer to the same question, so this module
 * composes that direction and prints what it answered. It adds no verb.
 *
 * ## Why a write asks the editor first
 *
 * The five changing verbs are the page's own confirmed set. The page asks in
 * place; a command line has no in-place block, so the editor's own modal is the
 * question — the same arrangement `./autostart-wiring.ts` uses. The question is
 * the page's sentence word for word, built by the shared word table, and a
 * dismissed dialog sends nothing.
 *
 * ## Why a reset is planned first
 *
 * The page reads what a reset would replace before it draws the confirmation, and
 * the reset is then executed against exactly that plan. So this direction asks
 * for `plan-reset` first, names the plan in the question, and passes the same
 * plan back — the orchestrator re-validates it, and a store that moved in between
 * is answered `target-changed` rather than reset.
 *
 * ## Why "off" is a receipt
 *
 * The engine keeps the `.git` directory after a disable and still reports the
 * store as initialized to a listing. The state printed here is the disable
 * answer's own facts, and this module never reads a listing to decide it.
 *
 * ## What is not here
 *
 * `vscode` is not imported: the modal, the storage root and the clock are the
 * owner module's editor facts (`./memory-command-store-owner.ts`), so this file runs in
 * a plain node test.
 */

import type { CommandReply, EngineClientError, MemorySend } from "@haruyuki/core";
import {
  MEMORY_MEMFS_COMMAND_PATH,
  MEMORY_REMOTE_COMMAND_PATH,
  MEMORY_REMOTE_NOT_STORED,
  memoryStoreConfirmationOf,
  memoryStoreDeclinedReceipt,
  memoryStoreReceipt,
  readMemoryStoreCommandArguments,
  type MemoryLifecycleOutcome,
  type MemoryStorePlan,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import type { MemoryResetBackupHost } from "./memory-backup-store.js";
import type { TrustedBinding } from "./command-path.js";
import {
  MEMORY_LIFECYCLE_MESSAGE_KIND,
  runMemoryLifecycleRequest,
  type MemoryLifecycleFailureView,
  type MemoryLifecycleLinkDeps,
  type MemoryLifecyclePanelOutcome,
  type MemoryLifecycleRequestMessage,
} from "./memory-lifecycle-link.js";

/** The owner id the panel action table's rows name. */
export const MEMORY_COMMAND_OWNER = "memory";

/** The canonical paths, in the spellings the command tree declares. */
export const MEMORY_COMMAND_PATHS = Object.freeze({
  memfs: MEMORY_MEMFS_COMMAND_PATH,
  remote: MEMORY_REMOTE_COMMAND_PATH,
});

/** Every path this dispatcher carries, for the action table's own check. */
export const MEMORY_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze([
  MEMORY_COMMAND_PATHS.memfs,
  MEMORY_COMMAND_PATHS.remote,
]);

/** The sentence a send with no live connection is refused with. */
const NOT_CONNECTED_TEXT = "the engine is not connected, so the memory request was not sent.";

/** The sentence for an answer that arrived where the engine owed a reading. */
const NO_ANSWER_TEXT = "the memory command reported acceptance where an answer was owed.";

/** The sentence for a reset the engine answered without a plan. */
const NO_PLAN_TEXT = "the engine answered no plan for the reset, so nothing was reset.";

/** What this dispatcher needs from its owner. */
export interface MemoryCommandDeps {
  /** The live connection and its command invoker. */
  readonly source: AgentCommandSource;
  /** The editor's own question; only an explicit yes is a yes. */
  readonly confirm: (question: string) => Promise<boolean>;
  /** The backup location and store, when this build can reset with one. */
  readonly backup?: MemoryResetBackupHost;
  /** Diagnostic sink: codes only. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the two memory-store words. */
export interface MemoryCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
}

/** The one owner entry the panel command chain registers. */
export interface MemoryCommandOwner {
  /** The owner id the action table's rows name. */
  readonly owner: typeof MEMORY_COMMAND_OWNER;
  /** The dispatcher, read when a path is routed. */
  readonly current: () => MemoryCommandDispatch;
}

/** One refusal that proves nothing was sent. */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** One lost answer: the request may have left, so the page keeps it unknown. */
function unanswered(detail: string): CommandReply {
  return { ok: false, code: "TIMEOUT", detail };
}

/** One receipt for the input area. */
function completed(output: string): CommandReply {
  return { ok: true, completion: "answered", data: { output } };
}

/** @param value any value @returns whether it is a plain record */
function readRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Classify one command failure for the shared memory action's port.
 *
 * The engine client's own codes pass through unchanged; the command layer's
 * codes say the same fact with less precision, so each is mapped onto the client
 * code that names it. The layer's sentence stays as `detail`, and the engine's
 * text travels beside it when it wrote one.
 *
 * @param reply the failed command reply
 * @returns the classified failure the port reports
 */
function engineFailureOf(reply: Extract<CommandReply, { readonly ok: false }>): EngineClientError {
  const engineText = reply.engineText;

  const withText = (code: EngineClientError["code"], detail: string): EngineClientError => ({
    code,
    detail,
    ...(engineText === undefined ? {} : { engineText }),
  });

  switch (reply.code) {
    case "COMMAND_CHANNEL_UNAVAILABLE":
      return withText("NOT_CONNECTED", reply.detail ?? NOT_CONNECTED_TEXT);
    case "COMMAND_UNKNOWN_CAPABILITY":
      return withText(
        "UNKNOWN_COMMAND",
        reply.detail ?? "the command layer does not know the memory store",
      );
    case "COMMAND_CAPABILITY_UNAVAILABLE":
    case "COMMAND_SCOPE_REQUIRED":
    case "COMMAND_BAD_PAYLOAD":
      return withText("REJECTED", reply.detail ?? "the command layer refused the memory request");
    default:
      return withText(reply.code, reply.detail ?? "the command layer refused the memory request");
  }
}

/**
 * Build the shared action's sender over the host's command invoker.
 *
 * The home is read when the verb runs, not when the dispatcher is built: a
 * reconnect between two commands moves the child, and a captured home would send
 * a memory verb to the connection the reader has left.
 *
 * @param source the live connection
 * @param binding the pair the panel's scope named
 * @returns the port the shared action sends through
 */
function createMemorySend(source: AgentCommandSource, binding: TrustedBinding): MemorySend {
  return async (request) => {
    const body = readRecord(request.body);

    // The action builds a record body for every command it sends, so a body that
    // is not one is this shell's own bug rather than a request an engine could
    // answer. Refusing it keeps the envelope's fields from disagreeing.
    if (body === null) {
      return {
        ok: false,
        error: { code: "REJECTED", detail: "the memory command carried no request body" },
      };
    }

    const live = source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return { ok: false, error: { code: "NOT_CONNECTED", detail: NOT_CONNECTED_TEXT } };
    }

    const reply = await source.invoke(live.home, {
      capability: request.capability,
      body,
      runtime: { agent_id: binding.agentId, conversation_id: binding.conversationId },
    });

    if (!reply.ok) return { ok: false, error: engineFailureOf(reply) };

    // The memory capabilities are request/response, so `accepted` is a contract
    // violation, not a result: nothing arrived that the action could decode.
    return reply.completion === "answered"
      ? { ok: true, data: reply.data, raw: reply.data }
      : { ok: false, error: { code: "MALFORMED_RESPONSE", detail: NO_ANSWER_TEXT } };
  };
}

/**
 * Turn one settled refusal into the panel's reply.
 *
 * The codes that prove nothing was sent keep the reader's line, so the sentence
 * can be read and the line retyped. The ones whose answer may have been lost are
 * unanswered, because claiming nothing happened would invite a second write.
 *
 * @param failure the direction's classified refusal
 * @returns the panel's reply
 */
function replyOfFailure(failure: MemoryLifecycleFailureView): CommandReply {
  return failure.code === "transport" || failure.code === "unknown"
    ? unanswered(failure.message)
    : refused(failure.message);
}

/**
 * @param outcome the direction's outcome
 * @returns the page's outcome facts, or `null` for a plan the receipts never draw
 */
function receiptOutcomeOf(outcome: MemoryLifecyclePanelOutcome): MemoryLifecycleOutcome | null {
  return outcome.kind === "reset-plan" ? null : outcome;
}

/**
 * Build the two memory-store words over the live connection.
 *
 * @param deps the live connection, the editor's question and the backup host
 * @returns the dispatcher the panel chain consults
 */
export function createMemoryCommandDispatch(deps: MemoryCommandDeps): MemoryCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /** The direction's deps for the pair this one run is filed under. */
  const linkOf = (binding: TrustedBinding): MemoryLifecycleLinkDeps => ({
    // The command direction answers its own caller; nothing is posted to a panel.
    post: (): void => undefined,
    binding: () => binding,
    sendFor: (pair) => createMemorySend(deps.source, pair),
    ...(deps.backup === undefined ? {} : { backup: deps.backup }),
    log,
  });

  /** @param action one lifecycle verb @returns the request message it becomes */
  const requestOf = (
    action: MemoryLifecycleRequestMessage["action"],
    extra: Partial<MemoryLifecycleRequestMessage> = {},
  ): MemoryLifecycleRequestMessage => ({
    kind: MEMORY_LIFECYCLE_MESSAGE_KIND,
    requestId: "memory-command",
    action,
    ...extra,
  });

  /** @param question the page's own sentence @returns whether the reader agreed */
  const asked = async (question: string): Promise<boolean> => {
    try {
      return await deps.confirm(question);
    } catch {
      // A modal that could not be raised is not a yes.
      return false;
    }
  };

  /** Run one verb and print what it answered. */
  const settled = async (
    link: MemoryLifecycleLinkDeps,
    plan: MemoryStorePlan,
    scopeText: string,
    request: MemoryLifecycleRequestMessage,
  ): Promise<CommandReply> => {
    const answer = await runMemoryLifecycleRequest(request, link);

    if (!answer.ok) return replyOfFailure(answer.failure);

    const outcome = receiptOutcomeOf(answer.outcome);

    return outcome === null
      ? unanswered(NO_PLAN_TEXT)
      : completed(memoryStoreReceipt(plan, outcome, scopeText));
  };

  /** The status read the two remote verbs name their target with. */
  const storedRemoteOf = async (
    link: MemoryLifecycleLinkDeps,
  ): Promise<
    | { readonly ok: true; readonly url: string }
    | { readonly ok: false; readonly reply: CommandReply }
  > => {
    const answer = await runMemoryLifecycleRequest(requestOf("remote-status"), link);

    if (!answer.ok) return { ok: false, reply: replyOfFailure(answer.failure) };

    const outcome = answer.outcome;
    const url = outcome.kind === "remote" ? outcome.url : null;
    const stored = outcome.kind === "remote" && outcome.configured && url !== null;

    return stored ? { ok: true, url } : { ok: false, reply: refused(MEMORY_REMOTE_NOT_STORED) };
  };

  const run = async (
    scope: PanelCommandScope,
    path: string,
    args: string,
  ): Promise<CommandReply> => {
    const reading = readMemoryStoreCommandArguments(path, args);

    if (!reading.ok) return refused(reading.reason);

    // One read of the live connection decides whether anything can be sent: with
    // no child there is no request, which is a refusal the reader can retry, not
    // an unknown request that might have left.
    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") return refused(NOT_CONNECTED_TEXT);

    const plan = reading.plan;
    const binding: TrustedBinding = {
      agentId: scope.agentId,
      conversationId: scope.conversationId,
    };
    const scopeText = `${binding.agentId}/${binding.conversationId}`;
    const link = linkOf(binding);

    switch (plan.kind) {
      case "enable":
        return settled(link, plan, scopeText, requestOf("enable"));
      case "sync":
        return settled(link, plan, scopeText, requestOf("sync"));
      case "disable": {
        if (!(await asked(memoryStoreConfirmationOf(plan)))) {
          return completed(memoryStoreDeclinedReceipt(plan, scopeText));
        }

        return settled(link, plan, scopeText, requestOf("disable"));
      }
      case "reset": {
        const planned = await runMemoryLifecycleRequest(requestOf("plan-reset"), link);

        if (!planned.ok) return replyOfFailure(planned.failure);
        if (planned.outcome.kind !== "reset-plan") return unanswered(NO_PLAN_TEXT);

        const view = planned.outcome.plan;

        if (!(await asked(memoryStoreConfirmationOf(plan, { resetPlan: view })))) {
          return completed(memoryStoreDeclinedReceipt(plan, scopeText));
        }

        return settled(link, plan, scopeText, requestOf("reset", { plan: view }));
      }
      case "remote-status":
        return settled(link, plan, scopeText, requestOf("remote-status"));
      case "remote-set": {
        if (!(await asked(memoryStoreConfirmationOf(plan, { url: plan.url })))) {
          return completed(memoryStoreDeclinedReceipt(plan, scopeText));
        }

        return settled(link, plan, scopeText, requestOf("remote-set", { url: plan.url }));
      }
      case "remote-unset":
      case "remote-push": {
        const stored = await storedRemoteOf(link);

        if (!stored.ok) return stored.reply;
        if (!(await asked(memoryStoreConfirmationOf(plan, { url: stored.url })))) {
          return completed(memoryStoreDeclinedReceipt(plan, scopeText));
        }

        return settled(
          link,
          plan,
          scopeText,
          requestOf(plan.kind === "remote-unset" ? "remote-unset" : "remote-push"),
        );
      }
    }
  };

  return {
    handles: (path: string): boolean => MEMORY_COMMAND_ACTION_PATHS.includes(path),
    run,
  };
}
