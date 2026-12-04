/**
 * The panel's mod command route: one runtime-declared command, at most one send.
 *
 * Why this file is not the shared actions
 *   The declaration, the connection generation and the engine's handshake answer
 *   are all facts about the *runtime*, and in this shell they live in the core
 *   child, not in the extension host: the device frames are folded there, the
 *   catalog is created there, and the only process holding a socket is that one.
 *   So this module owns the panel half -- it receives the pair the panel channel
 *   already verified, names the command, reads what the runtime currently
 *   declares, and answers the page -- and the child owns the decision half
 *   through the narrow port below. It never re-implements the shared actions'
 *   gates; it only refuses early, with a sentence, the cases where asking would
 *   be pointless.
 *
 * Why a run reads before it sends
 *   The page's message names a command, not the declaration it drew, so the host
 *   cannot compare "what the reader saw" against "what the runtime says" on its
 *   own. It can do the next best thing, and the thing that actually protects the
 *   reader: read the current declaration, refuse when the name is gone, is
 *   reserved, or was declared twice, and hand the exact declaration it just read
 *   to the child. The child re-reads the same target immediately before the
 *   write, so a reload or a disconnect in the window between the two reads is
 *   refused there and never reaches the engine. A coordinator whose message does
 *   carry the page's own declaration should call {@link PanelModCommandDispatch.runDeclared}
 *   instead; the same comparison then happens here first, and again in the child.
 *
 * The path grammar, and why it is one prefix
 *   The command tree is a closed list of canonical paths, and mod ids are not in
 *   it: they appear and vanish with the runtime. So one prefix carries them all,
 *   `mod.<id>` with the engine's own id grammar after it, and the host's
 *   whitelist only has to learn that prefix rather than every id a mod may
 *   declare. Nothing else may reach this superclass: {@link handles} answers for
 *   that grammar alone, so a mixed chain of dispatchers can try this one first
 *   and fall through for every other path.
 *
 * What the page gets back, and what it never gets
 *   A correlated answer is `answered`, with the runtime's output, its receipt
 *   settlement and whether the declaration still stands after the answer. A
 *   refusal is the closed reply vocabulary with a diagnostic sentence, plus the
 *   engine's own words when it had any. The three unknown outcomes -- no receipt,
 *   an unattributable frame, a connection that moved -- are refusals here, never
 *   `accepted` and never a completed command: the request may have run, so the
 *   reader keeps the input and the surface does not re-send it. An engine build
 *   that predates request-correlated answers is refused before a byte moves with
 *   a reason the surface can show, so the reader sees why rather than watching a
 *   wait that cannot end.
 *
 * What this module deliberately does not do
 *   It owns no connection, no timer and no retry. It does not open a picker or a
 *   dialog. It reads no catalog of its own: the child's reading is injected as a
 *   port, which is what lets this file be tested with a fake runtime and keeps a
 *   second copy of the mod catalog out of the extension host.
 */

import type {
  CommandErrorCode,
  CommandReply,
  ModCatalogSnapshot,
  ModCommandDeclaration,
  ModCommandFailureCode,
  ModCommandOutcome,
  ModCommandTarget,
} from "@haruyuki/core";

import {
  PANEL_COMMAND_ARGS_LIMIT,
  type PanelCommandDispatch,
  type PanelCommandScope,
} from "../shared/panel-command-messages.js";

/** The one prefix every mod command path carries. */
export const MOD_COMMAND_PATH_PREFIX = "mod.";

/** Longest command id accepted; the engine's own ids are far shorter. */
const ID_CHAR_LIMIT = 100;

/**
 * The engine's id grammar, mirrored rather than re-invented.
 *
 * The catalog keeps a declaration only when it matches this, so a path that does
 * not match cannot name anything the runtime could have declared. Refusing it
 * here keeps the page's mistake a payload problem instead of a "not declared"
 * answer that would send it looking in the wrong place.
 */
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/**
 * The canonical path for one mod command.
 *
 * @param id the wire id, without a leading slash
 * @returns the path the panel channel carries
 */
export function modCommandPath(id: string): string {
  return `${MOD_COMMAND_PATH_PREFIX}${id}`;
}

/**
 * Read the command id out of one canonical path.
 *
 * @param path a canonical command-tree path
 * @returns the id, or `null` when the path is not a mod command path
 */
export function readModCommandId(path: string): string | null {
  if (!path.startsWith(MOD_COMMAND_PATH_PREFIX)) return null;

  const id = path.slice(MOD_COMMAND_PATH_PREFIX.length);

  if (id.length === 0 || id.length > ID_CHAR_LIMIT || !ID_PATTERN.test(id)) return null;

  return id;
}

/**
 * @param path a canonical command-tree path
 * @returns whether this dispatcher owns that path
 */
export function isModCommandPath(path: string): boolean {
  return readModCommandId(path) !== null;
}

/**
 * What the child states for one target, in the catalog's own three states.
 *
 * `unstated` and `unreadable` are kept apart for the same reason the catalog
 * keeps them apart: the first is the runtime not having said anything yet, the
 * second is a reading that failed and proves nothing.
 */
export type PanelModCommandReadout =
  | { readonly kind: "snapshot"; readonly snapshot: ModCatalogSnapshot }
  | { readonly kind: "unstated" }
  | { readonly kind: "unreadable" };

/** One run's facts, exactly as the host read them. */
export interface PanelModCommandRunRequest {
  /** The pair and the connection generation the declaration was read on. */
  readonly target: ModCommandTarget;
  /** The declaration the reader is acting on. */
  readonly expected: ModCommandDeclaration;
  /** The argument text after the command word, exactly as the reader typed it. */
  readonly args: string;
}

/**
 * The narrow port the core child provides.
 *
 * `read` may answer synchronously: a shell whose host holds a mirror of the
 * catalog satisfies it with a plain value, while a shell that must ask the child
 * satisfies it with a promise. `run` is always asynchronous -- the engine's
 * answer is the point -- and its outcome is the shared actions' own, unchanged,
 * so this layer never invents a fourth state.
 */
export interface PanelModCommandSource {
  /**
   * Read the current declaration for one verified target.
   *
   * @param scope the pair the panel channel verified
   * @returns the snapshot, "nothing stated yet", or "unreadable"
   */
  read(scope: PanelCommandScope): PanelModCommandReadout | Promise<PanelModCommandReadout>;

  /**
   * Run one declared command on the connection it was read on.
   *
   * @param request the exact target, declaration and arguments
   * @returns the shared actions' outcome, never a throw
   */
  run(request: PanelModCommandRunRequest): Promise<ModCommandOutcome>;
}

/** What the composition root injects. */
export interface PanelModCommandDispatchDeps {
  /** The child's reading and execution port. */
  readonly source: PanelModCommandSource;
  /** Diagnostic sink: codes and command ids, never argument text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the mod commands. */
export interface PanelModCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;

  /**
   * Run one command using the declaration the page drew.
   *
   * Callers whose message carries the page's declaration should use this instead
   * of {@link PanelCommandDispatch.run}: the declaration is compared with the
   * current one here, and again in the child, so a reload between the reader's
   * click and the send is refused instead of run.
   *
   * @param scope the verified pair
   * @param declaration the declaration the page drew
   * @param args the argument text after the command word
   * @returns the panel channel's reply
   */
  runDeclared(
    scope: PanelCommandScope,
    declaration: ModCommandDeclaration,
    args: string,
  ): Promise<CommandReply>;
}

/**
 * How each shared failure is published in the panel's reply vocabulary.
 *
 * The reply codes are the page's branch keys, so the map is exhaustive: a shared
 * code added without a row here is a compile error. `UNKNOWN` outcomes and
 * `refused` ones share the table because the page branches on one union; the
 * mapping keeps "the engine refused" distinct from "we cannot know", which is
 * the distinction the reader acts on.
 */
export const MOD_COMMAND_REPLY_CODES = Object.freeze({
  INVALID_TARGET: "COMMAND_BAD_PAYLOAD",
  NOT_READY: "NOT_CONNECTED",
  RECEIPTS_UNAVAILABLE: "COMMAND_CAPABILITY_UNAVAILABLE",
  STALE_CONNECTION: "NOT_CONNECTED",
  UNDECLARED: "REJECTED",
  BLOCKED_NAME: "REJECTED",
  DECLARATION_CHANGED: "REJECTED",
  BUSY: "REJECTED",
  ENGINE_REFUSED: "REJECTED",
  UNKNOWN_CAPABILITY: "COMMAND_UNKNOWN_CAPABILITY",
  CHANNEL_UNAVAILABLE: "COMMAND_CHANNEL_UNAVAILABLE",
  NO_RECEIPT: "TIMEOUT",
  UNATTRIBUTED: "MALFORMED_RESPONSE",
  RECONNECTED: "NOT_CONNECTED",
  MALFORMED_RESPONSE: "MALFORMED_RESPONSE",
  SEND_THREW: "TIMEOUT",
} satisfies Record<ModCommandFailureCode, CommandErrorCode>);

/** One answered reply, with the runtime's own result as its data. */
function answered(data: unknown): CommandReply {
  return { ok: true, completion: "answered", data };
}

/**
 * One refusal, with the engine's untrusted words when the outcome carried them.
 *
 * @param code the closed reply code the page branches on
 * @param detail the English diagnostic sentence
 * @param engineText the runtime's own words, when it said any
 * @returns the failure arm
 */
function refused(code: CommandErrorCode, detail: string, engineText?: string): CommandReply {
  return engineText === undefined
    ? { ok: false, code, detail }
    : { ok: false, code, detail, engineText };
}

/**
 * @param thrown whatever a collaborator threw
 * @returns one English ASCII sentence for a log or a refusal
 */
function describeError(thrown: unknown): string {
  return thrown instanceof Error && thrown.message !== ""
    ? thrown.message
    : "the mod command failed without a message";
}

/**
 * Publish one shared outcome in the panel's reply vocabulary.
 *
 * @param outcome the shared actions' answer
 * @returns the reply the panel channel can carry
 */
function replyOf(outcome: ModCommandOutcome): CommandReply {
  if (outcome.state === "completed") {
    return answered({
      commandId: outcome.commandId,
      requestId: outcome.requestId,
      output: outcome.output,
      settlement: outcome.settlement,
      declaration: outcome.declaration,
    });
  }

  return refused(
    MOD_COMMAND_REPLY_CODES[outcome.code],
    outcome.detail,
    ...(outcome.engineText === undefined ? [] : ([outcome.engineText] as const)),
  );
}

/**
 * Build the dispatcher over the child's port.
 *
 * @param deps the source and the diagnostic sink
 * @returns the dispatcher the panel channel calls, with its path guard
 */
export function createPanelModCommandDispatch(
  deps: PanelModCommandDispatchDeps,
): PanelModCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  /**
   * @param code the diagnostic code @param detail optional structured fields
   * @returns nothing; a broken sink never fails a command
   */
  function report(code: string, detail?: Record<string, unknown>): void {
    try {
      deps.log?.(code, detail);
    } catch {
      // A diagnostic sink is not allowed to fail a command.
    }
  }

  /**
   * Read one target's declaration, treating a throwing port as unreadable.
   *
   * @param scope the verified pair
   * @returns the reading
   */
  async function readOf(scope: PanelCommandScope): Promise<PanelModCommandReadout> {
    try {
      return await deps.source.read(scope);
    } catch (thrown: unknown) {
      report("PANEL_MOD_COMMAND_READ_FAILED", { detail: describeError(thrown) });

      return { kind: "unreadable" };
    }
  }

  /**
   * The gate every run passes: current declaration, no collision, exact target.
   *
   * @param scope the verified pair
   * @param commandId the command the path named
   * @param drawn the declaration the page drew, or `null` when the page only named a path
   * @returns the declaration to run, or the reply that stops the run
   */
  async function admit(
    scope: PanelCommandScope,
    commandId: string,
    drawn: ModCommandDeclaration | null,
  ): Promise<
    | {
        readonly ok: true;
        readonly expected: ModCommandDeclaration;
        readonly target: ModCommandTarget;
      }
    | { readonly ok: false; readonly reply: CommandReply }
  > {
    if (!ID_PATTERN.test(commandId) || commandId.length > ID_CHAR_LIMIT) {
      return {
        ok: false,
        reply: refused("COMMAND_BAD_PAYLOAD", "the path does not name a mod command id."),
      };
    }

    const reading = await readOf(scope);

    if (reading.kind === "unreadable") {
      return {
        ok: false,
        reply: refused(
          "COMMAND_CHANNEL_UNAVAILABLE",
          "the runtime's mod declarations could not be read, so the command cannot be proven current.",
        ),
      };
    }

    if (reading.kind === "unstated") {
      return {
        ok: false,
        reply: refused(
          "REJECTED",
          "the runtime has not stated any mod command for this conversation yet.",
        ),
      };
    }

    const { snapshot } = reading;

    if (
      snapshot.target.agentId !== scope.agentId ||
      snapshot.target.conversationId !== scope.conversationId
    ) {
      // A reading for another pair would authorize a command in a conversation
      // the reader is not looking at, which is the one thing the pair check on
      // the panel link exists to prevent.
      return {
        ok: false,
        reply: refused(
          "MALFORMED_RESPONSE",
          "the reading named a conversation other than the one this panel is showing.",
        ),
      };
    }

    if (snapshot.blocked.some((command) => command.id === commandId)) {
      report("PANEL_MOD_COMMAND_BLOCKED", { command: commandId });

      return {
        ok: false,
        reply: refused(
          "REJECTED",
          "the command surface owns this name, so the runtime's declaration must not be run.",
        ),
      };
    }

    if (snapshot.repeated.includes(commandId)) {
      report("PANEL_MOD_COMMAND_REPEATED", { command: commandId });

      return {
        ok: false,
        reply: refused(
          "REJECTED",
          "the runtime declared this command more than once, so which declaration would run cannot be proven.",
        ),
      };
    }

    const declared = snapshot.commands.find((command) => command.id === commandId);

    if (declared === undefined) {
      return {
        ok: false,
        reply: refused(
          "REJECTED",
          "the runtime is not declaring this mod command for the conversation right now.",
        ),
      };
    }

    if (
      drawn !== null &&
      (drawn.description !== declared.description || drawn.usage !== declared.usage)
    ) {
      // The page drew one text and the runtime now declares another; running the
      // id anyway would report an answer about a command the reader did not see.
      report("PANEL_MOD_COMMAND_DECLARATION_CHANGED", { command: commandId });

      return {
        ok: false,
        reply: refused(
          "REJECTED",
          "the declaration changed since it was drawn; the captured description or usage no longer matches.",
        ),
      };
    }

    return {
      ok: true,
      expected: drawn ?? {
        id: declared.id,
        description: declared.description,
        usage: declared.usage,
      },
      target: {
        agentId: snapshot.target.agentId,
        conversationId: snapshot.target.conversationId,
        connection: snapshot.connection,
      },
    };
  }

  /**
   * The one execution path both public verbs share.
   *
   * @param scope the verified pair
   * @param commandId the command the path named
   * @param drawn the declaration the page drew, or `null`
   * @param args the argument text after the command word
   * @returns the panel channel's reply
   */
  async function execute(
    scope: PanelCommandScope,
    commandId: string,
    drawn: ModCommandDeclaration | null,
    args: string,
  ): Promise<CommandReply> {
    if (args.length > PANEL_COMMAND_ARGS_LIMIT) {
      return refused(
        "COMMAND_BAD_PAYLOAD",
        "the command run carried more argument text than a command line may.",
      );
    }

    const admitted = await admit(scope, commandId, drawn);

    if (!admitted.ok) return admitted.reply;

    let outcome: ModCommandOutcome;

    try {
      outcome = await deps.source.run({
        target: admitted.target,
        expected: admitted.expected,
        args,
      });
    } catch (thrown: unknown) {
      // The port promises never to reject. A rejection is a wiring fault, and the
      // one answer it may not produce is a completion: nothing here proves the
      // request even left the host.
      report("PANEL_MOD_COMMAND_RUN_THREW", { command: commandId, detail: describeError(thrown) });

      return refused(
        "TIMEOUT",
        "the mod command route threw instead of answering; whether the request left this process is unknown.",
      );
    }

    if (outcome.state !== "completed") {
      report("PANEL_MOD_COMMAND_UNSETTLED", { command: commandId, code: outcome.code });
    }

    return replyOf(outcome);
  }

  return {
    handles(path: string): boolean {
      return isModCommandPath(path);
    },

    run(scope: PanelCommandScope, path: string, args: string): Promise<CommandReply> {
      const commandId = readModCommandId(path);

      if (commandId === null) {
        return Promise.resolve(
          refused("COMMAND_BAD_PAYLOAD", "the path does not name a mod command."),
        );
      }

      return execute(scope, commandId, null, args);
    },

    runDeclared(
      scope: PanelCommandScope,
      declaration: ModCommandDeclaration,
      args: string,
    ): Promise<CommandReply> {
      return execute(scope, declaration.id, declaration, args);
    },
  };
}
