/**
 * The renderer route over the shell's memory store.
 *
 * The shared memory action owns what a memory operation is: the file tree, the
 * path normalisation, which refusals mean "no such file", and how a truncated
 * read is marked. What it cannot own is the caller. Every tab of one window
 * arrives over the same `event.sender`, so a request naming its own agent could
 * read or delete another agent's memory. This module is the attribution: the
 * claim the pane's own bind issued is re-resolved through the same ledger and
 * pane registry every other route uses, and the agent scope handed to the action
 * is built from that verified claim, never from the page. No second scope rule
 * exists here; the claim is the whole fact, as it is for the write routes beside
 * this one.
 *
 * The route is the seam, not the work. Decoding, claim verification and the path
 * precondition live here; the two halves of the action live in
 * `memory-ipc-reads.ts` (list, read, history, ref) and `memory-ipc-writes.ts`
 * (write, delete, and the confirmation rule that lets them run), so a reader
 * looking for what one operation sends or reads opens the half it belongs to.
 *
 * Writes are explicit twice over. The operation is a required member, so a
 * payload carrying only a path or a body is refused rather than inferred into a
 * write, and the two mutating operations also require the page's own
 * `confirm: true`. A misspelled flag leaves the store untouched.
 *
 * The path is checked before the send even though the action owns the rule: a
 * refusal from the engine does not undo a delete that already left. Only the
 * shapes that cannot name a file inside the root are refused -- absolute, drive
 * letter, leading separator, `..` segment, control character -- and the value
 * travels as written, because the action owns the spelling it finally sends.
 *
 * A success is a reading, and an empty list is a successful reading rather than
 * a refusal. A failure is one code: `not-found` / `permission-denied` where a
 * reader can act, `refused` with the engine's sentence, `timeout`,
 * `disconnected`, `unreadable-answer`, `transport-failed`. `engineText` carries
 * the engine's own words and is never parsed. After the action settles the claim
 * is re-resolved: an answer that outlived its pane is `stale`, never painted
 * onto the pane now on screen.
 *
 * The capability name is deliberately absent here: a capability-shaped literal
 * in a shell module is the wiring smell the capability gate rejects. The wiring
 * composes the shared action and passes its six functions in, which keeps this
 * route testable without Electron, the client data plane or the command layer.
 */

import {
  isMemoryEncoding,
  runReadOperation,
  type MemoryReadPorts,
  type MemoryReadReply,
  type MemoryReadRequest,
  type MemoryReadSettled,
} from "./memory-ipc-reads.js";
import {
  confirmedMutation,
  NOT_CONFIRMED_TEXT,
  runWriteOperation,
  type MemoryWritePorts,
  type MemoryWriteReply,
  type MemoryWriteRequest,
  type MemoryWriteSettled,
} from "./memory-ipc-writes.js";
import {
  isMemoryLifecycleOperation,
  lifecycleRequiresConfirmation,
  runMemoryLifecycleOperation,
  type MemoryLifecyclePorts,
} from "./memory-lifecycle-ipc.js";
import type {
  MemoryLifecycleOperation,
  MemoryLifecycleRunOutcome,
  MemoryResetRunPlan,
} from "../../shared/channels/memory.js";

export type {
  MemoryActionOutcome,
  MemoryCommitDiffActionRequest,
  MemoryCommitDiffReadingView,
  MemoryEncoding,
  MemoryFileAtRefActionRequest,
  MemoryFileAtRefReadingView,
  MemoryFileReadingView,
  MemoryHistoryActionRequest,
  MemoryHistoryReadingView,
  MemoryListActionRequest,
  MemoryListReadingView,
  MemoryReadActionRequest,
} from "./memory-ipc-reads.js";

export type {
  MemoryDeleteActionRequest,
  MemoryDeleteReceiptView,
  MemoryWriteActionRequest,
  MemoryWriteReceiptView,
} from "./memory-ipc-writes.js";

/**
 * The one channel this route answers on.
 *
 * The wiring must add this name to the shared channel catalogue and its preload
 * allowlist; a second literal there is how a route that works here fails
 * silently from the page.
 */
export const MEMORY_IPC_CHANNEL = "bridge:control.memory.run" as const;

/** Longest agent id, conversation id or claim token this route accepts. */
const MAX_ID_CHARS = 512;

/** Longest path this route accepts; the store's own bound is the same order. */
const MAX_PATH_CHARS = 4096;

/** Longest ref this route accepts; the store's own bound is the same order. */
const MAX_REF_CHARS = 256;

/** Longest commit message this route accepts; the store's own bound is the same. */
const MAX_COMMIT_MESSAGE_CHARS = 4096;

/** Control characters and the drive-letter colon: not part of a relative path. */
const PATH_INVALID_PATTERN = /[\u0000-\u001f\u007f:]/;

/** The six file operations the route answers, as the page spells them. */
export const MEMORY_FILE_OPERATIONS = [
  "list",
  "read",
  "write",
  "delete",
  "history",
  "file-at-ref",
  "commit-diff",
] as const;

/** The nine store-lifecycle operations the same route answers. */
export const MEMORY_LIFECYCLE_OPERATIONS = [
  "enable",
  "disable",
  "sync",
  "plan-reset",
  "reset",
  "remote-status",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const;

/** Every operation the route answers. */
export const MEMORY_OPERATIONS = [
  ...MEMORY_FILE_OPERATIONS,
  ...MEMORY_LIFECYCLE_OPERATIONS,
] as const;

/** One operation from {@link MEMORY_OPERATIONS}. */
export type MemoryOperation = (typeof MEMORY_OPERATIONS)[number];

/** The six action functions this route drives, split by which half owns them. */
export type MemoryActionPorts = MemoryReadPorts & MemoryWritePorts;

/* ------------------------------------------------------------------------- */
/* What the page states                                                      */
/* ------------------------------------------------------------------------- */

/** The claim a pane presents: the token and the pair it was issued for. */
export interface MemoryClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The members every operation carries. */
interface MemoryRequestBase {
  readonly claim: MemoryClaim;
  /** The page's explicit action; only `true` is a confirmation. */
  readonly confirmed: boolean;
}

/** One decoded lifecycle request: the operation and, when it needs one, its input. */
export interface MemoryLifecycleIpcRequest extends MemoryRequestBase {
  readonly operation: MemoryLifecycleOperation;
  /** The URL a `remote-set` stores. */
  readonly url?: string;
  /** The plan a `reset` was confirmed with. */
  readonly plan?: unknown;
}

/** One decoded request, per operation. */
export type MemoryIpcRequest =
  (MemoryRequestBase & (MemoryReadRequest | MemoryWriteRequest)) | MemoryLifecycleIpcRequest;

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** The failure codes this route can answer with. */
export const MEMORY_FAILURE_CODES = [
  /** The payload is not a memory operation with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** A write or a delete the page did not ask for as an explicit action. */
  "not-confirmed",
  /** The path is not a relative path at all. */
  "invalid-path",
  /** The path is absolute or climbs out of the memory root. */
  "outside-root",
  /** The engine answered that no such file exists. */
  "not-found",
  /** The engine answered that the operation is not permitted. */
  "permission-denied",
  /** The file is not UTF-8 text and was read as one anyway. */
  "binary-file",
  /** The engine refused for another reason; its sentence travels as `engineText`. */
  "refused",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the operation on. */
  "disconnected",
  /** The answer arrived but could not be read as its operation's reading. */
  "unreadable-answer",
  /** The action itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the operation was out; the answer is not delivered. */
  "stale",
  /** This build has no store-lifecycle route mounted. */
  "unsupported",
  /** The host could not copy the store before a reset; nothing was reset. */
  "backup-failed",
  /** The pre-reset copy exists but could not be read back; nothing was reset. */
  "backup-unreadable",
  /** The store changed after the reset was confirmed; nothing was reset. */
  "target-changed",
] as const;

/** One failure code from {@link MEMORY_FAILURE_CODES}. */
export type MemoryFailureCode = (typeof MEMORY_FAILURE_CODES)[number];

/** One refusal, with the engine's own words when it wrote any. */
export interface MemoryFailureReply {
  readonly ok: false;
  readonly code: MemoryFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's own sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/** One settled lifecycle request's facts. */
export interface MemoryLifecycleIpcSuccess {
  readonly ok: true;
  readonly operation: MemoryLifecycleOperation;
  readonly outcome: MemoryLifecycleRunOutcome;
}

/** One reset plan, which changes nothing. */
export interface MemoryResetPlanIpcSuccess {
  readonly ok: true;
  readonly operation: "plan-reset";
  readonly plan: MemoryResetRunPlan;
}

/** One answer: the reading for the operation that was asked, or a refusal. */
export type MemoryIpcReply =
  | MemoryReadReply
  | MemoryWriteReply
  | MemoryLifecycleIpcSuccess
  | MemoryResetPlanIpcSuccess
  | MemoryFailureReply;

/* ------------------------------------------------------------------------- */
/* What the process supplies                                                 */
/* ------------------------------------------------------------------------- */

/** The slice of `ipcMain` this route needs, so a test can pass a fake. */
export interface MemoryIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The sender identity and document generation, read from the sender itself. */
export interface MemorySenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The one pane-claim lookup this route needs. */
export interface MemoryClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** What the route needs from the process that owns it. */
export interface MemoryIpcDeps {
  /** Electron's `ipcMain`, or a fake with the same pair. */
  readonly ipc: MemoryIpcMain;
  /** The claims this process has verified, keyed by sender and document. */
  readonly bindings: MemoryClaimRegistry;
  /** The sender identity and document generation, read from the sender itself. */
  readonly ledger: MemorySenderLedger;
  /** The shared memory action, composed by the wiring over a naming sender. */
  readonly memory: MemoryActionPorts;
  /**
   * The store-lifecycle functions, composed by the wiring. Absent means this
   * build mounts none of them, and every lifecycle operation is refused rather
   * than answered with a reading that never existed.
   */
  readonly lifecycle?: MemoryLifecyclePorts;
  /** Diagnostic sink; never receives a path, a body or a claim. */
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
 * A non-blank, length-bounded string, or `null`. The value is returned as sent:
 * trimming an id would change what the caller asked for.
 *
 * @param value the value to read @param max the inclusive length ceiling
 * @returns the string, or `null`
 */
function textOf(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() !== "" && value.length <= max ? value : null;
}

/**
 * Read one optional string member.
 *
 * @param raw the payload @param key the member's spelling @param max the ceiling
 * @returns the value, `undefined` when absent, or `null` when unusable
 */
function optionalText(
  raw: Record<string, unknown>,
  key: string,
  max: number,
): string | undefined | null {
  const value = raw[key];

  if (value === undefined) return undefined;

  return typeof value === "string" && value.length <= max ? value : null;
}

/**
 * Read the claim a request presents. All three members are required: a token
 * without its pair is not a claim, and the pair is what the binding is compared
 * against.
 *
 * @param value the request's `claim` field @returns the claim, or `null`
 */
function readClaim(value: unknown): MemoryClaim | null {
  if (!isRecord(value)) return null;

  const token = textOf(value["token"], MAX_ID_CHARS);
  const agentId = textOf(value["agentId"], MAX_ID_CHARS);
  const conversationId = textOf(value["conversationId"], MAX_ID_CHARS);

  if (token === null || agentId === null || conversationId === null) return null;

  return { token, agentId, conversationId };
}

/**
 * Read the page's explicit-action flag. Only a literal boolean is accepted:
 * `"yes"` must not confirm a delete.
 *
 * @param raw the payload @returns the flag, or `null` for the wrong type
 */
function readConfirm(raw: Record<string, unknown>): boolean | null {
  const confirm = raw["confirm"];

  if (confirm === undefined) return false;

  return typeof confirm === "boolean" ? confirm : null;
}

/**
 * Decode one lifecycle payload.
 *
 * A `remote-set` needs its URL as text; a `reset` carries the plan it was shown
 * as an untrusted value, which the lifecycle half re-reads before it reaches the
 * backup flow. Every other verb is the base members alone.
 *
 * @param base the claim and the confirmation flag
 * @param operation the decoded operation
 * @param raw the payload
 * @returns the request, or `null` when a required member is unreadable
 */
function readLifecycleRequest(
  base: MemoryRequestBase,
  operation: MemoryLifecycleOperation,
  raw: Record<string, unknown>,
): MemoryLifecycleIpcRequest | null {
  if (operation === "remote-set") {
    const url = raw["url"];
    return typeof url === "string" ? { ...base, operation, url } : null;
  }
  if (operation === "reset") return { ...base, operation, plan: raw["plan"] };
  return { ...base, operation };
}

/**
 * Decode one renderer payload into a memory request.
 *
 * Pure and total: any object is either a request or `null`. Unknown members are
 * ignored rather than refused -- a page may grow a field before this route knows
 * it -- but a known member of the wrong type is a caller bug and refuses the
 * whole request. Nothing about scope is read here: the claim carries identity.
 *
 * @param raw what `invoke` delivered @returns the decoded request, or `null`
 */
export function readMemoryIpcRequest(raw: unknown): MemoryIpcRequest | null {
  if (!isRecord(raw)) return null;

  const operation = raw["operation"];

  if (typeof operation !== "string") return null;
  if (!(MEMORY_OPERATIONS as readonly string[]).includes(operation)) return null;

  const claim = readClaim(raw["claim"]);

  if (claim === null) return null;

  const confirmed = readConfirm(raw);

  if (confirmed === null) return null;

  const base = { claim, confirmed };

  if (isMemoryLifecycleOperation(operation)) {
    return readLifecycleRequest(base, operation, raw);
  }

  const encoding = raw["encoding"];

  if (encoding !== undefined && !isMemoryEncoding(encoding)) return null;

  switch (operation) {
    case "list": {
      const includeReferences = raw["include_references"];

      if (includeReferences !== undefined && typeof includeReferences !== "boolean") return null;

      return {
        ...base,
        operation: "list",
        ...(includeReferences === undefined ? {} : { includeReferences }),
      };
    }
    case "read": {
      const path = textOf(raw["path"], MAX_PATH_CHARS);

      if (path === null) return null;

      return { ...base, operation: "read", path, ...(encoding === undefined ? {} : { encoding }) };
    }
    case "write": {
      const path = textOf(raw["path"], MAX_PATH_CHARS);
      const content = raw["content"];
      const commitMessage = optionalText(raw, "commit_message", MAX_COMMIT_MESSAGE_CHARS);

      // An empty file is a legitimate write; a non-string is not.
      if (path === null || typeof content !== "string" || commitMessage === null) return null;

      return {
        ...base,
        operation: "write",
        path,
        content,
        ...(encoding === undefined ? {} : { encoding }),
        ...(commitMessage === undefined ? {} : { commitMessage }),
      };
    }
    case "delete": {
      const path = textOf(raw["path"], MAX_PATH_CHARS);
      const commitMessage = optionalText(raw, "commit_message", MAX_COMMIT_MESSAGE_CHARS);

      if (path === null || commitMessage === null) return null;

      return {
        ...base,
        operation: "delete",
        path,
        ...(commitMessage === undefined ? {} : { commitMessage }),
      };
    }
    case "history": {
      const filePath = optionalText(raw, "file_path", MAX_PATH_CHARS);
      const limit = raw["limit"];

      if (filePath === null) return null;
      if (limit !== undefined && (typeof limit !== "number" || !Number.isFinite(limit)))
        return null;

      return {
        ...base,
        operation: "history",
        ...(filePath === undefined ? {} : { filePath }),
        ...(limit === undefined ? {} : { limit }),
      };
    }
    case "commit-diff": {
      const sha = textOf(raw["sha"], MAX_REF_CHARS);

      if (sha === null) return null;

      return { ...base, operation: "commit-diff", sha };
    }
    default: {
      const path = textOf(raw["path"], MAX_PATH_CHARS);
      const ref = textOf(raw["ref"], MAX_REF_CHARS);

      if (path === null || ref === null) return null;

      return { ...base, operation: "file-at-ref", path, ref };
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Claim verification                                                        */
/* ------------------------------------------------------------------------- */

/** The pair one verified claim names. */
interface VerifiedPane {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What one presented claim verified to. */
type ClaimVerdict =
  | { readonly kind: "verified"; readonly binding: VerifiedPane }
  | { readonly kind: "not-claimed" }
  | { readonly kind: "mismatch" };

/**
 * Re-resolve one presented claim.
 *
 * The sender comes from the event, never the payload: a renderer that named its
 * own sender key could present another window's claims. A claim that does not
 * resolve is `not-claimed` (the pane must bind again); one that resolves to
 * another pair is `mismatch`. A ledger that throws is a refusal here.
 *
 * @param deps the ports @param sender the event's sender @param claim the claim
 * @returns what the claim verified to
 */
function verifyClaim(deps: MemoryIpcDeps, sender: unknown, claim: MemoryClaim): ClaimVerdict {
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
 * Whether the claim that asked has moved since it was verified.
 *
 * Re-read through the ledger's current generation, so a reload or an engine
 * handover (which revokes every claim) counts as a move without this route
 * tracking either fact.
 *
 * @param deps the ports @param sender the event's sender @param claim the claim
 * @param binding the pair verified before the send
 * @returns `true` when the answer must not reach the current pane
 */
function claimMoved(
  deps: MemoryIpcDeps,
  sender: unknown,
  claim: MemoryClaim,
  binding: VerifiedPane,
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
/* The path precondition                                                     */
/* ------------------------------------------------------------------------- */

/** Why a path was refused before the action was reached. */
export type MemoryPathProblem = "empty" | "too-long" | "invalid" | "absolute" | "escaping";

/**
 * Check whether one value can name a file inside the memory root.
 *
 * Only the shapes that cannot name one are refused, and the value is not
 * rewritten, so the action keeps its authority over the spelling it sends. Both
 * separators count, because a page on either host may send either.
 *
 * @param value the path the page stated @returns the problem, or `null`
 */
export function memoryPathProblem(value: string): MemoryPathProblem | null {
  if (value.trim() === "") return "empty";
  if (value.length > MAX_PATH_CHARS) return "too-long";

  // The absolute shapes are read first: a drive letter also carries the colon
  // that no relative path may contain, and "absolute" is the useful report.
  if (value.startsWith("/") || value.startsWith("\\") || /^[A-Za-z]:/.test(value)) {
    return "absolute";
  }

  if (PATH_INVALID_PATTERN.test(value)) return "invalid";

  for (const segment of value.split(/[\\/]+/)) {
    if (segment === "..") return "escaping";
  }

  return null;
}

/* ------------------------------------------------------------------------- */
/* The answer                                                                */
/* ------------------------------------------------------------------------- */

/** One refusal with an English detail and no engine text. */
function refusal(
  code: MemoryFailureCode,
  detail: string,
  engineText: string | null = null,
): MemoryFailureReply {
  return { ok: false, code, detail, engineText };
}

/**
 * Map one failed outcome to this route's code.
 *
 * `engineText` is filled only where the action's sentence is the engine's own
 * words; a local refusal keeps its sentence in `detail` and leaves it silent.
 *
 * @param code the action's failure code @param message its sentence
 * @returns the reply
 */
function mapFailure(code: string, message: string): MemoryFailureReply {
  switch (code) {
    case "outside-root":
      return refusal("outside-root", message);
    case "not-found":
      return refusal("not-found", "the memory file does not exist", message);
    case "permission-denied":
      return refusal("permission-denied", "the memory store refused this operation", message);
    case "refused":
      return refusal("refused", "the engine refused the memory operation", message);
    case "REJECTED":
      return refusal("refused", "the engine refused the command", message);
    case "invalid-request":
      return refusal("invalid-request", message);
    case "binary-file":
      return refusal("binary-file", message);
    case "unreadable-answer":
      return refusal("unreadable-answer", message);
    case "transport-failed":
      return refusal("transport-failed", message);
    case "backup-failed":
      return refusal("backup-failed", "the backup before the reset could not be created", message);
    case "backup-unreadable":
      return refusal("backup-unreadable", "the backup could not be read back", message);
    case "target-changed":
      return refusal("target-changed", "the memory store changed after the confirmation");
    case "unsupported":
      return refusal("unsupported", message);
    case "TIMEOUT":
      return refusal("timeout", message);
    case "NOT_CONNECTED":
    case "SEND_FAILED":
      return refusal("disconnected", message);
    default:
      // An engine code this route does not classify is still a refusal: the
      // action already wrote a sentence, and the code stays in its message.
      return refusal("refused", message);
  }
}

/**
 * Turn one half's settled answer into the page's reply.
 *
 * @param settled what the read or write half settled to
 * @returns the reply
 */
function settledReply(settled: MemoryReadSettled | MemoryWriteSettled): MemoryIpcReply {
  switch (settled.kind) {
    case "answered":
      return settled.reply;
    case "unreadable":
      return refusal("unreadable-answer", settled.detail);
    default:
      return mapFailure(settled.failure.code, settled.failure.message);
  }
}

/**
 * Run one operation once and classify what happened.
 *
 * One attempt, no retry: a silent retry on a read is a second scan and on a write
 * a second mutation the page did not ask for. A throwing action is
 * `transport-failed`; every foreseeable failure is a value.
 *
 * @param deps the host ports
 * @param request the decoded page request
 * @param binding the verified claim
 * @returns the reply before the late-answer re-check
 */
async function runOperation(
  deps: MemoryIpcDeps,
  request: MemoryIpcRequest,
  binding: VerifiedPane,
): Promise<MemoryIpcReply> {
  try {
    if (isLifecycleRequest(request)) {
      if (deps.lifecycle === undefined) {
        return refusal("unsupported", "this build mounts no memory store-lifecycle route");
      }

      const run = await runMemoryLifecycleOperation(
        deps.lifecycle,
        request.operation,
        { url: request.url, plan: request.plan },
        binding.agentId,
      );

      return lifecycleReply(run);
    }

    switch (request.operation) {
      case "write":
      case "delete":
        return settledReply(await runWriteOperation(deps.memory, request, binding.agentId));
      default:
        return settledReply(await runReadOperation(deps.memory, request, binding.agentId));
    }
  } catch {
    return refusal("transport-failed", "the memory action failed before it could answer");
  }
}

/* ------------------------------------------------------------------------- */
/* The route                                                                 */
/* ------------------------------------------------------------------------- */

/**
 * Whether one decoded request addresses the store's lifecycle.
 *
 * @param request the decoded request
 * @returns whether it is a lifecycle request
 */
function isLifecycleRequest(request: MemoryIpcRequest): request is MemoryLifecycleIpcRequest {
  return isMemoryLifecycleOperation(request.operation);
}

/**
 * Whether one request carries the confirmation its operation requires.
 *
 * A file write and a delete carry it, and so does every lifecycle verb that
 * changes the store; reads, the reset preview and the ordinary file reads do not.
 *
 * @param request the decoded request
 * @returns whether the request may run
 */
function confirmedOperation(request: MemoryIpcRequest): boolean {
  if (isLifecycleRequest(request)) {
    return lifecycleRequiresConfirmation(request.operation) ? request.confirmed : true;
  }

  return confirmedMutation(request);
}

/**
 * Turn one lifecycle answer into the route's reply.
 *
 * @param run what the lifecycle half settled to
 * @returns the reply
 */
function lifecycleReply(
  run: Awaited<ReturnType<typeof runMemoryLifecycleOperation>>,
): MemoryIpcReply {
  switch (run.kind) {
    case "outcome":
      return { ok: true, operation: run.operation, outcome: run.outcome };
    case "plan":
      return { ok: true, operation: run.operation, plan: run.plan };
    default:
      return mapFailure(run.code, run.message);
  }
}

const BAD_REQUEST_TEXT = "the request is not a memory operation with a readable claim";
const NOT_CLAIMED_TEXT = "the request presents no current pane claim";
const CLAIM_MISMATCH_TEXT = "the claim does not name the agent it was issued for";
const INVALID_PATH_TEXT = "the path is not a relative file name";
const OUTSIDE_ROOT_TEXT = "the path is outside the memory root";
const STALE_TEXT = "the agent changed while the memory operation was running";

/** The route's handler, as a plain function over the injected ports. */
export type MemoryRoute = (event: unknown, raw?: unknown) => Promise<MemoryIpcReply>;

/**
 * The path a request states, if it states one at all.
 *
 * @param request the decoded request
 * @returns the path, or `undefined` when the operation reads no file
 */
function pathOf(request: MemoryIpcRequest): string | undefined {
  if (isLifecycleRequest(request)) return undefined;

  switch (request.operation) {
    case "list":
    case "commit-diff":
      return undefined;
    case "history":
      return request.filePath;
    default:
      return request.path;
  }
}

/**
 * Build the route over the injected ports.
 *
 * Pure composition: no Electron, no IPC registration and no module state, so a
 * test can drive it with a fake event and a fake action, and the shell can
 * register it on whatever `ipcMain` it holds.
 *
 * @param deps the host ports @returns the handler the channel answers with
 */
export function createMemoryRoute(deps: MemoryIpcDeps): MemoryRoute {
  const log = deps.log ?? ((): void => undefined);

  return async (event, raw) => {
    const request = readMemoryIpcRequest(raw);

    if (request === null) {
      log("memory.bad-request");

      return refusal("invalid-request", BAD_REQUEST_TEXT);
    }

    const sender = isRecord(event) ? event["sender"] : null;
    const verdict = verifyClaim(deps, sender, request.claim);

    if (verdict.kind === "not-claimed") {
      log("memory.claim-refused");

      return refusal("not-claimed", NOT_CLAIMED_TEXT);
    }

    if (verdict.kind === "mismatch") {
      log("memory.claim-mismatch");

      return refusal("claim-mismatch", CLAIM_MISMATCH_TEXT);
    }

    // A write, a delete or a store-lifecycle write is a mutation; it happens
    // only when the page said so.
    if (!confirmedOperation(request)) {
      log("memory.not-confirmed", { operation: request.operation });

      return refusal("not-confirmed", NOT_CONFIRMED_TEXT);
    }

    const path = pathOf(request);

    if (path !== undefined) {
      const problem = memoryPathProblem(path);

      if (problem !== null) {
        log("memory.path-refused", { operation: request.operation, problem });

        return problem === "escaping" || problem === "absolute"
          ? refusal("outside-root", OUTSIDE_ROOT_TEXT)
          : refusal("invalid-path", INVALID_PATH_TEXT);
      }
    }

    const reply = await runOperation(deps, request, verdict.binding);

    // The answer belongs to the pane that asked. If that pane moved while the
    // operation was out, the reading is dropped rather than handed to the pane
    // now on screen; the surface is told to ask again.
    if (claimMoved(deps, sender, request.claim, verdict.binding)) {
      log("memory.stale", { operation: request.operation });

      return refusal("stale", STALE_TEXT);
    }

    return reply;
  };
}

/**
 * Register the channel and return the unregister.
 *
 * @param deps the `ipcMain` pair and the route's own ports
 * @returns an idempotent disposer; a second call removes nothing
 */
export function registerMemoryIpc(deps: MemoryIpcDeps): () => void {
  const route = createMemoryRoute(deps);

  deps.ipc.handle(MEMORY_IPC_CHANNEL, (event, raw) => route(event, raw));

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(MEMORY_IPC_CHANNEL);
  };
}
