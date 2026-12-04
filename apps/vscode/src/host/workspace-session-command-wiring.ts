/**
 * The host's composition of the session verbs: where the real editor, the real
 * workspace and the panel's command channel meet the session command module.
 *
 * The session command module owns the part that is easy to get wrong -- the
 * target it does not trust until the live child confirms it, the single-flight
 * of a repeated trigger, and the generation check that refuses a moved target.
 * Everything it cannot own is here: the palette's create entry, the editor's
 * picker, the panel opener a resume row reveals, and the bind that puts one
 * follow-up into a branch rather than into the conversation it was forked from.
 *
 * Why the create seam names no argument
 *   The create entry this shell already registers decides the agent, the empty
 *   engine home and the empty-agent setup by itself, and its own answer names
 *   the conversation the engine really produced. Rebuilding any of that here
 *   would be a second rule for "which agent a new conversation belongs to".
 *   The seam therefore calls the registered entry with no argument and reports
 *   its outcome unchanged; the entry has already read the list again and
 *   revealed the conversation by the time it answers.
 *
 * Why the resume rows come from the navigation state
 *   Those rows are the ones the native tree draws: already scoped to the
 *   selected agent, already de-duplicated and already in engine order. The
 *   agent's primary conversation is left out because the editor reaches it by
 *   starting a new chat, not by resuming a listed record.
 *
 * Why the send builds its own sender per target
 *   A forked branch is not the conversation the panel currently shows. A sender
 *   shared with the panel would keep the pair the panel bound first, and a
 *   follow-up sent through it would land in the parent conversation -- the one
 *   failure the branch-then-ask command exists to prevent. The seam therefore
 *   binds the branch first and reads the pair the engine actually bound; the
 *   receipt names that conversation, so the caller can compare it with the one
 *   it asked for instead of assuming they are equal.
 *
 * One dispatcher, not one per surface
 *   The panel's command channel, the tree menu and a future palette entry all
 *   end here. Capturing the four facts, choosing the verb and running it happen
 *   once; a second copy would be a second answer to "which conversation is the
 *   window on", and two answers drift the moment a tab changes.
 *
 * The panel channel is not a second protocol
 *   The page states a canonical tree path and the raw arguments after it, and
 *   the host answers with the command layer's own reply. This module only maps
 *   the paths the session verbs own onto the one session handle and answers in
 *   that reply's three arms; a path another surface owns is reported as not this
 *   dispatcher's, so one composition root can chain the dispatchers without a
 *   second message family.
 */

import * as vscode from "vscode";
import { createTranslator, type MessageKey } from "@haruyuki/ui";

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

import { createPanelSender, type PanelSender } from "./conversation-send.js";
import { BUILT_IN_CONVERSATION_ID } from "./workspace-conversation-action-io.js";
import type { ConversationActions } from "./workspace-conversation-actions.js";
import type { WorkspaceCommandOutcome } from "./workspace-commands.js";
import {
  createWorkspaceSessionCommands,
  type SessionCommandName,
  type SessionOutcome,
  type SessionResumeRow,
  type SessionResumeSeams,
  type SessionSend,
  type SessionTarget,
  type WorkspaceSessionCommands,
} from "./workspace-session-commands.js";
import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";

/**
 * The canonical tree paths whose actions this module answers.
 *
 * They are the shared command tree's own words, so a migrated spelling never
 * reaches a session verb under its old name. A path outside this table belongs
 * to another surface and is refused as not carried rather than guessed at.
 */
export const SESSION_COMMAND_PATHS = Object.freeze({
  new: "new",
  resume: "resume",
  rename: "session rename",
  fork: "fork",
  btw: "btw",
} as const satisfies Record<SessionCommandName, string>);

/**
 * Read the session verb a canonical path names.
 *
 * @param path the path a page or a menu sent
 * @returns the verb, or `null` when another surface owns the path
 */
export function sessionCommandOfPath(path: string): SessionCommandName | null {
  for (const [command, name] of Object.entries(SESSION_COMMAND_PATHS)) {
    if (name === path) return command as SessionCommandName;
  }

  return null;
}

/** The connection facts this module needs from the workspace runtime. */
export interface SessionWiringRuntime {
  connection(): {
    readonly home: string;
    readonly generation: number;
    readonly phase: string;
  };
  invoke(
    home: string,
    call: { readonly capability: string; readonly body: Record<string, unknown> },
  ): Promise<CommandReply>;
}

/** The selected conversation, as the workspace's own reading states it. */
export interface SessionWiringScope {
  readonly agentId: string | null;
  readonly conversationId: string | null;
}

/** The front conversation panel's confirmed binding. */
export interface SessionWiringFocused {
  readonly home: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The list the resume picker offers, and the call that reads it again. */
export interface SessionWiringNavigation {
  state(): {
    readonly rows: readonly {
      readonly agentId: string;
      readonly conversationId: string;
      readonly title: string | null;
    }[];
  };
  refresh(): Promise<unknown>;
}

/** The workspace commands this module delegates its other paths to. */
export interface SessionWiringCommands {
  newConversation(requested?: unknown): Promise<WorkspaceCommandOutcome>;
  openConversation(requested?: unknown): Promise<WorkspaceCommandOutcome>;
}

/** What one dispatch carries, besides the verb. */
export interface SessionCommandPayload {
  /** The new title, for the rename verb. */
  readonly title?: string;
  /** The follow-up, for the branch-then-ask verb. */
  readonly prompt?: string;
  /**
   * An explicit target, when the caller already read one.
   *
   * Omitted, the dispatcher captures the window's confirmed conversation; a
   * surface that already holds the four facts passes them instead of letting a
   * tab change between its read and this call.
   */
  readonly target?: SessionTarget;
}

/**
 * The one object every session-command surface holds.
 *
 * `commands` is the session module's own handle, exposed because a caller that
 * has already resolved the target may call a verb directly. `dispatch` is the
 * entry the surfaces use: it captures the target and chooses the verb once.
 */
export interface WorkspaceSessionDispatcher {
  /** The session module's verbs, for a caller that brings its own target. */
  readonly commands: WorkspaceSessionCommands;
  /** The four facts for the window's confirmed conversation, or `null`. */
  target(): SessionTarget | null;
  /** Run one verb in the window's conversation, or in the target the caller names. */
  dispatch(command: SessionCommandName, payload?: SessionCommandPayload): Promise<SessionOutcome>;
}

/**
 * The panel channel's dispatcher for the paths this module owns.
 *
 * `handles` is what lets one composition root chain several surfaces over the
 * shared channel: this module answers its own paths and says so for the rest,
 * instead of refusing an action another dispatcher was ready to run.
 */
export interface SessionPanelDispatch extends PanelCommandDispatch {
  /** Whether this dispatcher owns one canonical path. */
  handles(path: string): boolean;
}

/** Everything the composition reads, all of it already owned by the shell. */
export interface WorkspaceSessionWiringOptions {
  /** The live child: the home, the generation and the command path. */
  readonly runtime: SessionWiringRuntime;
  /** The same write verbs the native tree uses; one instance, never a second. */
  readonly actions: Pick<ConversationActions, "rename" | "fork">;
  /** The window's selected conversation and the list it is drawn from. */
  readonly scopes: {
    current(): SessionWiringScope;
    focused(): SessionWiringFocused | null;
    readonly navigation: SessionWiringNavigation;
  };
  /** The registered workspace commands the create and reveal seams call. */
  readonly commands: SessionWiringCommands;
  /** `vscode.env.language`, exactly as the editor spells it. */
  readonly locale: string;
  /** Diagnostic sink: codes and ids, never message text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Test seam: build the sender for one target; defaults to the panel sender. */
  readonly createSender?: (target: SessionTarget) => PanelSender;
  /** Test seam: draw the picker; defaults to the editor's quick pick. */
  readonly pick?: (rows: readonly SessionResumeRow[]) => Promise<SessionResumeRow | undefined>;
}

/** The token the sender's bind fence compares: one home and one child. */
function fenceToken(connection: { readonly home: string; readonly generation: number }): string {
  return `${connection.home}\u0000${connection.generation}`;
}

/**
 * Publish a send failure in the send receipt's three words.
 *
 * `TIMEOUT` and a malformed answer are `UNKNOWN`: the message may have landed,
 * so the caller reads the branch again rather than resending it. A refused
 * connection is `DISCONNECTED`, and everything else is `FAILED` -- nothing was
 * accepted and the message may be tried again.
 *
 * @param code the command layer's code
 * @returns the receipt's word
 */
function receiptCodeOf(code: string): "DISCONNECTED" | "FAILED" | "UNKNOWN" {
  if (code === "NOT_CONNECTED") return "DISCONNECTED";
  if (code === "TIMEOUT" || code === "MALFORMED_RESPONSE") return "UNKNOWN";

  return "FAILED";
}

/**
 * Publish one session outcome in the command layer's own reply shape.
 *
 * A refusal proves nothing ran, an unknown outcome proves only that nobody
 * answered, and a success is an answered command. The closed reply vocabulary
 * cannot carry every session code, so the mapping keeps the three facts a page
 * branches on -- unavailable, bad request, unanswered -- and folds the rest into
 * the engine's own refusal.
 *
 * @param outcome what the session module settled on
 * @returns the reply the panel channel can carry
 */
function replyOf(outcome: SessionOutcome): CommandReply {
  if (outcome.kind === "refused" || outcome.kind === "unknown") {
    return {
      ok: false,
      code: failureCodeOf(outcome),
      detail: outcome.detail,
      ...(outcome.engineText === null ? {} : { engineText: outcome.engineText }),
    };
  }

  return { ok: true, completion: "answered", data: { output: null } };
}

/**
 * Choose the reply code for one failed session outcome.
 *
 * @param failure the refusal or the unanswered attempt
 * @returns the closed-set code a page branches on
 */
function failureCodeOf(
  failure: Extract<SessionOutcome, { kind: "refused" } | { kind: "unknown" }>,
): CommandErrorCode {
  if (failure.kind === "unknown") return "TIMEOUT";

  switch (failure.code) {
    case "NOT_CONNECTED":
      return "NOT_CONNECTED";
    case "UNWIRED":
    case "UNAVAILABLE":
      return "COMMAND_CAPABILITY_UNAVAILABLE";
    case "INVALID_ARGUMENT":
    case "NO_PROMPT":
    case "NO_TARGET":
      return "COMMAND_BAD_PAYLOAD";
    default:
      return "REJECTED";
  }
}

/**
 * Build the host's session-command entry.
 *
 * @param options the runtime, the write verbs, the window's selection and the
 *   registered commands
 * @returns the dispatcher every session-command surface shares
 */
export function createWorkspaceSessionCommandWiring(
  options: WorkspaceSessionWiringOptions,
): WorkspaceSessionDispatcher {
  const t = createTranslator(options.locale);
  const report = (code: string, detail?: Record<string, unknown>): void => {
    try {
      options.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  };

  /** The live connection, or `null` when the runtime cannot state one. */
  function connection(): { home: string; generation: number; phase: string } | null {
    try {
      return options.runtime.connection();
    } catch {
      return null;
    }
  }

  /** The four facts for the window's confirmed conversation, or `null`. */
  function target(): SessionTarget | null {
    const live = connection();

    if (live === null) return null;

    const focused = options.scopes.focused();
    const current = options.scopes.current();
    const agentId = focused?.agentId ?? current.agentId;

    if (agentId === null) return null;

    // The phase is not checked here: a disconnected window still has a home and
    // a child generation, and the session module's own trust check is the one
    // that reports the refusal in its own words.
    return {
      home: live.home,
      agentId,
      conversationId: focused?.conversationId ?? current.conversationId ?? BUILT_IN_CONVERSATION_ID,
      generation: live.generation,
    };
  }

  /**
   * The create seam: the registered entry, called as the palette calls it.
   *
   * It takes no argument on purpose (see the file comment); its answer names the
   * conversation the engine produced, and the session module adds the connection
   * that served it.
   */
  const create = (): Promise<WorkspaceCommandOutcome> => options.commands.newConversation();

  /** The rows the picker offers: the tree's own rows, without the primary one. */
  function resumeRows(owner: {
    readonly home: string;
    readonly agentId: string;
  }): readonly SessionResumeRow[] {
    let rows: readonly {
      readonly agentId: string;
      readonly conversationId: string;
      readonly title: string | null;
    }[];

    try {
      rows = options.scopes.navigation.state().rows;
    } catch {
      report("SESSION_RESUME_LIST_FAILED", { agentId: owner.agentId });

      return [];
    }

    return rows
      .filter(
        (row) =>
          row.agentId === owner.agentId &&
          row.conversationId !== "" &&
          row.conversationId !== BUILT_IN_CONVERSATION_ID,
      )
      .map((row) => ({
        agentId: row.agentId,
        conversationId: row.conversationId,
        title: row.title,
      }));
  }

  /** Draw the editor's picker over the rows the session module offered. */
  async function pick(rows: readonly SessionResumeRow[]): Promise<SessionResumeRow | undefined> {
    if (options.pick !== undefined) return options.pick(rows);

    const items = rows.map((row) => ({
      label: row.title ?? t("page.workspace.untitled" as MessageKey),
      row,
    }));

    const choice = await vscode.window.showQuickPick(items, {
      placeHolder: t("page.frame.conversations.title" as MessageKey),
    });

    return choice?.row;
  }

  /**
   * Reveal the confirmed target through the registered open entry.
   *
   * The entry checks the row's home against the live connection before it opens,
   * which is why the four facts travel with the request rather than a bare id.
   * A refusal is thrown so the session module reports its own open failure
   * rather than this module inventing a sentence.
   */
  async function open(confirmed: SessionTarget): Promise<void> {
    const outcome = await options.commands.openConversation({
      home: confirmed.home,
      agentId: confirmed.agentId,
      conversationId: confirmed.conversationId,
    });

    if (outcome.kind === "opened") return;

    report("SESSION_RESUME_OPEN_REFUSED", { kind: outcome.kind });

    throw new Error(
      outcome.kind === "refused"
        ? `the conversation could not be opened (${outcome.code})`
        : "the conversation could not be opened",
    );
  }

  const resume: SessionResumeSeams = { rows: resumeRows, pick, open };

  /**
   * Build the sender one branch's follow-up uses.
   *
   * The sender is created for this target alone: its bind is the branch, and the
   * fence compares the home and generation the shell is serving now, so a home
   * adoption between the fork and the send is refused instead of written into
   * another engine.
   */
  function senderFor(branch: SessionTarget): PanelSender {
    if (options.createSender !== undefined) return options.createSender(branch);

    return createPanelSender({
      invoke: (call) => options.runtime.invoke(branch.home, call),
      fence: {
        capture: () => {
          const live = connection();
          return live === null ? "" : fenceToken(live);
        },
        current: (token) => {
          const live = connection();
          return live !== null && token === fenceToken(live);
        },
      },
      log: (code, detail) => report(code, detail),
    });
  }

  /**
   * Deliver one follow-up into the branch's own conversation.
   *
   * The branch is bound before anything is written: a bind that answers with
   * another pair means the message would land somewhere the reader did not ask
   * for, so nothing is sent and the refusal names the failure. A successful send
   * reports the conversation the engine bound -- the actual one, not this
   * module's assumption about it.
   */
  const send: SessionSend = async (branch, text) => {
    const sender = senderFor(branch);

    let started: Awaited<ReturnType<PanelSender["start"]>>;

    try {
      started = await sender.start({
        agentId: branch.agentId,
        conversationId: branch.conversationId,
      });
    } catch {
      report("SESSION_SEND_BIND_THREW", { conversationId: branch.conversationId });

      return {
        ok: false,
        code: "UNKNOWN",
        detail: "the branch could not be bound, so the follow-up was not sent",
      };
    }

    if (!started.ok) {
      report("SESSION_SEND_BIND_FAILED", { code: started.code });

      return {
        ok: false,
        code: receiptCodeOf(started.code),
        detail: started.engineText ?? started.detail ?? started.code,
      };
    }

    if (
      started.pair.agentId !== branch.agentId ||
      started.pair.conversationId !== branch.conversationId
    ) {
      report("SESSION_SEND_BOUND_ELSEWHERE", { conversationId: branch.conversationId });

      return {
        ok: false,
        code: "FAILED",
        detail: "the branch could not be bound to the conversation it was forked from",
      };
    }

    let result: Awaited<ReturnType<PanelSender["send"]>>;

    try {
      result = await sender.send(text);
    } catch {
      report("SESSION_SEND_THREW", { conversationId: branch.conversationId });

      return {
        ok: false,
        code: "UNKNOWN",
        detail: "the follow-up may have been sent but the answer never arrived",
      };
    }

    if (!result.ok) {
      return {
        ok: false,
        code: receiptCodeOf(result.code),
        detail: result.engineText ?? result.detail ?? result.code,
      };
    }

    return { ok: true, conversationId: started.pair.conversationId };
  };

  const commands = createWorkspaceSessionCommands({
    runtime: options.runtime,
    actions: options.actions,
    create,
    resume,
    send,
    refresh: async () => {
      await options.scopes.navigation.refresh();
    },
    currentAgent: () => options.scopes.current().agentId,
    log: (code, detail) => report(code, detail),
  });

  /** The request one dispatch hands the session module. */
  function requestOf(
    command: SessionCommandName,
    payload: SessionCommandPayload,
  ): Record<string, unknown> {
    const chosen = payload.target ?? target();

    if (chosen === null) return { ...payload };

    return {
      target: chosen,
      ...(payload.title === undefined ? {} : { title: payload.title }),
      ...(payload.prompt === undefined ? {} : { prompt: payload.prompt }),
    };
  }

  const dispatcher: WorkspaceSessionDispatcher = {
    commands,
    target,
    async dispatch(command, payload = {}) {
      const request = requestOf(command, payload);

      switch (command) {
        case "new":
          return commands.newConversation(request);
        case "resume":
          return commands.resumeConversation(request);
        case "rename":
          return commands.renameConversation(request);
        case "fork":
          return commands.forkConversation(request);
        case "btw":
          return commands.btw(request);
      }
    },
  };

  return dispatcher;
}

/**
 * Build the panel channel's half from one dispatcher.
 *
 * The channel hands this only the binding it verified and the path and
 * arguments its whitelist accepted, so nothing here re-reads a page message.
 * The target is stamped with the live child at the moment of the run: the page
 * named a pair, not a home or a generation, so those two remain the host's to
 * read.
 *
 * @param dispatcher the session dispatcher this composition built
 * @param runtime the live connection the panel's pair is stamped with
 * @returns the dispatcher the panel channel calls, with a path guard
 */
export function createSessionPanelDispatch(
  dispatcher: WorkspaceSessionDispatcher,
  runtime: Pick<SessionWiringRuntime, "connection">,
): SessionPanelDispatch {
  /** The four facts for one page's checked binding, or `null` when it cannot be stamped. */
  function targetOf(scope: PanelCommandScope): SessionTarget | null {
    let live: ReturnType<SessionWiringRuntime["connection"]>;

    try {
      live = runtime.connection();
    } catch {
      return null;
    }

    // The phase is not read here: a disconnected window still serves a home and
    // a generation, and the session module's trust check turns that into the
    // connection refusal the page translates, rather than a bad-request one.
    return {
      home: live.home,
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      generation: live.generation,
    };
  }

  return {
    handles(path) {
      return sessionCommandOfPath(path) !== null;
    },
    async run(scope, path, args) {
      const command = sessionCommandOfPath(path);

      if (command === null) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this path is not carried by the session command dispatcher",
        };
      }

      const chosen = targetOf(scope);
      const title = command === "rename" ? args.trim() : "";
      const prompt = command === "btw" && args.trim() !== "" ? args : "";
      const payload: SessionCommandPayload = {
        ...(title === "" ? {} : { title }),
        ...(prompt === "" ? {} : { prompt }),
        ...(chosen === null ? {} : { target: chosen }),
      };

      return replyOf(await dispatcher.dispatch(command, payload));
    },
  };
}
