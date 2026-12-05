/**
 * The renderer route over the shell's scheduled-task data plane: the channel,
 * the claim that decides whose tasks the operation touches, and the one rule the
 * operations module cannot own -- an answer that outlived the pane that asked.
 *
 * ## Why the route is separate from the tasks themselves
 *
 * The shared action owns what a schedule operation is: the request bodies, the
 * reply decoding, which refusals mean "no such task", and the read-back contract
 * a page follows after a write. What it cannot own is the caller. Every tab of
 * one window arrives over the same `event.sender`, so a request that named its
 * own agent could read or clear another agent's tasks. This module is the
 * attribution: the claim the pane's own bind issued is re-resolved through the
 * same ledger and pane registry every other route uses, and the agent scope
 * handed to the action is built from that verified claim, never from the page.
 * No second scope rule exists here; the claim is the whole fact.
 *
 * ## What lives where
 *
 * This module owns the channel name, the untrusted-request decoder, claim
 * verification, the late-answer re-check and the IPC registration. The work each
 * operation does -- the action port, the create/update decoders, the ownership
 * pre-read and the trigger receipt rule -- lives in `schedule-ipc-answers.ts`.
 * The failure vocabulary and its classifiers live in `schedule-ipc-failures.ts`,
 * which is the table the renderer's transport and the page's mapping layer pin
 * their own copies against.
 *
 * ## Why the answer is re-checked before it is returned
 *
 * A read or a write can outlive the claim that asked for it: the pane re-binds,
 * the renderer reloads, or the reader switches conversation. The route
 * re-resolves the claim after the operation settles and answers `stale` instead
 * of delivering the reading or the receipt, so a late list can never be painted
 * onto another conversation.
 *
 * ## Why the capability name is absent
 *
 * A capability-shaped literal in a shell module is the wiring smell the
 * capability gate rejects. This route takes an action port instead of a command
 * client: the wiring composes the shared schedule actions and passes them here,
 * which keeps this file testable without Electron, the command layer or the
 * client data plane.
 */

import {
  runOperation,
  SCHEDULE_OPERATIONS,
  type ScheduleActionOutcome,
  type ScheduleActionPorts,
  type ScheduleBinding,
  type ScheduleClaim,
  type ScheduleDeleteAllReading,
  type ScheduleIpcReply,
  type ScheduleIpcRequest,
  type ScheduleOperation,
} from "./schedule-ipc-answers.js";
import {
  BAD_REQUEST_TEXT,
  CLAIM_MISMATCH_TEXT,
  NOT_CLAIMED_TEXT,
  STALE_TEXT,
  refusal,
} from "./schedule-ipc-failures.js";
import type {
  ScheduleActionFailure,
  ScheduleIpcFailureCode,
  ScheduleIpcFailureReply,
} from "./schedule-ipc-failures.js";
import { SCHEDULE_IPC_FAILURE_CODES } from "./schedule-ipc-failures.js";

/* The public surface the wiring and the route's tests import. */
export {
  SCHEDULE_IPC_FAILURE_CODES,
  SCHEDULE_OPERATIONS,
  type ScheduleActionFailure,
  type ScheduleActionOutcome,
  type ScheduleActionPorts,
  type ScheduleDeleteAllReading,
  type ScheduleIpcFailureCode,
  type ScheduleIpcFailureReply,
  type ScheduleIpcReply,
  type ScheduleIpcRequest,
  type ScheduleOperation,
};

/**
 * The one channel this route answers on.
 *
 * Declared here so this file compiles and is testable on its own; the shell's
 * wiring must add the same name to the shared channel catalogue and its preload
 * allowlist, and that catalogue is the place it should finally live. A second
 * literal in the preload or the renderer is how a route that works in the main
 * process fails silently from the page.
 */
export const SCHEDULE_RUN_IPC_CHANNEL = "bridge:control.schedule.run" as const;

/** Longest agent id, conversation id, claim token or task id this route accepts. */
const MAX_ID_CHARS = 512;

/**
 * Longest typed create line this route accepts.
 *
 * A line carries a prompt or a command plus its flags, and the create body caps
 * free text at 8192 characters; this ceiling leaves room for the flag text around
 * it and still bounds what one renderer can ask the process to parse.
 */
const MAX_LINE_CHARS = 16384;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface ScheduleIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender identity and document generation, read from the sender itself. */
export interface ScheduleSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this route needs. */
export interface ScheduleClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** What the route needs from the process that owns it. */
export interface ScheduleIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: ScheduleIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: ScheduleClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: ScheduleSenderLedger;
  /** The shared schedule action, composed by the wiring over its own port. */
  readonly schedule: ScheduleActionPorts;
  /** Diagnostic sink; never receives a task id, a body or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/* ------------------------------------------------------------------------- */
/* Reading untrusted values                                                  */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A non-blank, length-bounded string, or `null`.
 *
 * The value is returned as sent: trimming an id would change what the caller
 * asked for. Whitespace-only counts as absent.
 *
 * @param value the value to read
 * @param max the length ceiling, inclusive
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * Read the claim a request presents. All three members are required: a token
 * without its pair is not a claim, and the pair is what the binding is compared
 * against.
 *
 * @param value the request's `claim` field
 * @returns the claim, or `null`
 */
function readClaim(value: unknown): ScheduleClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/** @param value any value @returns whether it is a known operation */
function isOperation(value: unknown): value is ScheduleOperation {
  return typeof value === "string" && (SCHEDULE_OPERATIONS as readonly string[]).includes(value);
}

/**
 * Read one run-history page size: the engine accepts `1..200`.
 *
 * @param value the payload's `limit` member
 * @returns the size, `undefined` when absent, or `null` when unusable
 */
function pageLimitOf(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;

  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 200
    ? value
    : null;
}

/**
 * Read one run-history page offset: a non-negative integer.
 *
 * @param value the payload's `offset` member
 * @returns the offset, `undefined` when absent, or `null` when unusable
 */
function pageOffsetOf(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;

  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Decode one renderer payload into a schedule request.
 *
 * Pure and total: any object is either a request or `null`. Unknown members are
 * ignored rather than refused -- a page may grow a field before this route knows
 * it -- but a known member of the wrong type is a caller bug and refuses the
 * whole request. Nothing about scope is read here: the claim carries identity.
 *
 * @param raw what `invoke` delivered
 * @returns the decoded request, or `null`
 */
export function readScheduleIpcRequest(raw: unknown): ScheduleIpcRequest | null {
  if (!isRecord(raw)) return null;

  const operation = raw["operation"];

  if (!isOperation(operation)) return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  const base = { claim };

  switch (operation) {
    case "list": {
      const conversationId = raw["conversationId"];

      if (conversationId !== undefined) {
        const id = textOf(conversationId, MAX_ID_CHARS);

        if (id === null) return null;

        return { ...base, operation: "list", conversationId: id };
      }

      return { ...base, operation: "list" };
    }
    case "get":
    case "trigger":
    case "pause":
    case "resume":
    case "delete": {
      const taskId = textOf(raw["taskId"], MAX_ID_CHARS);

      if (taskId === null) return null;

      return { ...base, operation, taskId };
    }
    case "runs": {
      const taskId = textOf(raw["taskId"], MAX_ID_CHARS);

      if (taskId === null) return null;

      const limit = pageLimitOf(raw["limit"]);
      const offset = pageOffsetOf(raw["offset"]);
      const runId = raw["runId"] === undefined ? undefined : textOf(raw["runId"], MAX_ID_CHARS);

      if (limit === null || offset === null || runId === null) return null;

      return {
        ...base,
        operation: "runs",
        taskId,
        ...(limit === undefined ? {} : { limit }),
        ...(offset === undefined ? {} : { offset }),
        ...(runId === undefined ? {} : { runId }),
      };
    }
    case "deleteAll":
      return { ...base, operation: "deleteAll" };
    case "create": {
      const line = textOf(raw["line"], MAX_LINE_CHARS);

      if (line === null) return null;

      return { ...base, operation: "create", line };
    }
    case "add":
    case "update": {
      const body = raw["body"];

      if (!isRecord(body)) return null;

      return { ...base, operation, body };
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** What one presented claim verified to. */
type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: ScheduleBinding }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * Re-resolve one presented claim.
 *
 * The sender is read from the event, never from the payload. A claim that does
 * not resolve is `not-claimed` (the pane must bind again); one that resolves to
 * another pair is `mismatch` (the reader may have switched panes). A registry or
 * ledger that throws is treated as a refusal here.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender, as delivered
 * @param claim the claim the page presented
 * @returns what the claim verified to
 */
function verifyClaim(deps: ScheduleIpcDeps, sender: unknown, claim: ScheduleClaim): ClaimVerdict {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return { kind: "not-claimed" };

    const binding = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    if (binding === null) return { kind: "not-claimed" };

    if (binding.agentId !== claim.agentId || binding.conversationId !== claim.conversationId) {
      return { kind: "mismatch" };
    }

    return {
      kind: "verified",
      binding: { agentId: binding.agentId, conversationId: binding.conversationId },
    };
  } catch {
    return { kind: "not-claimed" };
  }
}

/**
 * Whether the claim that asked for an answer has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without the route
 * tracking either fact itself.
 *
 * @param deps the ledger and registry
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to before the send
 * @returns `true` when the answer must not be delivered to the current pane
 */
function claimMoved(
  deps: ScheduleIpcDeps,
  sender: unknown,
  claim: ScheduleClaim,
  binding: ScheduleBinding,
): boolean {
  try {
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) return true;

    const current = deps.bindings.resolve(senderKey, deps.ledger.generationOf(sender), claim.token);

    return (
      current === null ||
      current.agentId !== binding.agentId ||
      current.conversationId !== binding.conversationId
    );
  } catch {
    return true;
  }
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Finish one route: re-check the claim, then deliver or drop.
 *
 * The re-check runs whatever the operation answered -- a reading, a receipt, or
 * a failure -- because all three belong to the pane that asked, and the pane on
 * screen now is not necessarily that one.
 *
 * @param deps the host ports
 * @param sender the event's sender
 * @param claim the presented claim
 * @param binding the pair the claim verified to
 * @param reply the answer to deliver
 * @param logCode the code to log if the pane moved
 * @returns the reply, or `stale`
 */
function delivered(
  deps: ScheduleIpcDeps,
  sender: unknown,
  claim: ScheduleClaim,
  binding: ScheduleBinding,
  reply: ScheduleIpcReply,
  logCode: string,
): ScheduleIpcReply {
  if (claimMoved(deps, sender, claim, binding)) {
    (deps.log ?? ((): void => undefined))(logCode);

    return refusal("stale", STALE_TEXT);
  }

  return reply;
}

/** The route's handler, as a plain function over the injected ports. */
export type ScheduleRoute = (event: unknown, raw?: unknown) => Promise<ScheduleIpcReply>;

/**
 * Build the route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports
 * @returns the handler the channel answers with
 */
export function createScheduleRoute(deps: ScheduleIpcDeps): ScheduleRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readScheduleIpcRequest(raw);

    if (request === null) {
      log("schedule.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("schedule.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("schedule.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    const reply = await runOperation(deps.schedule, request, verdict.binding);

    return delivered(deps, sender, request.claim, verdict.binding, reply, "schedule.stale");
  };
}

/**
 * Register the channel and return the unregister.
 *
 * @param deps the `ipcMain` pair and the route's own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerScheduleIpc(deps: ScheduleIpcDeps): () => void {
  const route = createScheduleRoute(deps);

  deps.ipc.handle(SCHEDULE_RUN_IPC_CHANNEL, (event, raw) => route(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(SCHEDULE_RUN_IPC_CHANNEL);
  };
}
