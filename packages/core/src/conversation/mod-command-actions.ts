/**
 * One mod command, run against the runtime that declared it, with an answer the
 * caller can attribute or an explanation for why there is none.
 *
 * Why this is a core verb and not a page detail
 *   Both shells run the same runtime-declared commands, and both need the same
 *   four answers: which declaration authorized the action, which request it was,
 *   what the runtime said, and whether that answer is still about the target the
 *   user is looking at. A copy in each shell would answer "did it run" twice and
 *   disagree the first time one of them was edited.
 *
 * The gate: only an engine that answers mod commands at all
 *   A mod command is dispatched as `execute_command` on the `slash.exec` route.
 *   An engine build that predates request-correlated mod answers still runs the
 *   command (the transcript stream reports it), but it never writes a response
 *   with the caller's `request_id`; a caller that sent anyway would wait for an
 *   answer that can never arrive and could not tell a hang from a slow mod. So
 *   production sends only when `app_server_info.capabilities.mod_command_receipts`
 *   is exactly `true`. Missing, `false`, unreadable or a non-boolean is refused
 *   before a byte moves, with an explanation, rather than simulated as success.
 *
 * The three outcomes
 *   - `completed` - the runtime answered this exact request and said yes. The
 *     answer is a receipt; for an `output`/`handled` mod that receipt is the
 *     command's own result, while for a mod that injects a prompt the engine
 *     answers at turn admission and nothing on the wire distinguishes the two.
 *     The outcome therefore carries `settlement: "receipt"` and never claims the
 *     agent finished: a prompt's answer means "the turn was admitted", not "the
 *     provider completed the work", and this module has no second receipt to
 *     wait for.
 *   - `refused` - this side or the runtime said no before the effect: no
 *     capability flag, no ready connection, a withdrawn or changed declaration,
 *     a reserved name, another request already in flight, or the engine's own
 *     `success: false` answer. Nothing about the command may be presented as
 *     done.
 *   - `unknown` - the request may have left this process and no attributable
 *     answer came back: a timeout, a closed link, a malformed answer, a frame
 *     that did not echo this request's id, or a connection that moved while the
 *     request was in flight. Unknown is deliberately not "completed" and not
 *     "failed": the caller keeps the input and must not re-send automatically.
 *     A reconnect never replays a request; the old request is not re-posted, and
 *     the engine does not answer late requests on the new link.
 *
 * Scope is read, not cached
 *   The target is the pair the runtime scoped its declaration by: agent and
 *   conversation, with the connection generation the declaration was read on.
 *   Every run re-reads the same target's declaration immediately before the
 *   send and refuses when it moved, vanished, became reserved, or was stated on
 *   a connection that is no longer live. A page that captured a declaration and
 *   then saw a reload or a disconnect must not run the old one.
 *
 * Single flight, no retry
 *   At most one mod command may be in flight per target. A second run while one
 *   is pending is refused as busy instead of queued or coalesced: the runtime
 *   has one busy/approval state per conversation, and guessing which of two
 *   requests a later answer belongs to is exactly the attribution this module
 *   refuses to make. Nothing here retries, replays, batches or times out on its
 *   own: the channel owns the request lifecycle, and the caller decides what to
 *   do with an unknown outcome.
 *
 * What the caller supplies
 *   The declaration it showed the user, the target it captured, and optionally
 *   the argument text. The module owns no socket, no store, no timer and no
 *   request-id policy beyond a safe default: the catalog (the session's mod
 *   reading and its connection generation), the engine facts and the channel's
 *   send are injected, which is what lets the two shells share this module and
 *   lets a test prove each gate without a running engine.
 */

import type { CommandRequest, CommandResult } from "../engine/client/types.js";
import { asRecord } from "../merge/envelope.js";
import type { ModCatalog, ModCatalogSnapshot, ModTarget } from "../session/mod-commands.js";

/**
 * The capability whose wire route is `execute_command`.
 *
 * Named here rather than spelled as a frame id: the protocol table owns the
 * mapping, and a module that reads answers must not learn wire names on its own.
 */
const SLASH_EXEC = "slash.exec" as const;

/** One target's mod command, as the page showed it. */
export type ModCommandDeclaration = {
  /** The wire id, without a leading slash. */
  readonly id: string;
  /** The description the runtime declared, as it was shown. */
  readonly description: string;
  /** The runtime's argument hint, or `null`. */
  readonly usage: string | null;
};

/**
 * The exact place a declaration was read from.
 *
 * `connection` is the generation the declaration was stated on, not the one that
 * is live later: a page that captured this pair may only act while both still
 * hold, and the module re-reads the same pair before sending.
 */
export type ModCommandTarget = {
  /** The agent whose runtime declared the command. */
  readonly agentId: string;
  /** The conversation the device frame was scoped to. */
  readonly conversationId: string;
  /** The connection generation the declaration was read on. */
  readonly connection: number;
};

/**
 * The engine facts this module needs, as the shell reads them.
 *
 * `ready` is the shell's own "socket open and `app_server_info` answered" fact;
 * `appServerInfo` is that answer, untouched. The capability is read from it
 * defensively and never trusted as a type this process did not check.
 */
export interface ModCommandEngineFacts {
  /** Whether the engine is connected and past its handshake right now. */
  ready(): boolean;
  /** The `app_server_info` answer, or `null`/anything when there is none. */
  appServerInfo(): unknown;
}

/**
 * What a shell injects.
 *
 * The catalog is the session's mod reading; the engine facts and the send are
 * the host's connection. `mintRequestId` exists so a test can pin the id and so
 * a shell with its own id policy can supply it; the default is safe and
 * per-process unique.
 */
export interface ModCommandPort {
  /** The session's mod catalog: declarations plus the live connection counter. */
  readonly catalog: ModCatalog;
  /** The live engine facts. */
  readonly engine: ModCommandEngineFacts;
  /** The channel's request/reply send; the module mints the request id. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
  /** Optional request-id source; the default is unique per call. */
  readonly mintRequestId?: () => string;
}

/**
 * Whether an `app_server_info` answer advertises correlated mod command answers.
 *
 * Strict on purpose. The flag is a third state besides true and false - absent
 * on every engine that predates it - and only the literal `true` licenses a
 * send. A string "true", a 1 or an unreadable answer are not advertisements.
 *
 * @param info an `app_server_info` answer, its `raw` frame, or anything else
 * @returns whether the runtime states, literally, that it answers mod commands
 */
export function modCommandReceiptsAdvertised(info: unknown): boolean {
  const record = asRecord(info);

  if (record === null) {
    return false;
  }

  const raw = asRecord(record["raw"]) ?? record;
  const capabilities = asRecord(raw["capabilities"]);

  if (capabilities === null) {
    return false;
  }

  return capabilities["mod_command_receipts"] === true;
}

/**
 * Every way a mod command request can end without a completed answer.
 *
 * The code is the branch key a page maps to its own copy. `refused` and
 * `unknown` share the set so one surface can switch over one union, but the
 * state says which of the two happened: refused means the effect was definitely
 * not claimed, unknown means the caller cannot know and must not re-send.
 */
export const MOD_COMMAND_FAILURE_CODES = [
  "INVALID_TARGET",
  "NOT_READY",
  "RECEIPTS_UNAVAILABLE",
  "STALE_CONNECTION",
  "UNDECLARED",
  "BLOCKED_NAME",
  "DECLARATION_CHANGED",
  "BUSY",
  "ENGINE_REFUSED",
  "UNKNOWN_CAPABILITY",
  "CHANNEL_UNAVAILABLE",
  "NO_RECEIPT",
  "UNATTRIBUTED",
  "RECONNECTED",
  "MALFORMED_RESPONSE",
  "SEND_THREW",
] as const;

/** One failure code from {@link MOD_COMMAND_FAILURE_CODES}. */
export type ModCommandFailureCode = (typeof MOD_COMMAND_FAILURE_CODES)[number];

/** The runtime answered this request successfully. */
export interface ModCommandCompleted {
  readonly state: "completed";
  /** The id the request was sent with; the answer echoed it. */
  readonly requestId: string;
  /** The command id, without a leading slash. */
  readonly commandId: string;
  /** The runtime's output text for this command, as it stated it. */
  readonly output: string;
  /**
   * What kind of evidence this is.
   *
   * Always `receipt`: the runtime answered the request. It is the command's own
   * result for an `output`/`handled` mod and only turn admission for a mod that
   * injects a prompt; the answer does not say which, so a surface may report
   * "the runtime accepted it", never "the agent finished".
   */
  readonly settlement: "receipt";
  /**
   * Whether the declaring target still declares this command after the answer.
   *
   * `withdrawn` means the runtime's answer stands but the declaration that
   * authorized it is gone (a reload or a disconnect happened while it ran); a
   * later run of the same id must be declined until the runtime declares it
   * again.
   */
  readonly declaration: "unchanged" | "withdrawn";
}

/** The request was refused; the effect was not claimed. */
export interface ModCommandRefused {
  readonly state: "refused";
  readonly code: ModCommandFailureCode;
  /** English ASCII detail for a log or diagnostic; never translated. */
  readonly detail: string;
  /** The command id the caller asked for. */
  readonly commandId: string;
  /** The request id, when one was minted (the engine refused after a send). */
  readonly requestId?: string;
  /** Whether a request left this process; a refusal may travel and still be refused. */
  readonly sent: boolean;
  /**
   * The engine's own words when its refusal carried them.
   *
   * Untrusted display text, never a branch key: it is the reason a person reads,
   * quoted verbatim beside this module's own sentence.
   */
  readonly engineText?: string;
}

/** The request may have been delivered and no attributable answer came back. */
export interface ModCommandUnknown {
  readonly state: "unknown";
  readonly code: ModCommandFailureCode;
  readonly detail: string;
  readonly commandId: string;
  /** The request id, when one was minted before the send. */
  readonly requestId?: string;
  /** Whether a request left this process; unknown outcomes are reported as sent. */
  readonly sent: true;
  /** The engine's own words, when something readable arrived. */
  readonly engineText?: string;
}

/** One run's answer: settled, refused, or unknown. */
export type ModCommandOutcome = ModCommandCompleted | ModCommandRefused | ModCommandUnknown;

/** The handle a command surface calls. */
export interface ModCommandActions {
  /**
   * Run one declared mod command.
   *
   * @param target the agent, conversation and connection the declaration was read under
   * @param expected the declaration the page showed; a mismatch is a refusal
   * @param args the argument text after the command word, or absent
   * @returns the settled outcome, a refusal, or the unknown arm
   */
  run(
    target: ModCommandTarget,
    expected: ModCommandDeclaration,
    args?: string,
  ): Promise<ModCommandOutcome>;

  /**
   * The request id in flight for one target, or `null` when none is.
   *
   * @param target the agent and conversation to ask about
   * @returns the id of the request this module is still waiting for
   */
  pending(target: ModTarget): string | null;
}

/** One in-flight request, held only for attribution and single flight. */
type Flight = {
  readonly requestId: string;
  readonly connection: number;
};

/** A catalog reading: the snapshot, "nothing stated", or "could not read". */
type CatalogReading =
  | { readonly kind: "snapshot"; readonly snapshot: ModCatalogSnapshot }
  | { readonly kind: "none" }
  | { readonly kind: "unreadable" };

/** The capability answer this module acts on. */
type ReceiptCapability =
  | { readonly kind: "advertised" }
  | { readonly kind: "not-ready" }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable" };

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/**
 * The text field of an answer frame or payload, when it is displayable.
 *
 * @param value any value
 * @returns the string, or `null` when there is none
 */
function textOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * The target key single flight and pending lookups share.
 *
 * @param agentId the agent id
 * @param conversationId the conversation id
 * @returns one opaque key
 */
function keyOf(agentId: string, conversationId: string): string {
  return `${agentId}\u0000${conversationId}`;
}

/**
 * One refusal value.
 *
 * @param code the branch key
 * @param detail the English sentence for a log
 * @param commandId the command the caller asked for
 * @param extra the request id and engine text, when a send happened
 * @returns the refusal
 */
function refused(
  code: ModCommandFailureCode,
  detail: string,
  commandId: string,
  extra: {
    readonly requestId?: string;
    readonly sent?: boolean;
    readonly engineText?: string;
  } = {},
): ModCommandRefused {
  return {
    state: "refused",
    code,
    detail,
    commandId,
    sent: extra.sent === true,
    ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
    ...(extra.engineText === undefined ? {} : { engineText: extra.engineText }),
  };
}

/**
 * One unknown value.
 *
 * @param code the branch key
 * @param detail the English sentence for a log
 * @param commandId the command the caller asked for
 * @param extra the request id and engine text, when they exist
 * @returns the unknown outcome
 */
function unknownOutcome(
  code: ModCommandFailureCode,
  detail: string,
  commandId: string,
  extra: { readonly requestId?: string; readonly engineText?: string } = {},
): ModCommandUnknown {
  return {
    state: "unknown",
    code,
    detail,
    commandId,
    sent: true,
    ...(extra.requestId === undefined ? {} : { requestId: extra.requestId }),
    ...(extra.engineText === undefined ? {} : { engineText: extra.engineText }),
  };
}

/**
 * The capability answer, read defensively.
 *
 * A throwing engine-facts port is a wiring fault, and the safe direction is to
 * refuse: a command that cannot prove the flag must not be sent.
 *
 * @param engine the shell's engine facts
 * @returns the reading this module acts on
 */
function readCapability(engine: ModCommandEngineFacts): ReceiptCapability {
  let ready = false;

  try {
    ready = engine.ready();
  } catch {
    ready = false;
  }

  if (!ready) {
    return { kind: "not-ready" };
  }

  try {
    const info = engine.appServerInfo();

    if (info === null || info === undefined) {
      return { kind: "unreadable" };
    }

    return modCommandReceiptsAdvertised(info) ? { kind: "advertised" } : { kind: "absent" };
  } catch {
    return { kind: "unreadable" };
  }
}

/**
 * The sentence a refusal carries for one capability reading.
 *
 * @param capability the capability reading, other than `advertised`
 * @returns the English explanation
 */
function capabilityDetail(capability: ReceiptCapability): string {
  if (capability.kind === "not-ready") {
    return "the engine is not ready, so a mod command request would have no live connection to settle on.";
  }

  if (capability.kind === "unreadable") {
    return "the engine's capability answer could not be read, so a mod command answer could not be proven.";
  }

  return "this engine build does not advertise request-correlated mod command answers; a request sent to it would be reported only on the transcript stream, with no request id to settle, and the wait would hang.";
}

/**
 * Read one target's declaration, treating a throwing catalog as unreadable.
 *
 * A throw and a missing reading are kept apart: "the runtime stated nothing" is
 * a fact about the target, while "the catalog failed" proves nothing and must
 * not be reported as "no commands declared".
 *
 * @param catalog the session's catalog
 * @param target the target to read
 * @returns the reading
 */
function readSnapshot(catalog: ModCatalog, target: ModTarget): CatalogReading {
  try {
    const snapshot = catalog.snapshotOf(target.agentId, target.conversationId);

    return snapshot === null ? { kind: "none" } : { kind: "snapshot", snapshot };
  } catch {
    return { kind: "unreadable" };
  }
}

/**
 * Whether a declared command still states exactly what the page showed.
 *
 * @param declared the runtime's current declaration
 * @param expected the declaration the page captured
 * @returns whether every displayed field matches
 */
function sameDeclaration(
  declared: { readonly description: string; readonly usage: string | null },
  expected: ModCommandDeclaration,
): boolean {
  return declared.description === expected.description && declared.usage === expected.usage;
}

/**
 * Build the mod command actions over one shell's ports.
 *
 * The returned handle owns only the in-flight table: everything else is read
 * from the ports at the moment it is needed, so a reload, a disconnect or a
 * catalog replacement is observed rather than cached.
 *
 * @param port the injected catalog, engine facts and channel send
 * @returns the runner the command surface calls
 */
export function createModCommandActions(port: ModCommandPort): ModCommandActions {
  const flights = new Map<string, Flight>();
  let minted = 0;

  /**
   * Mint one request id.
   *
   * A shell-supplied source is trusted only as far as "non-empty string": a
   * blank id could not be echoed, and the answer could then never be attributed.
   *
   * @returns a non-empty request id
   */
  const mintRequestId = (): string => {
    try {
      const supplied = port.mintRequestId?.();

      if (isText(supplied)) {
        return supplied;
      }
    } catch {
      // A supplier that throws is a wiring fault; fall through to the default.
    }

    minted += 1;

    const crypto = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
    const uuid = typeof crypto?.randomUUID === "function" ? crypto.randomUUID() : null;

    return uuid ?? `mod-command-${Date.now().toString(36)}-${minted.toString(36)}`;
  };

  /**
   * The live connection generation, or `null` when it cannot be read.
   *
   * @returns the generation, or `null`
   */
  const connectionOf = (): number | null => {
    try {
      const value: unknown = port.catalog.connection;

      return isGeneration(value) ? value : null;
    } catch {
      return null;
    }
  };

  /**
   * Drop in-flight entries whose connection has ended.
   *
   * Their promises will settle later and report themselves as reconnected; the
   * table is cleared here only so a request from an ended link cannot make the
   * new link look busy. Nothing is re-sent: the entries are forgotten, not
   * replayed.
   *
   * @param current the live generation
   */
  const purgeStaleFlights = (current: number): void => {
    for (const [key, flight] of flights) {
      if (flight.connection !== current) {
        flights.delete(key);
      }
    }
  };

  /**
   * Remove one flight, but only when it is still this request's.
   *
   * @param key the target key
   * @param requestId the request that is finishing
   */
  const clearFlight = (key: string, requestId: string): void => {
    const flight = flights.get(key);

    if (flight !== undefined && flight.requestId === requestId) {
      flights.delete(key);
    }
  };

  /**
   * The declaration label for a completed answer.
   *
   * @param target the target the request was scoped to
   * @param commandId the command that ran
   * @param current the connection the request was sent on
   * @returns whether the declaring target still declares it
   */
  const declarationAfter = (
    target: ModCommandTarget,
    commandId: string,
    current: number,
  ): "unchanged" | "withdrawn" => {
    const reading = readSnapshot(port.catalog, target);

    if (reading.kind !== "snapshot" || reading.snapshot.connection !== current) {
      return "withdrawn";
    }

    return reading.snapshot.commands.some((command) => command.id === commandId)
      ? "unchanged"
      : "withdrawn";
  };

  /**
   * The engine's own words from a channel result, for display only.
   *
   * @param result the channel result
   * @returns the text, or `null`
   */
  const engineTextOf = (result: CommandResult): string | null => {
    if (!result.ok) {
      return result.error.engineText ?? null;
    }

    const raw = asRecord(result.raw);

    return raw === null ? null : textOf(raw["output"]);
  };

  /**
   * Settle one answer that arrived on the link the request was sent on.
   *
   * The receipt is read field by field because it is engine data: the channel
   * already matched the reply wire and the request id, but this module still
   * refuses an answer that does not echo *this* id or that carries no boolean
   * verdict. A `success: false` is the runtime refusing, never a completion.
   *
   * @param result the channel result
   * @param target the target the request was scoped to
   * @param commandId the command that ran
   * @param requestId the id the request was sent with
   * @param current the generation it was sent on
   * @returns the settled outcome
   */
  const settle = (
    result: CommandResult,
    target: ModCommandTarget,
    commandId: string,
    requestId: string,
    current: number,
  ): ModCommandOutcome => {
    if (!result.ok) {
      const error = result.error;
      const extra = {
        requestId,
        sent: true,
        ...(error.engineText === undefined ? {} : { engineText: error.engineText }),
      };

      if (error.code === "REJECTED") {
        return refused("ENGINE_REFUSED", error.detail, commandId, extra);
      }

      if (error.code === "UNKNOWN_COMMAND") {
        return refused("UNKNOWN_CAPABILITY", error.detail, commandId, extra);
      }

      if (error.code === "AUTH_FAILED") {
        return refused("CHANNEL_UNAVAILABLE", error.detail, commandId, extra);
      }

      if (error.code === "MALFORMED_RESPONSE") {
        return unknownOutcome("MALFORMED_RESPONSE", error.detail, commandId, extra);
      }

      // Timeout, a closed link, or a write that failed: the request may have
      // been delivered, and no answer came back that this layer could settle.
      return unknownOutcome(
        "NO_RECEIPT",
        error.detail === ""
          ? "the request was sent but no answer arrived before the channel gave up."
          : error.detail,
        commandId,
        extra,
      );
    }

    const raw = asRecord(result.raw);

    if (raw === null) {
      return unknownOutcome(
        "UNATTRIBUTED",
        "the answer frame could not be read, so it cannot be attributed to this request.",
        commandId,
        { requestId },
      );
    }

    if (raw["request_id"] !== requestId) {
      return unknownOutcome(
        "UNATTRIBUTED",
        "the answer did not echo this request's id; a frame for another request is not this one's answer.",
        commandId,
        { requestId },
      );
    }

    const verdict = raw["success"];

    if (verdict === false) {
      const engineText = textOf(raw["output"]);

      return refused("ENGINE_REFUSED", "the runtime refused this command.", commandId, {
        requestId,
        sent: true,
        ...(engineText === null ? {} : { engineText }),
      });
    }

    if (verdict !== true) {
      return unknownOutcome(
        "UNATTRIBUTED",
        "the answer carried no boolean success flag, so it neither proves nor refuses the command.",
        commandId,
        { requestId },
      );
    }

    const output = textOf(raw["output"]) ?? textOf(asRecord(result.data)?.["output"]) ?? "";

    return {
      state: "completed",
      requestId,
      commandId,
      output,
      settlement: "receipt",
      declaration: declarationAfter(target, commandId, current),
    };
  };

  /**
   * One run: gate, re-read, send once, settle or report unknown.
   *
   * @param target the agent, conversation and connection the declaration was read under
   * @param expected the declaration the page showed
   * @param args the argument text after the command word
   * @returns the outcome
   */
  const run = async (
    target: ModCommandTarget,
    expected: ModCommandDeclaration,
    args?: string,
  ): Promise<ModCommandOutcome> => {
    const commandId = expected.id;

    if (
      !isText(target.agentId) ||
      !isText(target.conversationId) ||
      !isGeneration(target.connection) ||
      !isText(commandId)
    ) {
      return refused(
        "INVALID_TARGET",
        "the target or the declaration does not name a runnable mod command.",
        commandId,
      );
    }

    const current = connectionOf();

    if (current === null) {
      return refused(
        "STALE_CONNECTION",
        "the live connection generation could not be read, so the declaration cannot be proven current.",
        commandId,
      );
    }

    if (target.connection !== current) {
      return refused(
        "STALE_CONNECTION",
        "the connection this declaration was read under is no longer live; nothing was sent.",
        commandId,
      );
    }

    purgeStaleFlights(current);

    const capability = readCapability(port.engine);

    if (capability.kind === "not-ready") {
      return refused("NOT_READY", capabilityDetail(capability), commandId);
    }

    if (capability.kind !== "advertised") {
      return refused("RECEIPTS_UNAVAILABLE", capabilityDetail(capability), commandId);
    }

    const reading = readSnapshot(port.catalog, target);

    if (reading.kind === "unreadable") {
      return refused(
        "DECLARATION_CHANGED",
        "the current declaration could not be read, so the captured one cannot be re-checked.",
        commandId,
      );
    }

    if (reading.kind === "none") {
      return refused(
        "UNDECLARED",
        "the runtime has not stated any mod command for this target.",
        commandId,
      );
    }

    const { snapshot } = reading;

    if (snapshot.connection !== current) {
      return refused(
        "DECLARATION_CHANGED",
        "the declaration was stated on an earlier connection, so it no longer authorizes a run.",
        commandId,
      );
    }

    if (snapshot.blocked.some((command) => command.id === commandId)) {
      return refused(
        "BLOCKED_NAME",
        "the runtime declared this id, but the command surface owns that name; it must not be dispatched.",
        commandId,
      );
    }

    const declared = snapshot.commands.find((command) => command.id === commandId);

    if (declared === undefined) {
      return refused(
        "UNDECLARED",
        "the runtime is not declaring this mod command for the target right now.",
        commandId,
      );
    }

    if (!sameDeclaration(declared, expected)) {
      return refused(
        "DECLARATION_CHANGED",
        "the declaration changed since the page read it; the captured description or usage no longer matches.",
        commandId,
      );
    }

    const key = keyOf(target.agentId, target.conversationId);

    if (flights.has(key)) {
      return refused(
        "BUSY",
        "another mod command is already in flight for this target; this one was not sent.",
        commandId,
      );
    }

    const requestId = mintRequestId();
    flights.set(key, { requestId, connection: current });

    const trimmed = args?.trim() ?? "";
    const request: CommandRequest = {
      capability: SLASH_EXEC,
      body: {
        command_id: commandId,
        ...(trimmed === "" ? {} : { args: trimmed }),
      },
      requestId,
      runtime: {
        agent_id: target.agentId,
        conversation_id: target.conversationId,
      },
    };

    let result: CommandResult;

    try {
      result = await port.send(request);
    } catch {
      clearFlight(key, requestId);

      return unknownOutcome(
        "SEND_THREW",
        "the channel threw instead of answering; nothing proves whether the request left this process.",
        commandId,
        { requestId },
      );
    }

    try {
      const live = connectionOf();

      if (live === null || live !== current) {
        // The link this request was sent on is gone. The answer, if one
        // arrived at all, belongs to the previous target: it must not be
        // reported as a fact about the current one, and the request is not
        // re-sent on the new link.
        const engineText = engineTextOf(result);

        return unknownOutcome(
          "RECONNECTED",
          "the connection changed while the request was in flight; the answer was not replayed onto the new link and is not reported as this target's outcome.",
          commandId,
          {
            requestId,
            ...(engineText === null ? {} : { engineText }),
          },
        );
      }

      return settle(result, target, commandId, requestId, current);
    } finally {
      clearFlight(key, requestId);
    }
  };

  return {
    run,
    pending(target) {
      return flights.get(keyOf(target.agentId, target.conversationId))?.requestId ?? null;
    },
  };
}
