/**
 * The mod command route: one declared command, at most one request, one answer.
 *
 * Why this file exists at all
 *   A runtime-declared mod command is not a renderer verb. It is only runnable on
 *   the connection that declared it, for the conversation the declaration was
 *   scoped to, and only while a pane of this window verifiably shows that
 *   conversation. Every one of those conditions is known to the main process and
 *   to nothing else: the renderer may name any pair, and the connection counter
 *   lives beside the store that folded the device frames. So the page states what
 *   it read -- the pair, the generation and the exact declaration it drew -- and
 *   this module re-checks all of it before a byte moves.
 *
 * What decides a send (in this order)
 *   1. The payload is decoded field by field. A page can send any object on any
 *      channel; a missing id is refused rather than defaulted to "the current
 *      conversation".
 *   2. The sender's claim is resolved through the same ledger and pane registry
 *      every other write route uses. The binding must name exactly the pair the
 *      request names; a stale tab or a spoofed pair gets no verb.
 *   3. The shared mod command actions are called with that exact target and the
 *      declaration the page drew. They own the rest and are not re-decided here:
 *      the live connection generation, the current declaration for the same
 *      target, the description and usage fields, reserved-name collisions, the
 *      single-flight rule, and the engine capability flag. A declaration that has
 *      gone, moved, or is stamped with an ended connection is refused there
 *      before the send; a link that moves while the request is out is reported as
 *      an unknown outcome and never replayed onto the new link.
 *   4. Only if all of that holds is one `CommandRequest` sent, carrying the
 *      command id, the trimmed argument text, the request id minted for this
 *      call and the exact runtime scope.
 *
 * Why the engine flag is upstream rather than here
 *   An engine build that predates request-correlated mod answers runs the command
 *   and never answers this request id, so a caller that sent anyway would wait
 *   for an answer that cannot arrive. The shared actions read
 *   `app_server_info.capabilities.mod_command_receipts` and refuse before the
 *   send with a visible reason. This module only makes sure the facts they read
 *   are the *live* ones: the engine state and handshake answer are functions, not
 *   captured values, so a reconnect is seen and not remembered.
 *
 * What the page gets back
 *   The shared outcome, unchanged: `completed` with its receipt, `refused` with a
 *   code and the engine's own words when it had any, or `unknown` with the
 *   instruction not to re-send. A claim that moved while the request was out is
 *   reported beside the outcome as `claim: "moved"`, so a surface that switched
 *   panes mid-flight can drop the display instead of painting it onto another
 *   conversation. Nothing here retries, queues, times out or re-sends.
 *
 * Why a dispatcher-backed send is offered beside the injected one
 *   The command channel's dispatcher answers with the reply arms and drops the
 *   engine frame, so a request sent through it cannot echo back the request id
 *   this module minted (the wire id is the channel's own). {@link dispatchedSend}
 *   reconstructs the two fields the shared actions read from the proof the
 *   dispatcher already gives: an `answered` reply is this exact call's correlated
 *   answer, so its verdict is the engine's verdict and its payload is this
 *   request's payload. The preferred composition is a send that reaches the
 *   channel directly with the caller's request id; that composition is named in
 *   the integration note this file was delivered with, not invented here.
 */

import {
  createModCommandActions,
  type CommandCall,
  type CommandReply,
  type CommandRequest,
  type CommandResult,
  type ModCatalog,
  type ModCommandDeclaration,
  type ModCommandEngineFacts,
  type ModCommandOutcome,
} from "@haruyuki/core";

/**
 * The one pane-claim lookup this route needs.
 *
 * Narrower than the registry on purpose: structural, so the shell's real
 * `PaneBindingRegistry` satisfies it without a cast, and a test can answer with
 * the two ids alone. Nothing here claims a token, releases one or lists pairs.
 */
export interface ModCommandClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/**
 * The one channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same name to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place it should finally live.
 */
export const MOD_COMMAND_RUN_CHANNEL = "bridge:control.mod-command.run";

/** Longest id accepted from the page. */
const ID_CHAR_LIMIT = 200;

/** Longest description, usage hint or argument text accepted from the page. */
const TEXT_CHAR_LIMIT = 300;

/** Longest argument text accepted; the engine's own command line is short. */
const ARGS_CHAR_LIMIT = 2000;

/** The slice of `ipcMain` the registrar needs. */
export interface ModCommandIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender ledger, as the other write routes take it. */
export interface ModCommandSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** What the route needs from the process that owns the store and the connection. */
export interface ModCommandIpcDeps {
  readonly ipc: ModCommandIpcMain;
  readonly ledger: ModCommandSenderLedger;
  readonly bindings: ModCommandClaimRegistry;
  /**
   * The live mod catalog, or `null` while this process holds none.
   *
   * A function rather than the object because the catalog is created with the
   * store and published back to the shell: capturing it here would hold the
   * first one for the process's lifetime.
   */
  readonly catalog: () => ModCatalog | null;
  /** The live engine facts: `ready` and the handshake answer, read per call. */
  readonly engine: ModCommandEngineFacts;
  /** The channel's request/reply send; the shared actions mint the request id. */
  readonly send: (request: CommandRequest) => Promise<CommandResult>;
  /** Optional request-id source, so a shell with its own policy can supply it. */
  readonly mintRequestId?: () => string;
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The one declared command the page asked to run. */
export type ModCommandRunRequest = {
  /** The pane claim the page holds for this conversation. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
  /** The connection generation the declaration was read on. */
  readonly connection: number;
  /** The declaration exactly as the page drew it. */
  readonly declaration: ModCommandDeclaration;
  /** The argument text after the command word, when the reader typed any. */
  readonly args?: string;
};

/** The failure codes this route itself can answer with. */
export const MOD_COMMAND_ROUTE_FAILURE_CODES = [
  "COMMAND_BAD_PAYLOAD",
  "NOT_CLAIMED",
  "CATALOG_UNAVAILABLE",
] as const;

/** One failure code from {@link MOD_COMMAND_ROUTE_FAILURE_CODES}. */
export type ModCommandRouteFailureCode = (typeof MOD_COMMAND_ROUTE_FAILURE_CODES)[number];

/** One reply: the shared outcome, or this route's own refusal. */
export type ModCommandRunReply =
  | {
      readonly ok: true;
      readonly outcome: ModCommandOutcome;
      /** Whether the pane still holds the pair the request named. */
      readonly claim: "held" | "moved";
    }
  | {
      readonly ok: false;
      readonly code: ModCommandRouteFailureCode;
      /** English ASCII detail for a log; never translated. */
      readonly detail: string;
    };

/** @param value any value @returns whether it is a plain-enough record */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** @param value any value @returns whether it is a non-blank bounded string */
function isText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.trim() !== "" && value.length <= limit;
}

/** @param value any value @returns whether it is a non-negative integer */
function isGeneration(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** @param value any value @returns the string, when it is one */
function asText(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Decode one request from the page.
 *
 * Nothing is defaulted and nothing is coerced: a page that could send a
 * malformed connection number would be asking this side to guess which
 * connection it meant, and guessing is what "the declaration must still be
 * current" exists to avoid.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null` when any field is unusable
 */
function decodeRequest(raw: unknown): ModCommandRunRequest | null {
  const bag = asRecord(raw);

  if (bag === null) return null;

  const token = bag["token"];
  const agentId = bag["agentId"];
  const conversationId = bag["conversationId"];
  const connection = bag["connection"];

  if (
    !isText(token, ID_CHAR_LIMIT) ||
    !isText(agentId, ID_CHAR_LIMIT) ||
    !isText(conversationId, ID_CHAR_LIMIT) ||
    !isGeneration(connection)
  ) {
    return null;
  }

  const declared = asRecord(bag["declaration"]);

  if (declared === null) return null;

  const id = declared["id"];
  const description = declared["description"];
  const usage = declared["usage"];

  if (
    !isText(id, TEXT_CHAR_LIMIT) ||
    typeof description !== "string" ||
    description.trim() === "" ||
    description.length > TEXT_CHAR_LIMIT ||
    (usage !== null && !isText(usage, TEXT_CHAR_LIMIT))
  ) {
    return null;
  }

  const args = bag["args"];

  if (args !== undefined && (!isText(args, ARGS_CHAR_LIMIT) || args.trim() === "")) {
    // An empty argument string is the same request as no arguments; a wrong type
    // is not. Refusing both keeps one decoding rule.
    return null;
  }

  return {
    token,
    agentId,
    conversationId,
    connection,
    declaration: { id, description, usage: usage === null ? null : usage },
    ...(args === undefined ? {} : { args }),
  };
}

/**
 * The catalog the shared actions read, as this process currently holds it.
 *
 * Every member resolves the catalog again, and a catalog that vanished throws so
 * the shared actions see "unreadable" rather than "nothing declared": an engine
 * round that dropped the catalog is not the runtime saying it has no mods.
 *
 * @param current the shell's live catalog, or `null`
 * @returns the read contact the shared actions take
 */
function catalogPort(current: () => ModCatalog | null): ModCatalog {
  const missing = (): never => {
    throw new Error("the mod catalog is not held by this process");
  };

  return {
    get connection(): number {
      const catalog = current();

      return catalog === null ? missing() : catalog.connection;
    },

    snapshotOf(agentId: string, conversationId: string) {
      const catalog = current();

      return catalog === null ? missing() : catalog.snapshotOf(agentId, conversationId);
    },

    subscribe(target, listener) {
      const catalog = current();

      return catalog === null ? missing() : catalog.subscribe(target, listener);
    },
  };
}

/**
 * The output text of one command answer payload, when it carries one.
 *
 * @param data the dispatcher's `answered` payload
 * @returns the text, or `null`
 */
function outputOf(data: unknown): string | null {
  const record = asRecord(data);

  return record === null ? null : asText(record["output"]);
}

/**
 * The attributed envelope the shared actions read, built from a correlated reply.
 *
 * The dispatcher has already matched this answer to this call -- the channel keys
 * its pending table by the request id it wrote and hands the answer back to the
 * caller that sent it -- so `success: true` here is the engine's own success
 * verdict and not an assumption, and `output` is copied from the answer payload.
 * `request_id` is the id this module minted for the call: the wire id is the
 * channel's private one because a command call cannot carry a caller's id.
 *
 * @param request the request that was sent
 * @param data the dispatcher's `answered` payload
 * @returns the two fields the shared actions read, plus the output
 */
function attributedRaw(request: CommandRequest, data: unknown): Record<string, unknown> {
  const output = outputOf(data);

  return {
    ...(request.requestId === undefined ? {} : { request_id: request.requestId }),
    success: true,
    ...(output === null ? {} : { output }),
  };
}

/**
 * A send that goes through the shell's command channel dispatcher.
 *
 * This is the fallback composition, offered because wiring it needs no new
 * method on the command service. It is exact about every field this module sends
 * (capability, body, runtime scope and the request id it minted), and it is
 * explicit about the one thing it cannot preserve: the wire correlation id, which
 * the channel owns. A shell that can send on the channel directly should do so
 * and hand its result to {@link ModCommandIpcDeps.send} instead.
 *
 * @param invoke the shell's command dispatcher
 * @returns a send the shared actions can use
 */
export function dispatchedSend(
  invoke: (call: CommandCall) => Promise<CommandReply>,
): (request: CommandRequest) => Promise<CommandResult> {
  return async (request) => {
    const call: CommandCall = {
      capability: request.capability,
      body: request.body as Record<string, unknown>,
      ...(request.runtime === undefined ? {} : { runtime: request.runtime }),
    };

    let reply: CommandReply;

    try {
      reply = await invoke(call);
    } catch {
      return {
        ok: false,
        error: {
          code: "SEND_FAILED",
          detail:
            "the command path threw instead of answering; whether the request left is unknown.",
        },
      };
    }

    if (reply.ok) {
      // `accepted` carries no correlated answer: a silent capability cannot prove
      // anything about this request, so it is reported without a raw frame and
      // the shared actions classify it as unattributed rather than completed.
      return reply.completion === "answered"
        ? { ok: true, data: reply.data, raw: attributedRaw(request, reply.data) }
        : { ok: true, data: undefined, raw: undefined };
    }

    return {
      ok: false,
      error: {
        // The dispatcher's own codes travel unchanged; everything else is the
        // engine refusing (or the channel giving up), which the shared actions
        // already tell apart by code.
        code: reply.code === "NOT_CONNECTED" ? "NOT_CONNECTED" : "REJECTED",
        detail: reply.detail ?? `the command was refused (${reply.code})`,
        ...(reply.engineText === undefined || reply.engineText === null
          ? {}
          : { engineText: reply.engineText }),
      },
    };
  };
}

/**
 * Register the mod command route on one IPC channel.
 *
 * @param deps the IPC surface, the claim sources, the live catalog and the engine
 * @returns the disposer, idempotent
 */
export function registerModCommandIpc(deps: ModCommandIpcDeps): () => void {
  const log = deps.log ?? ((): void => undefined);

  const actions = createModCommandActions({
    catalog: catalogPort(deps.catalog),
    engine: deps.engine,
    send: deps.send,
    ...(deps.mintRequestId === undefined ? {} : { mintRequestId: deps.mintRequestId }),
  });

  /**
   * Resolve the sender's claim and compare it with the pair the page named.
   *
   * @param event the IPC event carrying the sender
   * @param request the decoded request
   * @returns the claim's re-check, or `null` when the sender may not act on it
   */
  const claimOf = (
    event: unknown,
    request: ModCommandRunRequest,
  ): (() => "held" | "moved") | null => {
    const sender = asRecord(event)?.["sender"];
    const senderKey = ((): string | null => {
      try {
        return deps.ledger.keyOf(sender);
      } catch {
        return null;
      }
    })();

    if (senderKey === null) return null;

    const resolve = () => {
      try {
        return deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), request.token);
      } catch {
        return null;
      }
    };

    const bound = resolve();

    if (
      bound === null ||
      bound.agentId !== request.agentId ||
      bound.conversationId !== request.conversationId
    ) {
      return null;
    }

    return () => {
      const now = resolve();

      return now !== null &&
        now.agentId === request.agentId &&
        now.conversationId === request.conversationId
        ? "held"
        : "moved";
    };
  };

  const listener = async (event: unknown, raw?: unknown): Promise<ModCommandRunReply> => {
    const request = decodeRequest(raw);

    if (request === null) {
      return {
        ok: false,
        code: "COMMAND_BAD_PAYLOAD",
        detail: "the mod command request did not name a pair, a connection and a declaration.",
      };
    }

    const claim = claimOf(event, request);

    if (claim === null) {
      log("modCommand.notClaimed", { command: request.declaration.id });

      return {
        ok: false,
        code: "NOT_CLAIMED",
        detail: "this sender does not hold a verified claim on the conversation the request names.",
      };
    }

    if (deps.catalog() === null) {
      return {
        ok: false,
        code: "CATALOG_UNAVAILABLE",
        detail: "this process holds no mod catalog, so no declaration can be proven current.",
      };
    }

    const outcome = await actions.run(
      {
        agentId: request.agentId,
        conversationId: request.conversationId,
        connection: request.connection,
      },
      request.declaration,
      request.args,
    );

    // The claim is re-read after the answer: the pane may have moved while the
    // engine was working. The outcome is still this request's, but a surface must
    // not paint it onto the conversation the window now shows.
    const state = claim();

    if (state === "moved") {
      log("modCommand.claimMoved", { command: request.declaration.id });
    }

    return { ok: true, outcome, claim: state };
  };

  deps.ipc.handle(MOD_COMMAND_RUN_CHANNEL, listener);

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(MOD_COMMAND_RUN_CHANNEL);
  };
}
