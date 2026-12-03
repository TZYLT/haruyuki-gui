/**
 * The row menu's verbs: rename, fork, delete, pin, unpin and an explicit group.
 *
 * Why these are not in the tree
 *   A tree row is a reading; a verb is a dialogue, a write and a read-back. The
 *   list itself must stay small enough to say what a row means, and the verbs
 *   share one refusal path, one confirmation and one recovery plan, so they are
 *   stated once here and registered as the commands the manifest already
 *   declares.
 *
 * Why every write is followed by a read
 *   A positive reply means the engine answered, not that the record moved. Each
 *   verb's confirmation comes from the action's own read-back: a rename draws
 *   the title the record now holds, a delete draws nothing until the record
 *   cannot be read back. A delete that stops short is offered the action's
 *   typed retry/restore plan rather than a guessed state.
 *
 * Why the primary conversation only explains
 *   An agent's `default` conversation is addressed by its bare id, and the
 *   engine answers a write for it without saying which agent's record changed.
 *   The row keeps the same menu, so the entry is visibly not missing, and the
 *   three write verbs explain the limit instead of running. Pinning is local and
 *   stays available.
 *
 * Why the stale check is here
 *   The argument a command receives is a tree item, and the row it came from
 *   may have been replaced since the menu opened. The row's own home must still
 *   be the engine's, and the row must still be the one the tree draws; an old
 *   element writes nothing.
 */

import * as vscode from "vscode";
import { createTranslator } from "@haruyuki/ui";

import {
  COMMAND_DELETE_CONVERSATION,
  COMMAND_FORK_CONVERSATION,
  COMMAND_OPEN_CONVERSATION,
  COMMAND_OPEN_CONVERSATION_IN_GROUP,
  COMMAND_PIN_CONVERSATION,
  COMMAND_RENAME_CONVERSATION,
  COMMAND_UNPIN_CONVERSATION,
} from "../shared/channels.js";
import type {
  ConversationTree,
  ConversationTreeConnection,
  ConversationTreeRow,
} from "./conversation-tree.js";
import type {
  ConversationActions,
  ConversationActionFailure,
  DeleteConsent,
  DeleteResult,
  DeletionRecovery,
  ScopedConversationTarget,
} from "./workspace-conversation-actions.js";
import { conversationTarget } from "./workspace-conversation-actions.js";
import type { WorkspaceConversationNavigation } from "./workspace-conversation-navigation.js";
import type { WorkspaceConversationPins } from "./workspace-conversation-pins.js";

/** The editor command that creates the column an explicit group asked for. */
const NEW_GROUP_RIGHT = "workbench.action.newGroupRight";

/** The confirmation button a delete needs. */
const DELETE_BUTTON = "Delete";

/** The button an unhide offers. */
const RESTORE_BUTTON = "Restore";

/** The prompt the rename input asks with. */
const RENAME_PROMPT = "New name for this conversation";

/** Why a write verb on the primary conversation does not run. */
const LEGACY_EXPLANATION =
  "This is the agent's primary conversation. The engine cannot prove which agent's record a change would write, so this action only explains the limit.";

/** Why a row's write verb was refused before it reached the engine. */
const MOVED_EXPLANATION =
  "This conversation was read in another engine home, so the action was not run. Refresh the list and choose the conversation again.";

/** Why a row drawn before the list was read again does not write. */
const STALE_EXPLANATION =
  "The list was read again after this row was drawn, so the action was not run. Choose the conversation again.";

/** The home, agent and conversation a gone record used to be addressed by. */
export interface ConversationAvailabilityScope {
  readonly home: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** One quick pick row naming an editor group. */
interface GroupPick {
  readonly label: string;
  readonly description?: string;
  readonly column: number;
}

/** Everything the verb commands need. */
export interface ConversationTreeCommandOptions {
  /** The tree the menu belongs to: resolves the row and shows a proved title. */
  readonly tree: Pick<ConversationTree, "rowOf" | "applyTitle">;
  /** The pin lists a pin or unpin changes. */
  readonly pins: WorkspaceConversationPins;
  /** The write verbs and their read-back. */
  readonly actions: ConversationActions;
  /** The list, so a topology change can be re-read after it lands. */
  readonly navigation: WorkspaceConversationNavigation;
  /** The live connection; read at every command for its stamp and stale check. */
  readonly connection: () => ConversationTreeConnection;
  /**
   * Tell the shell a conversation is gone, or is authoritatively hidden.
   *
   * Bound to the panel host's invalidation: an already open tab for it must
   * release its old subscription and stop drawing a record that no longer is.
   */
  readonly onConversationUnavailable?: (
    scope: ConversationAvailabilityScope,
    detail: string,
  ) => void;
  /** The editor's language; defaults to `vscode.env.language`. */
  readonly locale?: string;
  /** Diagnostic sink: codes and ids, never message text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/**
 * Register the six row-menu commands.
 *
 * @param options the resolver, the verbs, the list and the invalidation callback
 * @returns everything to dispose with the activation
 */
export function createConversationTreeCommands(
  options: ConversationTreeCommandOptions,
): readonly vscode.Disposable[] {
  const t = createTranslator(options.locale ?? vscode.env.language);
  const log = options.log ?? ((): void => undefined);

  /** @returns the live connection, or `null` when reading it failed */
  function liveConnection(): ConversationTreeConnection | null {
    try {
      return options.connection();
    } catch {
      return null;
    }
  }

  /** How a row's stamp reads against the live connection and the list's generation. */
  type StampReading =
    | { readonly kind: "ready"; readonly target: ScopedConversationTarget }
    | { readonly kind: "moved" }
    | { readonly kind: "stale" };

  /**
   * Stamp a row for the write verbs.
   *
   * The row's home must still be the engine's, and the generation the list was
   * read under must still be the current one: a child that restarted between the
   * read and the click cannot prove what the row describes.
   *
   * @param row the row the command named
   * @returns the stamped target, or why the row cannot be written
   */
  function stampOf(row: ConversationTreeRow): StampReading {
    const connection = liveConnection();

    if (connection === null || connection.home !== row.scope.home) return { kind: "moved" };
    if (options.navigation.state().generation !== row.generation) return { kind: "stale" };

    return {
      kind: "ready",
      target: conversationTarget(connection, {
        agentId: row.agentId,
        conversationId: row.conversationId,
      }),
    };
  }

  /**
   * Resolve the stamp, explaining a refusal instead of running the verb.
   *
   * @param row the row the command named
   * @returns the stamped target, or `null` after the refusal was explained
   */
  async function readyTarget(row: ConversationTreeRow): Promise<ScopedConversationTarget | null> {
    const reading = stampOf(row);

    if (reading.kind === "ready") return reading.target;

    if (reading.kind === "moved") {
      await explainMoved();

      return null;
    }

    log("CONVERSATION_TREE_TARGET_STALE", { conversationId: row.conversationId });
    await options.navigation.refresh();
    await explainStale();

    return null;
  }

  /**
   * Tell the shell one target is no longer drawable.
   *
   * @param target the stamped target the verb ran on
   * @param detail the typed reason: the delete's code, or the recovery state
   */
  function unavailable(target: ScopedConversationTarget, detail: string): void {
    if (options.onConversationUnavailable === undefined) return;

    try {
      options.onConversationUnavailable(
        {
          home: target.scope.home,
          agentId: target.agentId,
          conversationId: target.conversationId,
        },
        detail,
      );
    } catch (error) {
      log("CONVERSATION_TREE_UNAVAILABLE_FAILED", {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** @param verb the action the primary conversation cannot run */
  async function explainLegacy(verb: string): Promise<void> {
    log("CONVERSATION_TREE_LEGACY_EXPLAINED", { verb });

    await vscode.window.showInformationMessage(LEGACY_EXPLANATION);
  }

  /** Report that a row was read in a home the engine no longer serves. */
  async function explainMoved(): Promise<void> {
    await vscode.window.showWarningMessage(MOVED_EXPLANATION);
  }

  /** Report that the list moved on after the row was drawn. */
  async function explainStale(): Promise<void> {
    await vscode.window.showWarningMessage(STALE_EXPLANATION);
  }

  /**
   * Report one refused verb, offering only the next step the refusal names.
   *
   * @param failure the refusal, with its typed recovery
   * @param retry the same verb again, for a refusal that says it can be repeated
   */
  async function reportFailure(
    failure: ConversationActionFailure,
    retry: () => Promise<void>,
  ): Promise<void> {
    const retryLabel = t("page.frame.conversations.retry");
    const repeatable =
      failure.recovery.action === "retry" || failure.recovery.action === "retry-delete";
    const refreshable = failure.recovery.action === "refresh-list";
    const message = failure.engineText ?? failure.detail;

    if (!repeatable && !refreshable) {
      await vscode.window.showErrorMessage(message);

      return;
    }

    const answer = await vscode.window.showErrorMessage(message, retryLabel);

    if (answer !== retryLabel) return;

    if (refreshable) {
      await options.navigation.refresh();

      return;
    }

    await retry();
  }

  /** Rename the row a command named. */
  async function rename(argument: unknown): Promise<void> {
    const row = options.tree.rowOf(argument);

    if (row === null) return;

    if (row.legacy) {
      await explainLegacy("rename");

      return;
    }

    const target = await readyTarget(row);

    if (target === null) return;

    const title = await vscode.window.showInputBox({
      prompt: RENAME_PROMPT,
      value: row.title ?? "",
      placeHolder: row.title ?? row.conversationId,
    });

    if (title === undefined) return;

    const result = await options.actions.rename(target, title);

    if (!result.ok) {
      await reportFailure(result, () => rename(argument));

      return;
    }

    // The action read the record back; the list shows that title at once and
    // replaces it as soon as the engine's listing carries the same one.
    options.tree.applyTitle(row, result.title);
  }

  /** Fork the row a command named, then re-read the list the new row joins. */
  async function fork(argument: unknown): Promise<void> {
    const row = options.tree.rowOf(argument);

    if (row === null) return;

    if (row.legacy) {
      await explainLegacy("fork");

      return;
    }

    const target = await readyTarget(row);

    if (target === null) return;

    const result = await options.actions.fork(target);

    if (!result.ok) {
      await reportFailure(result, () => fork(argument));

      return;
    }

    await options.navigation.refresh();
  }

  /** Delete the row a command named: confirm, run the verb, then re-read the list. */
  async function remove(argument: unknown): Promise<void> {
    const row = options.tree.rowOf(argument);

    if (row === null) return;

    if (row.legacy) {
      await explainLegacy("delete");

      return;
    }

    const target = await readyTarget(row);

    if (target === null) return;

    const prepared = await options.actions.prepareDelete(target);

    if (!prepared.ok) {
      await reportFailure(prepared, () => remove(argument));

      return;
    }

    const consent = prepared.consent;
    const answer = await vscode.window.showWarningMessage(
      `${DELETE_BUTTON} "${consent.title ?? row.title ?? row.conversationId}"?`,
      { modal: true },
      DELETE_BUTTON,
    );

    if (answer !== DELETE_BUTTON) return;

    const result = await options.actions.remove(consent);

    if (!result.ok) {
      await offerRecovery(result, consent);

      return;
    }

    unavailable(consent.target, result.code);
    forgetPin(consent);
    await options.navigation.refresh();
  }

  /**
   * Draw the typed retry/restore plan of a delete that stopped short.
   *
   * The plan is rebuilt from the engine before it is drawn and rebuilt again by
   * the action after a retry, so a button always acts on what the record is now.
   *
   * @param result the result that did not prove the record gone
   * @param consent the stamped target the attempt ran on
   */
  async function offerRecovery(result: DeleteResult, consent: DeleteConsent): Promise<void> {
    if (result.ok) return;

    let plan: DeletionRecovery;

    try {
      plan = await options.actions.recover(consent);
    } catch (error) {
      log("CONVERSATION_TREE_RECOVERY_FAILED", {
        reason: error instanceof Error ? error.message : String(error),
      });

      return;
    }

    log("CONVERSATION_TREE_DELETE_STOPPED", {
      state: plan.state,
      canRetry: plan.canRetry,
      canRestore: plan.canRestore,
    });

    if (plan.state === "hidden" || plan.state === "deleted")
      unavailable(consent.target, plan.state);

    const retryLabel = t("page.frame.conversations.retry");
    const buttons: string[] = [];

    if (plan.canRetry) buttons.push(retryLabel);
    if (plan.canRestore) buttons.push(RESTORE_BUTTON);

    const answer =
      buttons.length === 0
        ? await vscode.window.showErrorMessage(result.detail)
        : await vscode.window.showErrorMessage(result.detail, ...buttons);

    if (answer === retryLabel) {
      const retried = await plan.retry();

      if (retried.ok) {
        unavailable(consent.target, retried.code);
        forgetPin(consent);
        await options.navigation.refresh();

        return;
      }

      await offerRecovery(retried, consent);

      return;
    }

    if (answer === RESTORE_BUTTON) {
      const restored = await plan.restore();

      if (restored.ok) {
        await options.navigation.refresh();

        return;
      }

      await vscode.window.showErrorMessage(restored.detail);
    }
  }

  /**
   * Drop the pin of a target this host has just proved gone.
   *
   * @param consent the stamped target the delete ran on
   */
  function forgetPin(consent: DeleteConsent): void {
    options.pins.forget(
      { home: consent.target.scope.home, agentId: consent.target.agentId },
      consent.target.conversationId,
    );
  }

  /** Pin or unpin the row a command named. */
  async function setPinned(argument: unknown, pinned: boolean): Promise<void> {
    const row = options.tree.rowOf(argument);

    if (row === null) return;

    const change = options.pins.setPinned(row.scope, row.conversationId, pinned);

    if (change.ok) return;

    log("CONVERSATION_TREE_PIN_REFUSED", { reason: change.reason ?? "no reason", pinned });

    await vscode.window.showErrorMessage(change.reason ?? LEGACY_EXPLANATION);
  }

  /** Open the row a command named in the editor group the reader picks. */
  async function openInGroup(argument: unknown): Promise<void> {
    const row = options.tree.rowOf(argument);

    if (row === null) return;

    const groups: GroupPick[] = vscode.window.tabGroups.all.map((group) => ({
      label: t("page.frame.conversations.column", { number: group.viewColumn }),
      ...(group.activeTab === undefined ? {} : { description: group.activeTab.label }),
      column: group.viewColumn,
    }));

    groups.push({
      label: t("page.frame.conversations.newColumn"),
      column: vscode.ViewColumn.Beside,
    });

    const answer = await vscode.window.showQuickPick(groups, {
      placeHolder: t("page.frame.conversations.target"),
    });

    if (answer === undefined) return;

    const column =
      answer.column === vscode.ViewColumn.Beside ? await createColumn() : answer.column;

    if (column === undefined || column === vscode.ViewColumn.Beside) return;

    await vscode.commands.executeCommand(COMMAND_OPEN_CONVERSATION, {
      home: row.scope.home,
      agentId: row.agentId,
      conversationId: row.conversationId,
      ...(row.title === null ? {} : { title: row.title }),
      ...(row.pinned ? { pinned: true } : {}),
      column,
    });
  }

  /** @returns the group the editor just created, or `undefined` when it did not */
  async function createColumn(): Promise<number | undefined> {
    await vscode.commands.executeCommand(NEW_GROUP_RIGHT);

    const column = vscode.window.tabGroups.activeTabGroup.viewColumn;

    return column >= 1 ? column : undefined;
  }

  return [
    vscode.commands.registerCommand(COMMAND_RENAME_CONVERSATION, (argument?: unknown) =>
      rename(argument),
    ),
    vscode.commands.registerCommand(COMMAND_FORK_CONVERSATION, (argument?: unknown) =>
      fork(argument),
    ),
    vscode.commands.registerCommand(COMMAND_DELETE_CONVERSATION, (argument?: unknown) =>
      remove(argument),
    ),
    vscode.commands.registerCommand(COMMAND_PIN_CONVERSATION, (argument?: unknown) =>
      setPinned(argument, true),
    ),
    vscode.commands.registerCommand(COMMAND_UNPIN_CONVERSATION, (argument?: unknown) =>
      setPinned(argument, false),
    ),
    vscode.commands.registerCommand(COMMAND_OPEN_CONVERSATION_IN_GROUP, (argument?: unknown) =>
      openInGroup(argument),
    ),
  ];
}
