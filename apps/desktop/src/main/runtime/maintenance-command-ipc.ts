/**
 * The desktop shell's route over the maintenance verbs, and the small owner
 * that binds them to this process.
 *
 * Why the route exists beside the shared verbs
 *   The shared verbs already refuse a stale connection, a busy conversation, a
 *   waiting approval and an undeclared command. What they cannot know is which
 *   pane asked: every tab of one window arrives over the same `event.sender`, so
 *   a request naming only an agent and a conversation cannot be attributed to
 *   the pane the reader is looking at. This route is that attribution. The
 *   request must present the claim the pane's own bind issued, and the target it
 *   names must be the pair that claim was verified for. A request from another
 *   agent or another conversation is refused before the shared verbs run.
 *
 * Why the owner is here rather than in a fourth module
 *   The three ports the shared verbs need are small and all live in this
 *   process: the command dispatcher, the trusted home-and-generation pair, and
 *   the connection-scoped readings (the runtime's advertised command ids and the
 *   conversation's busy and approval facts). Keeping the port assembly beside
 *   the route means a menu action and a renderer request reach one object; the
 *   shell's composition root supplies the four readers and the native dialog.
 *
 * Why the declaration arrives as a function
 *   The runtime's `supported_commands` list belongs to the connection that sent
 *   it. The store projects one reading per agent and revokes it with the link
 *   that stated it, so the shell passes that reading in; this module never
 *   parses a device frame and never treats a missing list as an empty one. A
 *   `null` or a throw is "not stated", which the shared module refuses with a
 *   visible reason instead of sending on a guess.
 *
 * Why a recompile asks a person here
 *   The shared verb's `confirm` flag is an API precondition, not an agreement:
 *   a renderer can send `true` on any channel. The native dialog is the host's
 *   fact, so this route asks it before the shared verb is called. A build with
 *   no dialog refuses the recompile with a visible sentence and sends nothing;
 *   a cancel is the same refusal. The dialog's request carries the exact target
 *   the confirmation is about, so the sentence a person reads names the same
 *   binding the recompile will use.
 *
 * Why every outcome is re-checked against the claim
 *   A command may outlive the pane that asked for it: the reader switches
 *   conversation, the tab re-binds, the window reloads. The effect still
 *   happened, so the answer cannot pretend nothing was sent; it reports
 *   `STALE_TARGET` with `sent: true`, which tells the surface to re-read rather
 *   than to confirm the result against the pane now on screen. A refusal that
 *   never left this process needs no such guard and is returned as it is.
 *
 * What this module deliberately does not do
 *   It owns no socket, store or timer, and it reads no transcript. Doctor's
 *   answer is the injected turn the conversation stream already draws; this
 *   route never fabricates a diagnosis summary or a receipt message. Reflect's
 *   output is carried verbatim and never parsed into a verdict. A recompile's
 *   completed receipt is the only fact that may clear a "waiting for recompile"
 *   marker, and the shared module states that rule.
 */

import {
  createMaintenanceCommandActions,
  type AgentCommandInvoker,
  type AgentConnection,
  type MaintenanceCommandActions,
  type MaintenanceCommandId,
  type MaintenanceConversationState,
  type MaintenanceRecompileOutcome,
  type MaintenanceScope,
  type MaintenanceSlashCommand,
  type MaintenanceSlashOutcome,
  type MaintenanceTarget,
} from "@haruyuki/core";

import type { PaneBindingRegistry, SenderLedger } from "./conversation.js";

/**
 * The channel the renderer's maintenance commands travel on.
 *
 * Read from this module rather than spelled by the renderer, so the handler and
 * the caller cannot drift. The composition root adds it to the bridge's channel
 * allowlist; the preload refuses a name it cannot find.
 */
export const MAINTENANCE_COMMAND_CHANNEL = "bridge:control.maintenance.command";

/**
 * The refusal for a request this route could not decode.
 *
 * Not one of the shared failure codes: those say what the engine or a target
 * fence decided, and a malformed request never reached either. A page that sees
 * this code has a caller bug, not a state to recover from.
 */
export const MAINTENANCE_COMMAND_BAD_REQUEST = "MAINTENANCE_COMMAND_BAD_REQUEST" as const;

/**
 * The refusal for a request the sender ledger does not know.
 *
 * Its own code rather than a bad request because the request decoded fine: what
 * is missing is the identity behind it, and the recovery is to bind the pane
 * again rather than to look for a caller bug.
 */
export const MAINTENANCE_COMMAND_PANE_REFUSED = "MAINTENANCE_COMMAND_PANE_REFUSED" as const;

/**
 * The refusal for a target the presented claim does not own.
 *
 * Also its own code: the claim is real and it names another pair. The recovery
 * is to act on the conversation the pane actually shows.
 */
export const MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED =
  "MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED" as const;

/**
 * The refusal for a recompile no person confirmed.
 *
 * Its own code because the shared verb was never called: this is the host's
 * answer that no native confirmation surface exists, or that the reader
 * cancelled the one it showed. Nothing was sent.
 */
export const MAINTENANCE_COMMAND_UNCONFIRMED = "MAINTENANCE_COMMAND_UNCONFIRMED" as const;

/** The refusal for an answer that outlived the claim that asked for it. */
export const MAINTENANCE_COMMAND_STALE_CLAIM = "STALE_TARGET" as const;

/** One route-level refusal code. */
export type MaintenanceRouteRefusalCode =
  | typeof MAINTENANCE_COMMAND_BAD_REQUEST
  | typeof MAINTENANCE_COMMAND_PANE_REFUSED
  | typeof MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED
  | typeof MAINTENANCE_COMMAND_UNCONFIRMED
  | typeof MAINTENANCE_COMMAND_STALE_CLAIM;

/** A request this route refused before the shared verbs answered. */
export interface MaintenanceRouteRefusal {
  readonly ok: false;
  readonly code: MaintenanceRouteRefusalCode;
  /** English ASCII detail for a receipt or a log; never translated here. */
  readonly detail: string;
  /** The command the request named, when it decoded that far. */
  readonly commandId: MaintenanceCommandId | null;
  /** Whether a request left this process before the refusal. */
  readonly sent: boolean;
}

/** One answer the route carries back: the shared outcome, or its own refusal. */
export type MaintenanceRouteReply =
  | {
      readonly ok: true;
      readonly outcome: MaintenanceSlashOutcome | MaintenanceRecompileOutcome;
    }
  | MaintenanceRouteRefusal;

/**
 * What the owner needs from the process that owns it.
 *
 * Every reading is a function, not a value: the connection, the advertisement
 * and the conversation facts are read again at each fence, so a reload, a
 * reconnect or a moved conversation is observed rather than cached.
 */
export interface DesktopMaintenanceCommandDeps {
  /** The live command dispatcher the rest of the shell already sends on. */
  readonly invoke: AgentCommandInvoker;
  /** The trusted connection the window is serving; a throw means "not current". */
  readonly connection: () => AgentConnection;
  /**
   * The runtime's advertised remote command ids for one agent, or `null`.
   *
   * Supplied by the composition root from the connection-scoped device
   * advertisement — the reload contact's own `commandsOf` — together with the
   * `view.supportedCommands` subscription that repaints a surface when the
   * advertisement moves. The list is the engine's raw ids, in its order and its
   * own spelling; this module matches the ids it names exactly and never
   * normalizes a case or an alias.
   */
  readonly commandsOf: (agentId: string) => readonly string[] | null;
  /**
   * The busy and waiting-approval facts for one conversation, or `null`.
   *
   * A turn writing in one conversation is not a fact about its sibling, so the
   * reader is asked for the pair the command names.
   */
  readonly conversation: (
    agentId: string,
    conversationId: string,
  ) => MaintenanceConversationState | null;
  /** Optional diagnostic sink; never receives the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The verbs this process reaches, as the route calls them. */
export interface DesktopMaintenanceCommands {
  /** Run one advertised remote slash command. */
  runSlash(
    target: MaintenanceTarget,
    commandId: MaintenanceSlashCommand,
    args?: string,
  ): Promise<MaintenanceSlashOutcome>;
  /** Recompile one conversation; the caller has already obtained consent. */
  recompile(target: MaintenanceTarget): Promise<MaintenanceRecompileOutcome>;
  /** The command in flight for one pair, or `null` when none is. */
  pending(scope: MaintenanceScope): MaintenanceCommandId | null;
}

/** What the host's native confirmation is asked to approve. */
export interface MaintenanceConfirmRequest {
  /** A recompile clears the cache and may cost another model call. */
  readonly kind: "recompile";
  /** The agent whose conversation would be recompiled. */
  readonly agentId: string;
  /** The conversation that would be recompiled. */
  readonly conversationId: string;
  /** The engine home token, as the host published it. */
  readonly home: string;
  /** The connection generation the command would run under. */
  readonly generation: number;
}

/** The host's native confirmation; resolves `false` when the reader cancels. */
export type MaintenanceNativeConfirm = (request: MaintenanceConfirmRequest) => Promise<boolean>;

/** The slice of `ipcMain` this route needs. */
export interface MaintenanceCommandIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** What the route needs from the process that owns it. */
export interface MaintenanceCommandIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MaintenanceCommandIpcMain;
  /** The verbs this process reaches. */
  readonly commands: DesktopMaintenanceCommands;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: Pick<PaneBindingRegistry, "resolve">;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: Pick<SenderLedger, "keyOf" | "generationOf">;
  /**
   * The host's native recompile confirmation.
   *
   * Absent means this build cannot ask a person, and a recompile is refused with
   * a visible sentence instead of being sent without consent.
   */
  readonly confirm?: MaintenanceNativeConfirm;
  /** Override the channel name; defaults to the module's own. */
  readonly channel?: string;
  /** Diagnostic sink; never receives a request body or the engine's text. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** Longest agent id, conversation id or claim this route accepts. */
const MAX_ID = 512;

/** Longest argument text a slash command carries. */
const MAX_ARGS = 4096;

/**
 * A decoded request: one verb and the target it names.
 *
 * A union rather than one loose shape, so the answering switch cannot reach a
 * verb without its target: the compiler, not a default, keeps a missing half
 * from becoming an empty one.
 */
type DecodedRequest =
  | {
      readonly verb: "runSlash";
      readonly target: MaintenanceTarget;
      readonly commandId: MaintenanceSlashCommand;
      readonly args: string | null;
    }
  | { readonly verb: "recompile"; readonly target: MaintenanceTarget };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a bounded non-blank string */
function idOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_ID ? null : trimmed;
}

/**
 * The target a request names, or `null` when any quarter is unusable.
 *
 * The generation is a positive safe integer: an activation is counted from
 * one, and a zero, a fraction or a string is a caller bug this route refuses
 * rather than rounds. The home token travels as the opaque string the runtime
 * published; this route never parses it into a path.
 *
 * @param value the request's `target` field
 * @returns the target, or `null`
 */
function targetOf(value: unknown): MaintenanceTarget | null {
  if (!isRecord(value)) return null;

  const agentId = idOf(value["agentId"]);
  const conversationId = idOf(value["conversationId"]);
  const scope = value["scope"];
  const generation = isRecord(scope) ? scope["generation"] : null;
  const home = isRecord(scope) ? idOf(scope["home"]) : null;

  if (
    agentId === null ||
    conversationId === null ||
    home === null ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    return null;
  }

  return { agentId, conversationId, scope: { home, generation } };
}

/** @param value any value @returns whether it names one of this module's slash verbs */
function isSlashCommand(value: unknown): value is MaintenanceSlashCommand {
  return value === "doctor" || value === "reflect" || value === "init";
}

/**
 * Decode the verb and the fields that verb needs.
 *
 * The claim is read separately: it is what attributes the request, and a request
 * without one never reaches this function's answer.
 *
 * @param value the request, unvalidated
 * @returns the decoded request, or why it could not be used
 */
function decodeRequest(value: unknown): DecodedRequest | MaintenanceRouteRefusal {
  if (!isRecord(value)) return badRequest("the request is not an object", null);

  const verb = value["verb"];
  const target = targetOf(value["target"]);

  if (verb === "runSlash") {
    const commandId = value["commandId"];

    if (!isSlashCommand(commandId)) {
      return badRequest("the request names no maintenance slash command", null);
    }

    if (target === null) {
      return badRequest(
        "the request needs an agent, a conversation and the connection they were read under",
        commandId,
      );
    }

    const rawArgs = value["args"];

    if (rawArgs !== undefined && typeof rawArgs !== "string") {
      return badRequest("the command's arguments are not text", commandId);
    }

    if (typeof rawArgs === "string" && rawArgs.length > MAX_ARGS) {
      return badRequest("the command's arguments are longer than this route carries", commandId);
    }

    return { verb, target, commandId, args: rawArgs ?? null };
  }

  if (verb === "recompile") {
    return target === null
      ? badRequest(
          "the request needs an agent, a conversation and the connection they were read under",
          "recompile",
        )
      : { verb, target };
  }

  return badRequest("the request names no known maintenance verb", null);
}

/** One bad-request refusal, before any port is touched. */
function badRequest(
  detail: string,
  commandId: MaintenanceCommandId | null,
): MaintenanceRouteRefusal {
  return {
    ok: false,
    code: MAINTENANCE_COMMAND_BAD_REQUEST,
    detail,
    commandId,
    sent: false,
  };
}

/** One pane refusal, before any port is touched. */
function paneRefused(detail: string): MaintenanceRouteRefusal {
  return {
    ok: false,
    code: MAINTENANCE_COMMAND_PANE_REFUSED,
    detail,
    commandId: null,
    sent: false,
  };
}

/** One target refusal, before any port is touched. */
function targetRefused(detail: string, commandId: MaintenanceCommandId): MaintenanceRouteRefusal {
  return {
    ok: false,
    code: MAINTENANCE_COMMAND_TARGET_NOT_CLAIMED,
    detail,
    commandId,
    sent: false,
  };
}

/** One unconfirmed refusal: the shared verb was never called. */
function unconfirmed(detail: string): MaintenanceRouteRefusal {
  return {
    ok: false,
    code: MAINTENANCE_COMMAND_UNCONFIRMED,
    detail,
    commandId: "recompile",
    sent: false,
  };
}

/** One stale-claim refusal: the answer exists but belongs to a previous pane. */
function staleClaim(detail: string, commandId: MaintenanceCommandId): MaintenanceRouteRefusal {
  return {
    ok: false,
    code: MAINTENANCE_COMMAND_STALE_CLAIM,
    detail,
    commandId,
    sent: true,
  };
}

/**
 * Whether a shared outcome may have left this process.
 *
 * A completed or unknown outcome always has; a refusal only when the shared
 * module says a request travelled before the engine declined it. The distinction
 * decides whether a lost claim turns the answer into a stale one.
 *
 * @param outcome the shared answer
 * @returns whether anything was sent
 */
function wasSent(outcome: MaintenanceSlashOutcome | MaintenanceRecompileOutcome): boolean {
  return outcome.state !== "refused" || outcome.sent;
}

/**
 * Build the owner over the four readers.
 *
 * The shared module treats a throwing getter as "cannot prove", so the readers
 * are handed through unchanged: a shell that cannot read the live connection
 * gets a visible refusal rather than a fabricated one.
 *
 * @param deps the dispatcher, the connection, the advertisement and the guard
 * @returns the verbs this process reaches
 */
export function createDesktopMaintenanceCommands(
  deps: DesktopMaintenanceCommandDeps,
): DesktopMaintenanceCommands {
  const actions: MaintenanceCommandActions = createMaintenanceCommandActions({
    invoke: deps.invoke,
    connection: deps.connection,
    supportedCommands: deps.commandsOf,
    conversation: deps.conversation,
  });

  const report = deps.log ?? ((): void => undefined);

  return {
    async runSlash(target, commandId, args) {
      const outcome = await actions.runSlash(target, commandId, args);

      if (outcome.state !== "completed") {
        report("maintenance.command.declined", {
          commandId,
          state: outcome.state,
          code: outcome.code,
        });
      }

      return outcome;
    },

    async recompile(target) {
      const outcome = await actions.recompile(target, { confirm: true });

      if (outcome.state !== "completed") {
        report("maintenance.command.declined", {
          commandId: "recompile",
          state: outcome.state,
          ...(outcome.state === "refused" ? { code: outcome.code } : {}),
        });
      }

      return outcome;
    },

    pending(scope) {
      return actions.pending(scope);
    },
  };
}

/**
 * Register the renderer route, and return the unregister.
 *
 * @param deps the `ipcMain` pair, the verbs, the claim registry and the ledger
 * @returns the function that removes the handler
 */
export function registerMaintenanceCommandIpc(deps: MaintenanceCommandIpcDeps): () => void {
  const channel = deps.channel ?? MAINTENANCE_COMMAND_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, raw): Promise<unknown> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("maintenance.command.sender-refused");

      return paneRefused("the request did not come from a window this process tracks");
    }

    if (!isRecord(raw)) return badRequest("the request is not an object", null);

    const claim = idOf(raw["claim"]);

    if (claim === null) {
      log("maintenance.command.claim-missing");

      return paneRefused("the request presents no pane claim");
    }

    const generation = deps.ledger.generationOf(sender);
    const pane = deps.bindings.resolve(senderKey, generation, claim);

    if (pane === null) {
      log("maintenance.command.claim-refused");

      return paneRefused("the pane claim is not current in this window");
    }

    const decoded = decodeRequest(raw);

    if ("ok" in decoded) {
      log("maintenance.command.bad-request", { detail: decoded.detail });

      return decoded;
    }

    const commandId: MaintenanceCommandId =
      decoded.verb === "recompile" ? "recompile" : decoded.commandId;

    // The claim verified a pair. A request for another agent or another
    // conversation is not a malformed request: the reader may have switched, and
    // acting on the pair this window no longer shows is the one mistake this
    // route exists to prevent.
    if (decoded.target.agentId !== pane.agentId) {
      log("maintenance.command.target-not-claimed", { commandId, field: "agent" });

      return targetRefused("the claim belongs to another agent", commandId);
    }

    if (decoded.target.conversationId !== pane.conversationId) {
      log("maintenance.command.target-not-claimed", { commandId, field: "conversation" });

      return targetRefused("the claim belongs to another conversation", commandId);
    }

    try {
      let outcome: MaintenanceSlashOutcome | MaintenanceRecompileOutcome;

      if (decoded.verb === "recompile") {
        if (deps.confirm === undefined) {
          log("maintenance.command.confirm-unwired");

          return unconfirmed(
            "this shell has no native confirmation, so the recompile was not started.",
          );
        }

        let accepted: boolean;

        try {
          accepted = await deps.confirm({
            kind: "recompile",
            agentId: decoded.target.agentId,
            conversationId: decoded.target.conversationId,
            home: decoded.target.scope.home,
            generation: decoded.target.scope.generation,
          });
        } catch {
          log("maintenance.command.confirm-failed", { commandId });

          return unconfirmed("the native confirmation could not be shown, so nothing was sent.");
        }

        if (!accepted) {
          log("maintenance.command.confirm-cancelled", { commandId });

          return unconfirmed("the reader cancelled before the recompile was sent.");
        }

        outcome = await deps.commands.recompile(decoded.target);
      } else {
        outcome = await deps.commands.runSlash(
          decoded.target,
          decoded.commandId,
          decoded.args ?? undefined,
        );
      }

      // The command may have outlived the claim that asked for it. Its effect is
      // still the shared answer, but the surface must re-read rather than
      // confirm it against the pane now on screen.
      if (wasSent(outcome)) {
        const held = deps.bindings.resolve(senderKey, generation, claim);

        if (
          held === null ||
          held.agentId !== pane.agentId ||
          held.conversationId !== pane.conversationId
        ) {
          log("maintenance.command.claim-lost", { commandId });

          return staleClaim("the pane claim ended before the command answered", commandId);
        }
      }

      return { ok: true, outcome };
    } catch {
      // No request body and no thrown text is put in the log; the verb is enough
      // to locate the failing call. The shared module answers rather than throws,
      // so this arm is the route's own last line.
      log("maintenance.command.failed", { commandId });

      return {
        ok: false,
        code: MAINTENANCE_COMMAND_BAD_REQUEST,
        detail: "the maintenance command failed before it could answer",
        commandId,
        sent: false,
      };
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
