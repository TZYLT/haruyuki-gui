/**
 * The maintenance verbs a command surface runs: doctor, reflect, init and
 * recompile.
 *
 * Why these verbs live in the core
 *   Both shells offer the same four tasks, and each is a fact about the engine
 *   rather than about the process asking: which remote command id dispatches a
 *   diagnosis, what a launch answer actually proves about a reflection, and
 *   which conversation a recompile applies to. A copy in each shell would answer
 *   "did it run" twice and disagree the first time one of them was edited.
 *
 * Why the gates are the caller's, not the listener's
 *   The engine's command dispatcher runs a remote command without asking whether
 *   the conversation is busy or whether a person still owes an approval. The
 *   interactive client gates both before it submits; a remote client must do the
 *   same, because nothing on the listener side will. This module therefore
 *   refuses before a byte moves when the conversation is writing, when an
 *   approval is still waiting, or when either fact cannot be read. A guard that
 *   cannot prove the conversation idle is not a guard.
 *
 * What a receipt proves, per command
 *   The wire this module uses is request-correlated: the engine answers the
 *   request with its own id, and the command layer only hands back an answer
 *   that settled that id. But "the request was answered" is not one thing.
 *
 *   - `doctor` builds a diagnosis prompt and feeds it into the conversation as a
 *     normal user turn; the engine answers after handling that turn. A turn a
 *     person stopped also ends in this receipt, so it never proves the diagnosis
 *     completed: the conversation stream is the only evidence, and this module
 *     does not read it.
 *   - `reflect` returns as soon as the handler has tried to launch a reflection
 *     pass. Its answer text is the engine's own sentence, and the engine reports
 *     several refusals (memory filesystem disabled, a pass already running,
 *     backing off after a failure, a configuration problem, a failed fork) as a
 *     successful command answer carrying that sentence. This module never turns
 *     that text into a verdict: it reports the receipt and the engine's words
 *     verbatim. Whether a reflection run is actually in progress is a fact of the
 *     automation surface, not of this receipt, and is not inferred here.
 *   - `init` has the engine initialize this agent's memory: the command injects
 *     an initialization message as a normal user turn and runs it, then answers
 *     with its own sentence. A completed receipt therefore proves the engine
 *     answered that command, not that a store was rebuilt; the sentence is shown
 *     verbatim, and no progress text is composed while the turn runs.
 *   - `recompile` answers with the engine's own result value. A completed receipt
 *     is the only fact that may clear a "registered, waiting for recompile"
 *     marker; an unknown or refused outcome must leave that marker exactly as it
 *     was. Nothing here optimistically records a pending recompile before the
 *     answer arrives, and {@link mayClearPendingRecompile} states the rule as a
 *     function so a surface does not have to re-derive it.
 *
 * Why an unknown outcome is not a failure
 *   A timeout, a link that closed in flight, an answer that decodes into nothing
 *   attributable, and a cancelled wait all mean one thing: this side cannot say
 *   whether the command took effect. Reporting them as completed would claim an
 *   effect nothing measured; reporting them as refused would invite a retry that
 *   could run the command twice. Unknown keeps the input and stops.
 *
 * Scope is read, never cached
 *   A target carries the agent, the conversation, and the engine home plus
 *   connection generation the page captured. Ids are plain strings, so the same
 *   pair names another record in another home; a generation moves when the engine
 *   child restarts. Every run re-reads the live link before the send and again
 *   after the answer.
 *
 * One command per target, no retry
 *   At most one of these four verbs may be in flight for one conversation. A
 *   second press is refused rather than queued: the engine has one busy state per
 *   conversation, and guessing which request a later answer belongs to is the
 *   attribution this module refuses to make. Nothing here retries or starts its
 *   own timer; the channel owns the request budget.
 *
 * What this module does not do
 *   It owns no socket, store or timer, and it does not read the transcript, the
 *   automation card or the pending-prefix report. Those are separate readings
 *   with their own owners; this module stops at the receipt.
 */

import type { CommandCall, CommandReply } from "../command/types.js";
import type { CapabilityName } from "../engine/client/capability-names.js";
import type { AgentCommandInvoker, AgentConnection } from "./agent-command-actions.js";

/**
 * The capability that runs a remote slash command.
 *
 * Named, not spelled as a frame id: the protocol table owns the mapping, and a
 * module that reads an answer must not learn wire names on its own.
 */
const SLASH_EXEC: CapabilityName = "slash.exec";

/** The capability that applies a conversation's registered changes. */
const CONVERSATION_RECOMPILE: CapabilityName = "conversation.recompile";

/**
 * The advertised remote command ids this module dispatches.
 *
 * Not the retained aliases: an engine that still accepts an older spelling is
 * not an engine that advertises it.
 */
export const MAINTENANCE_SLASH_COMMANDS = ["doctor", "reflect", "init"] as const;

/** One remote slash command this module dispatches. */
export type MaintenanceSlashCommand = (typeof MAINTENANCE_SLASH_COMMANDS)[number];

/** Every command this module runs. */
export type MaintenanceCommandId = MaintenanceSlashCommand | "recompile";

/**
 * The agent and conversation one command is scoped to.
 *
 * The conversation id alone is not enough, because every agent owns an implicit
 * conversation called `default`.
 */
export interface MaintenanceScope {
  /** The engine's id for the agent whose runtime runs the command. */
  readonly agentId: string;
  /** The engine's conversation id the page is showing. */
  readonly conversationId: string;
}

/** The pair plus the connection it was read under. */
export interface MaintenanceTarget extends MaintenanceScope {
  /** The engine home and connection generation the pair was captured from. */
  readonly scope: AgentConnection;
}

/**
 * The two conversation facts the guard needs, per conversation rather than per
 * device: an approval answered in one conversation must not block another.
 */
export interface MaintenanceConversationState {
  /** Whether the conversation is writing a turn right now. */
  readonly streaming: boolean;
  /** How many approvals are still waiting on a decision for this conversation. */
  readonly pendingApprovals: number;
}

/**
 * What a shell injects.
 *
 * `supportedCommands` is the runtime's `supported_commands` advertisement for
 * one agent, read from the device frame it arrived on; `null` means no usable
 * advertisement, which is not the same as an empty list. A throwing getter is
 * read as "cannot prove", never as an answer.
 */
export interface MaintenanceCommandPort {
  /** The host's command path, in the shape the other conversation verbs take. */
  readonly invoke: AgentCommandInvoker;
  /** The live connection, read at each fence; a throw means "not current". */
  readonly connection: () => AgentConnection;
  /** The runtime's advertised remote command ids for one agent, or `null`. */
  readonly supportedCommands: (agentId: string) => readonly string[] | null;
  /** The guard facts for one conversation, or `null` when unreadable. */
  readonly conversation: (
    agentId: string,
    conversationId: string,
  ) => MaintenanceConversationState | null;
}

/**
 * Every way a maintenance command can end without a completed receipt.
 *
 * The code is the branch key. `refused` and `unknown` share the set, and the
 * state says which happened: refused claimed no effect, unknown cannot be known
 * and must not be re-sent automatically.
 */
export const MAINTENANCE_FAILURE_CODES = [
  "INVALID_TARGET",
  "UNSUPPORTED_COMMAND",
  "STALE_CONNECTION",
  "DECLARATION_UNREADABLE",
  "UNDECLARED",
  "GUARD_UNREADABLE",
  "BUSY",
  "APPROVAL_PENDING",
  "ALREADY_IN_FLIGHT",
  "UNCONFIRMED",
  "CAPABILITY_UNAVAILABLE",
  "REQUEST_REFUSED",
  "CHANNEL_UNAVAILABLE",
  "ENGINE_REFUSED",
  "NO_RECEIPT",
  "MALFORMED_RESPONSE",
  "RECONNECTED",
  "SEND_THREW",
] as const;

/** One failure code from {@link MAINTENANCE_FAILURE_CODES}. */
export type MaintenanceFailureCode = (typeof MAINTENANCE_FAILURE_CODES)[number];

/** The engine answered this request successfully. */
export interface MaintenanceSlashCompleted {
  readonly state: "completed";
  readonly commandId: MaintenanceSlashCommand;
  /**
   * The engine's result text, verbatim.
   *
   * Empty for `doctor`, whose answer is the injected turn in the conversation
   * stream. For `reflect` it may describe a refusal: it is displayed as the
   * engine stated it and never parsed into a verdict.
   */
  readonly output: string;
  /** The evidence: the engine answered this exact request, nothing more. */
  readonly settlement: "command-receipt";
}

/** The engine answered a recompile request successfully. */
export interface MaintenanceRecompileCompleted {
  readonly state: "completed";
  readonly commandId: "recompile";
  /** The conversation that was recompiled, as the request named it. */
  readonly conversationId: string;
  /** The engine's own recompile result, or `null` when it stated none. */
  readonly result: string | null;
  /** The evidence: the engine answered this exact request, nothing more. */
  readonly settlement: "command-receipt";
}

/** The request was refused; the effect was not claimed. */
export interface MaintenanceRefused {
  readonly state: "refused";
  readonly code: MaintenanceFailureCode;
  /** English ASCII detail for a log or a diagnostic; never translated. */
  readonly detail: string;
  readonly commandId: MaintenanceCommandId;
  /** Whether a request left this process before the refusal. */
  readonly sent: boolean;
  /** The engine's own words, untrusted and never a branch key. */
  readonly engineText?: string;
}

/** The request may have been delivered and no attributable answer came back. */
export interface MaintenanceUnknown {
  readonly state: "unknown";
  readonly code: MaintenanceFailureCode;
  readonly detail: string;
  readonly commandId: MaintenanceCommandId;
  /** A request left this process, so nothing below may say it did not. */
  readonly sent: true;
  /** The engine's own words, when something readable arrived. */
  readonly engineText?: string;
}

/** One slash command's outcome: settled, refused, or unknown. */
export type MaintenanceSlashOutcome =
  MaintenanceSlashCompleted | MaintenanceRefused | MaintenanceUnknown;

/** One recompile's outcome: settled, refused, or unknown. */
export type MaintenanceRecompileOutcome =
  MaintenanceRecompileCompleted | MaintenanceRefused | MaintenanceUnknown;

/** What the caller must state before a recompile may be sent. */
export interface MaintenanceRecompileOptions {
  /**
   * The caller's explicit confirmation after showing the cache and cost warning.
   *
   * Only the literal `true` licenses a send; an absent or false value is refused
   * before a request is built.
   */
  readonly confirm: boolean;
}

/** The handle a command surface calls. */
export interface MaintenanceCommandActions {
  /**
   * Run one declared remote slash command.
   *
   * @param target the pair and the connection the page captured
   * @param commandId the advertised remote command id
   * @param args the argument text after the command word, or absent
   * @returns the receipt, a refusal, or the unknown arm
   */
  runSlash(
    target: MaintenanceTarget,
    commandId: MaintenanceSlashCommand,
    args?: string,
  ): Promise<MaintenanceSlashOutcome>;

  /**
   * Recompile one conversation so its registered changes take effect.
   *
   * @param target the pair and the connection the page captured
   * @param options the caller's explicit confirmation
   * @returns the receipt, a refusal, or the unknown arm
   */
  recompile(
    target: MaintenanceTarget,
    options: MaintenanceRecompileOptions,
  ): Promise<MaintenanceRecompileOutcome>;

  /**
   * The command in flight for one pair, or `null` when none is.
   *
   * @param scope the agent and conversation to ask about
   * @returns the id of the command still being waited for
   */
  pending(scope: MaintenanceScope): MaintenanceCommandId | null;
}

/**
 * Whether one recompile outcome may clear a "waiting for recompile" marker.
 *
 * Only the engine's completed answer is a fact. Pressing the command is not one,
 * and an unknown outcome means the recompile may or may not have run, so the
 * marker stays as it was until a fact replaces it.
 *
 * @param outcome what {@link MaintenanceCommandActions.recompile} returned
 * @returns whether the marker may be cleared on this evidence
 */
export function mayClearPendingRecompile(outcome: MaintenanceRecompileOutcome): boolean {
  return outcome.state === "completed";
}

/** One in-flight request, held only for single flight and stale-flight cleanup. */
interface Flight {
  readonly commandId: MaintenanceCommandId;
  readonly connection: AgentConnection;
}

/** A declaration reading: the id is advertised, it is not, or unreadable. */
type DeclarationReading =
  { readonly kind: "declared" } | { readonly kind: "undeclared" } | { readonly kind: "unreadable" };

/** The guard reading this module acts on. */
type GuardReading =
  | { readonly kind: "idle" }
  | { readonly kind: "busy" }
  | { readonly kind: "approvals" }
  | { readonly kind: "unreadable" };

/** The connection fence's answer: the live link, or the refusal that stopped the run. */
type LiveReading =
  | { readonly kind: "live"; readonly connection: AgentConnection }
  | { readonly kind: "refused"; readonly refusal: MaintenanceRefused };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** The target key single flight and pending lookups share. */
function keyOf(agentId: string, conversationId: string): string {
  return `${agentId}\u0000${conversationId}`;
}

/** Whether a value is one of the slash command ids this module names. */
function isSlashCommand(value: unknown): value is MaintenanceSlashCommand {
  return value === "doctor" || value === "reflect" || value === "init";
}

/** One refusal value. */
function refused(
  code: MaintenanceFailureCode,
  detail: string,
  commandId: MaintenanceCommandId,
  extra: { readonly sent?: boolean; readonly engineText?: string } = {},
): MaintenanceRefused {
  return {
    state: "refused",
    code,
    detail,
    commandId,
    sent: extra.sent === true,
    ...(extra.engineText === undefined ? {} : { engineText: extra.engineText }),
  };
}

/** One unknown value. */
function unknownOutcome(
  code: MaintenanceFailureCode,
  detail: string,
  commandId: MaintenanceCommandId,
  extra: { readonly engineText?: string } = {},
): MaintenanceUnknown {
  return {
    state: "unknown",
    code,
    detail,
    commandId,
    sent: true,
    ...(extra.engineText === undefined ? {} : { engineText: extra.engineText }),
  };
}

/** Read the live connection; a throw or a malformed value is unreadable. */
function readConnection(port: MaintenanceCommandPort): AgentConnection | null {
  let live: unknown;

  try {
    live = port.connection();
  } catch {
    return null;
  }

  if (!isRecord(live)) return null;

  const home = live["home"];
  const generation = live["generation"];

  if (!isText(home) || !isGeneration(generation)) return null;

  return { home, generation };
}

/** Whether two connection values name the same engine link. */
function sameConnection(left: AgentConnection, right: AgentConnection): boolean {
  return left.home === right.home && left.generation === right.generation;
}

/**
 * Read whether the runtime advertises one remote command id for one agent.
 *
 * A missing or mixed list is not an advertisement: a command must never be sent
 * on "the runtime did not say this time", and a mixed list is refused whole
 * rather than having its strings picked out.
 */
function readDeclaration(
  port: MaintenanceCommandPort,
  agentId: string,
  commandId: MaintenanceSlashCommand,
): DeclarationReading {
  let raw: unknown;

  try {
    raw = port.supportedCommands(agentId);
  } catch {
    return { kind: "unreadable" };
  }

  if (raw === null || !Array.isArray(raw)) return { kind: "unreadable" };

  const commands: string[] = [];

  for (const entry of raw) {
    if (typeof entry !== "string") return { kind: "unreadable" };
    commands.push(entry);
  }

  return commands.includes(commandId) ? { kind: "declared" } : { kind: "undeclared" };
}

/** Read the busy and approval facts for one pair, refusing anything unproven. */
function readGuard(
  port: MaintenanceCommandPort,
  agentId: string,
  conversationId: string,
): GuardReading {
  let facts: unknown;

  try {
    facts = port.conversation(agentId, conversationId);
  } catch {
    return { kind: "unreadable" };
  }

  if (!isRecord(facts)) return { kind: "unreadable" };

  const streaming = facts["streaming"];
  const pendingApprovals = facts["pendingApprovals"];

  if (typeof streaming !== "boolean") return { kind: "unreadable" };
  if (
    typeof pendingApprovals !== "number" ||
    !Number.isInteger(pendingApprovals) ||
    pendingApprovals < 0
  ) {
    return { kind: "unreadable" };
  }

  if (streaming) return { kind: "busy" };
  if (pendingApprovals > 0) return { kind: "approvals" };

  return { kind: "idle" };
}

/** The sentence a guard refusal carries. */
function guardDetail(guard: GuardReading): string {
  if (guard.kind === "busy") {
    return "the conversation is writing right now, so a maintenance command would run behind a turn nobody stopped.";
  }

  if (guard.kind === "approvals") {
    return "an approval is still waiting on a decision, and a maintenance command must not run across it.";
  }

  return "the conversation's busy and approval facts could not be read, so the guard cannot prove it idle.";
}

/** The engine's own words from a refused reply, when it stated any. */
function engineTextOf(reply: Extract<CommandReply, { ok: false }>): string | null {
  return isText(reply.engineText) ? reply.engineText : null;
}

/**
 * Classify one failing reply as a refusal or an unknown outcome.
 *
 * `REJECTED` is the engine answering and saying no: that is a refusal. A missing
 * capability is a refusal no retry changes. A closed or absent channel, a
 * dropped write, a timeout, an undecodable frame and the command layer's own
 * "the call was built wrong" arm all mean nobody settled the question, so they
 * are unknown: the request may have landed.
 *
 * @param reply the failing reply
 * @param commandId the command the caller asked for
 * @returns the refusal or the unknown arm
 */
function failureOf(
  reply: Extract<CommandReply, { ok: false }>,
  commandId: MaintenanceCommandId,
): MaintenanceRefused | MaintenanceUnknown {
  const engineText = engineTextOf(reply);
  const withText = engineText === null ? {} : { engineText };

  if (reply.code === "REJECTED") {
    return refused(
      "ENGINE_REFUSED",
      isText(reply.detail) ? reply.detail : "the engine answered this request with a refusal.",
      commandId,
      { sent: true, ...withText },
    );
  }

  if (
    reply.code === "UNKNOWN_COMMAND" ||
    reply.code === "COMMAND_UNKNOWN_CAPABILITY" ||
    reply.code === "COMMAND_CAPABILITY_UNAVAILABLE"
  ) {
    return refused(
      "CAPABILITY_UNAVAILABLE",
      "this engine build does not offer the capability this command needs.",
      commandId,
      { sent: false, ...withText },
    );
  }

  if (reply.code === "AUTH_FAILED" || reply.code === "COMMAND_CHANNEL_UNAVAILABLE") {
    return refused(
      "CHANNEL_UNAVAILABLE",
      "there is no live channel to send this command on.",
      commandId,
      { sent: false, ...withText },
    );
  }

  if (reply.code === "COMMAND_SCOPE_REQUIRED" || reply.code === "COMMAND_BAD_PAYLOAD") {
    return refused(
      "REQUEST_REFUSED",
      "this side could not build a request the command layer accepts.",
      commandId,
      { sent: false, ...withText },
    );
  }

  if (reply.code === "MALFORMED_RESPONSE") {
    return unknownOutcome(
      "MALFORMED_RESPONSE",
      isText(reply.detail)
        ? reply.detail
        : "the engine's answer could not be decoded, so it proves nothing about this request.",
      commandId,
      withText,
    );
  }

  return unknownOutcome(
    "NO_RECEIPT",
    isText(reply.detail)
      ? reply.detail
      : "the request was sent but no attributable answer arrived.",
    commandId,
    withText,
  );
}

/** The text field of an answered payload, when it is displayable. */
function textFieldOf(data: unknown, field: string): string | null {
  if (!isRecord(data)) return null;

  const value = data[field];

  return typeof value === "string" ? value : null;
}

/**
 * Classify one answered slash command reply.
 *
 * A non-answered completion is not a receipt, and an answer with no string
 * result text is not the dispatcher's shape; both are unknown, never completed.
 */
function settleSlash(
  reply: Extract<CommandReply, { ok: true }>,
  commandId: MaintenanceSlashCommand,
): MaintenanceSlashCompleted | MaintenanceUnknown {
  if (reply.completion !== "answered") {
    return unknownOutcome(
      "NO_RECEIPT",
      "the command was written to the channel but never answered, so no receipt exists for it.",
      commandId,
    );
  }

  const output = textFieldOf(reply.data, "output");

  if (output === null) {
    return unknownOutcome(
      "MALFORMED_RESPONSE",
      "the engine answered without the command's own result text, so the answer cannot be read as this command's receipt.",
      commandId,
    );
  }

  return {
    state: "completed",
    commandId,
    output,
    settlement: "command-receipt",
  };
}

/**
 * Classify one answered recompile reply.
 *
 * The answer's `result` is a string or `null`; anything else is not the recompile
 * answer and cannot be reported as settled.
 */
function settleRecompile(
  reply: Extract<CommandReply, { ok: true }>,
  conversationId: string,
): MaintenanceRecompileCompleted | MaintenanceUnknown {
  if (reply.completion !== "answered") {
    return unknownOutcome(
      "NO_RECEIPT",
      "the recompile was written to the channel but never answered, so no receipt exists for it.",
      "recompile",
    );
  }

  if (!isRecord(reply.data)) {
    return unknownOutcome(
      "MALFORMED_RESPONSE",
      "the engine answered the recompile without a payload this side can read.",
      "recompile",
    );
  }

  const result = reply.data["result"];

  if (result !== null && typeof result !== "string") {
    return unknownOutcome(
      "MALFORMED_RESPONSE",
      "the engine's recompile answer carried no result value in the documented shape.",
      "recompile",
    );
  }

  return {
    state: "completed",
    commandId: "recompile",
    conversationId,
    result,
    settlement: "command-receipt",
  };
}

/**
 * Build the maintenance actions over one shell's ports.
 *
 * The returned handle owns only the in-flight table: the connection, the command
 * advertisement and the conversation facts are read again at every fence, so a
 * reload, a disconnect or a moved conversation is observed rather than cached.
 *
 * @param port the injected command path, connection, declaration and guard
 * @returns the runner a command surface calls
 */
export function createMaintenanceCommandActions(
  port: MaintenanceCommandPort,
): MaintenanceCommandActions {
  const flights = new Map<string, Flight>();

  /**
   * Drop in-flight entries whose connection has ended.
   *
   * Their promises settle later and report themselves as reconnected; the table
   * is cleared here only so a request from an ended link cannot make the new link
   * look busy. Nothing is re-sent: the entries are forgotten, not replayed.
   *
   * @param live the live connection
   */
  const purgeStaleFlights = (live: AgentConnection): void => {
    for (const [key, flight] of flights) {
      if (!sameConnection(flight.connection, live)) flights.delete(key);
    }
  };

  /**
   * Remove one flight, but only while it is still this command's entry.
   *
   * @param key the target key
   * @param commandId the command that is finishing
   */
  const clearFlight = (key: string, commandId: MaintenanceCommandId): void => {
    const flight = flights.get(key);

    if (flight !== undefined && flight.commandId === commandId) flights.delete(key);
  };

  /**
   * Check the target, the captured connection and the live connection.
   *
   * @param target the captured target
   * @param commandId the command being run
   * @returns the live connection, or one refusal
   */
  const liveConnectionFor = (
    target: MaintenanceTarget,
    commandId: MaintenanceCommandId,
  ): LiveReading => {
    if (!isText(target.agentId) || !isText(target.conversationId)) {
      return {
        kind: "refused",
        refusal: refused(
          "INVALID_TARGET",
          "the target does not name both an agent and a conversation.",
          commandId,
        ),
      };
    }

    const captured = target.scope;

    if (!isRecord(captured) || !isText(captured.home) || !isGeneration(captured.generation)) {
      return {
        kind: "refused",
        refusal: refused(
          "INVALID_TARGET",
          "the target does not carry the connection it was captured under.",
          commandId,
        ),
      };
    }

    const live = readConnection(port);

    if (live === null) {
      return {
        kind: "refused",
        refusal: refused(
          "STALE_CONNECTION",
          "the live connection could not be read, so the captured one cannot be proven current.",
          commandId,
        ),
      };
    }

    if (!sameConnection(captured, live)) {
      return {
        kind: "refused",
        refusal: refused(
          "STALE_CONNECTION",
          "the connection this target was captured under is no longer live; nothing was sent.",
          commandId,
        ),
      };
    }

    return { kind: "live", connection: live };
  };

  /**
   * Refuse when the conversation is not provably idle.
   *
   * @param target the pair being acted on
   * @param commandId the command being run
   * @returns one refusal, or `null` when the guard passed
   */
  const guardRefusal = (
    target: MaintenanceTarget,
    commandId: MaintenanceCommandId,
  ): MaintenanceRefused | null => {
    const guard = readGuard(port, target.agentId, target.conversationId);

    if (guard.kind === "idle") return null;

    if (guard.kind === "busy") {
      return refused("BUSY", guardDetail(guard), commandId);
    }

    if (guard.kind === "approvals") {
      return refused("APPROVAL_PENDING", guardDetail(guard), commandId);
    }

    return refused("GUARD_UNREADABLE", guardDetail(guard), commandId);
  };

  /**
   * Run one slash command through the gates, the send and the settlement.
   *
   * @param target the pair and the connection the page captured
   * @param commandId the advertised remote command id
   * @param args the argument text after the command word
   * @returns the outcome
   */
  const runSlash = async (
    target: MaintenanceTarget,
    commandId: MaintenanceSlashCommand,
    args?: string,
  ): Promise<MaintenanceSlashOutcome> => {
    if (!isSlashCommand(commandId)) {
      return refused(
        "UNSUPPORTED_COMMAND",
        "this module dispatches only the maintenance slash commands it names.",
        "doctor",
      );
    }

    const fenced = liveConnectionFor(target, commandId);

    if (fenced.kind === "refused") return fenced.refusal;

    const connection = fenced.connection;
    const key = keyOf(target.agentId, target.conversationId);

    purgeStaleFlights(connection);

    const declaration = readDeclaration(port, target.agentId, commandId);

    if (declaration.kind === "unreadable") {
      return refused(
        "DECLARATION_UNREADABLE",
        "the runtime's command advertisement could not be read, so this id is not confirmed.",
        commandId,
      );
    }

    if (declaration.kind === "undeclared") {
      return refused(
        "UNDECLARED",
        "the runtime is not advertising this command for the target right now.",
        commandId,
      );
    }

    if (flights.has(key)) {
      return refused(
        "ALREADY_IN_FLIGHT",
        "another maintenance command is already in flight for this conversation; this one was not sent.",
        commandId,
      );
    }

    const guarded = guardRefusal(target, commandId);

    if (guarded !== null) return guarded;

    flights.set(key, { commandId, connection });

    const trimmed = args?.trim() ?? "";
    const call: CommandCall = {
      capability: SLASH_EXEC,
      body: {
        command_id: commandId,
        ...(trimmed === "" ? {} : { args: trimmed }),
      },
      runtime: {
        agent_id: target.agentId,
        conversation_id: target.conversationId,
      },
    };

    try {
      const reply = await port.invoke(call);

      const after = readConnection(port);

      if (after === null || !sameConnection(after, connection)) {
        return unknownOutcome(
          "RECONNECTED",
          "the connection changed while the command was in flight; the answer belongs to the previous link and is not reported as this target's outcome.",
          commandId,
        );
      }

      return reply.ok ? settleSlash(reply, commandId) : failureOf(reply, commandId);
    } catch {
      return unknownOutcome(
        "SEND_THREW",
        "the command path threw instead of answering; nothing proves whether the request left this process.",
        commandId,
      );
    } finally {
      clearFlight(key, commandId);
    }
  };

  /**
   * Run one recompile through the confirmation, the gates and the settlement.
   *
   * @param target the pair and the connection the page captured
   * @param options the caller's explicit confirmation
   * @returns the outcome
   */
  const recompile = async (
    target: MaintenanceTarget,
    options: MaintenanceRecompileOptions,
  ): Promise<MaintenanceRecompileOutcome> => {
    if (!isRecord(options) || options.confirm !== true) {
      return refused(
        "UNCONFIRMED",
        "a recompile clears the conversation's cache and can cost another model call; it is not sent without the caller's explicit confirmation.",
        "recompile",
      );
    }

    const fenced = liveConnectionFor(target, "recompile");

    if (fenced.kind === "refused") return fenced.refusal;

    const connection = fenced.connection;
    const key = keyOf(target.agentId, target.conversationId);

    purgeStaleFlights(connection);

    if (flights.has(key)) {
      return refused(
        "ALREADY_IN_FLIGHT",
        "another maintenance command is already in flight for this conversation; this recompile was not sent.",
        "recompile",
      );
    }

    const guarded = guardRefusal(target, "recompile");

    if (guarded !== null) return guarded;

    flights.set(key, { commandId: "recompile", connection });

    // The wire reads the agent only for the implicit `default` conversation and
    // ignores it otherwise; sending it on every recompile would claim a mode the
    // caller did not choose.
    const body: Record<string, unknown> = { conversation_id: target.conversationId };

    if (target.conversationId === "default") body["body"] = { agent_id: target.agentId };

    const call: CommandCall = {
      capability: CONVERSATION_RECOMPILE,
      body,
    };

    try {
      const reply = await port.invoke(call);

      const after = readConnection(port);

      if (after === null || !sameConnection(after, connection)) {
        return unknownOutcome(
          "RECONNECTED",
          "the connection changed while the recompile was in flight; the answer belongs to the previous link and is not reported as this target's outcome.",
          "recompile",
        );
      }

      return reply.ok
        ? settleRecompile(reply, target.conversationId)
        : failureOf(reply, "recompile");
    } catch {
      return unknownOutcome(
        "SEND_THREW",
        "the command path threw instead of answering; nothing proves whether the recompile left this process.",
        "recompile",
      );
    } finally {
      clearFlight(key, "recompile");
    }
  };

  return {
    runSlash,
    recompile,
    pending(scope) {
      return flights.get(keyOf(scope.agentId, scope.conversationId))?.commandId ?? null;
    },
  };
}
