/**
 * The renderer's calls into the memory route: the four reads, the two mutations,
 * and the pane claim that decides whose memory folder they touch.
 *
 * Why this is a module rather than a call site
 *   The page lists files, opens one, reads its history and, when the host allows
 *   it, writes or deletes. All seven paths are one channel and one payload shape;
 *   re-deriving them per page would make a second spelling of the route's
 *   vocabulary, which the preload's exact-string allowlist would refuse at the
 *   worst possible moment. This module is the single call site.
 *
 * Why the claim is given once, when the transport is built
 *   A claim is issued by one pane's bind and means nothing for another pane. The
 *   host that owns the pane builds the transport with the claim it verified, so a
 *   page action cannot name an agent of its own: the payload carries the whole
 *   scope fact and the main process re-resolves it through the same ledger every
 *   other route uses. A re-bind issues a new claim and therefore a new transport;
 *   this module never re-reads a claim it was not given.
 *
 * Why the payload is spelled the way the route decodes it
 *   The route's decoder reads `operation`, `path`, `content`, `encoding`,
 *   `commit_message`, `file_path`, `include_references`, `limit`, `ref`,
 *   `confirm` and `claim`. The members keep that spelling here, snake case
 *   included, because the decoder is the contract: a payload this module sends is
 *   a payload the route accepts, and a drift fails to compile at the call site.
 *
 * Why a mutation is refused before it is sent
 *   Writing and deleting change the folder's git history, so the route requires
 *   the page's own `confirm: true` and refuses anything less. This transport
 *   applies the same rule one step earlier: a request that did not carry the
 *   caller's literal `true` is answered locally and no byte moves. The flag is
 *   never defaulted, and a misspelled one cannot reach the store.
 *
 * Why every failure is a value
 *   A rejected bridge promise is a wiring fault (the channel is not allowed, or
 *   the preload did not load), and an unreadable answer is a contract violation.
 *   Neither is something a page can act on as an exception, so both are turned
 *   into the route's own classified failures. A failure the route classified is
 *   returned untouched, including the engine's own sentence.
 */

/** The one member of the preload surface this module uses. */
export interface MemoryBridgeSurface {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The claim one pane's bind issued: the token and the pair it was issued for. */
export interface MemoryPaneClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The two encodings the file commands accept. */
export type MemoryEncoding = "utf8" | "base64";

/**
 * The one channel this module invokes.
 *
 * The string must equal the constant the main-process route declares, because the
 * preload allowlist compares exact strings. The wiring that makes the route
 * reachable adds the name to the shared channel catalogue and its allowlist;
 * until it does, the transport test pins the literal to the route's own
 * declaration so a rename on either side is caught here.
 */
export const MEMORY_TRANSPORT_CHANNEL = "bridge:control.memory.run" as const;

/** The operations this transport can ask for, in the route's vocabulary. */
/**
 * The store-lifecycle operations the same channel answers.
 *
 * `plan-reset` is a read; the write verbs are refused locally unless the caller
 * confirmed them, exactly like a file write.
 */
export const MEMORY_LIFECYCLE_TRANSPORT_OPERATIONS = [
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

/** One lifecycle operation from {@link MEMORY_LIFECYCLE_TRANSPORT_OPERATIONS}. */
export type MemoryLifecycleTransportOperation =
  (typeof MEMORY_LIFECYCLE_TRANSPORT_OPERATIONS)[number];

export const MEMORY_TRANSPORT_OPERATIONS = [
  "list",
  "read",
  "write",
  "delete",
  "history",
  "file-at-ref",
  "commit-diff",
] as const;

/** One operation from {@link MEMORY_TRANSPORT_OPERATIONS}. */
export type MemoryOperation = (typeof MEMORY_TRANSPORT_OPERATIONS)[number];

/** One list request as the caller states it; the transport adds the claim. */
export interface MemoryListTransportRequest {
  /** Ask the store to include reference files as well. */
  readonly include_references?: boolean;
}

/** One file read request as the caller states it; the transport adds the claim. */
export interface MemoryReadTransportRequest {
  /** The folder-relative path; the store owns the spelling it finally sends. */
  readonly path: string;
  readonly encoding?: MemoryEncoding;
}

/** One write request as the caller states it; the transport adds the claim. */
export interface MemoryWriteTransportRequest {
  readonly path: string;
  readonly content: string;
  readonly encoding?: MemoryEncoding;
  readonly commit_message?: string;
  /**
   * The page's own confirmation. Only a literal `true` sends; omitted or `false`
   * is answered locally and nothing reaches the store. Never defaulted here.
   */
  readonly confirm?: boolean;
}

/** One delete request as the caller states it; the transport adds the claim. */
export interface MemoryDeleteTransportRequest {
  readonly path: string;
  readonly commit_message?: string;
  /**
   * The page's own confirmation. Only a literal `true` sends; omitted or `false`
   * is answered locally and nothing reaches the store. Never defaulted here.
   */
  readonly confirm?: boolean;
}

/** One history request as the caller states it; the transport adds the claim. */
export interface MemoryHistoryTransportRequest {
  /** Absent reads the whole tree. */
  readonly file_path?: string;
  /** The newest commits to read. */
  readonly limit?: number;
}

/** One ref read request as the caller states it; the transport adds the claim. */
export interface MemoryFileAtRefTransportRequest {
  readonly path: string;
  /** The revision the content is read at. */
  readonly ref: string;
}

/** One commit diff request as the caller states it; the transport adds the claim. */
export interface MemoryCommitDiffTransportRequest {
  readonly sha: string;
}

/**
 * The failure codes the route answers with.
 *
 * Restated here rather than imported because the renderer may not value-import a
 * main-process module. The transport test asserts this table equals the route's
 * own exported table, so a code added there cannot be silently classified as
 * unreadable here.
 */
export const MEMORY_TRANSPORT_FAILURE_CODES = [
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

/** One code from {@link MEMORY_TRANSPORT_FAILURE_CODES}. */
export type MemoryTransportFailureCode = (typeof MEMORY_TRANSPORT_FAILURE_CODES)[number];

/** One refusal with an English detail and the engine's own words when it wrote any. */
export interface MemoryTransportFailure {
  readonly ok: false;
  readonly code: MemoryTransportFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`; shown as text, never parsed. */
  readonly engineText: string | null;
}

/**
 * One answer: the reading for the operation that was asked, or a refusal.
 *
 * The reading is forwarded untouched: decoding it into the page's view shapes
 * belongs to the host, which may type-import the core package this surface may
 * not value-import. The transport only proves the answer is the operation's own
 * record, so a receipt can never be drawn as a listing.
 */
export type MemoryTransportReply<Operation extends MemoryOperation> =
  | { readonly ok: true; readonly operation: Operation; readonly reading: Record<string, unknown> }
  | MemoryTransportFailure;

/** What the transport needs; the bridge is `null` when the preload did not load. */
export interface MemoryTransportOptions {
  readonly bridge: MemoryBridgeSurface | null;
  /** The claim this pane's bind issued; every payload carries it. */
  readonly claim: MemoryPaneClaim;
  /** Diagnostic sink; codes only, never a path, a body or a claim. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The handle a host keeps for one pane. */
export interface MemoryTransport {
  /** Read the folder listing. Never rejects for a foreseeable failure. */
  list(request?: MemoryListTransportRequest): Promise<MemoryTransportReply<"list">>;
  /** Read one file. Never rejects for a foreseeable failure. */
  read(request: MemoryReadTransportRequest): Promise<MemoryTransportReply<"read">>;
  /** Write one file; refused locally unless the caller confirmed it. */
  write(request: MemoryWriteTransportRequest): Promise<MemoryTransportReply<"write">>;
  /** Delete one file; refused locally unless the caller confirmed it. */
  delete(request: MemoryDeleteTransportRequest): Promise<MemoryTransportReply<"delete">>;
  /** Read the commit history. Never rejects for a foreseeable failure. */
  history(request?: MemoryHistoryTransportRequest): Promise<MemoryTransportReply<"history">>;
  /** Read one file at one revision. Never rejects for a foreseeable failure. */
  fileAtRef(request: MemoryFileAtRefTransportRequest): Promise<MemoryTransportReply<"file-at-ref">>;
  /** Read unified diff for one commit. Optional for hosts/harnesses that only mount file ops. */
  commitDiff?: (
    request: MemoryCommitDiffTransportRequest,
  ) => Promise<MemoryTransportReply<"commit-diff">>;
  /**
   * Enable the agent's memory store.
   *
   * Optional: a transport mounted for the file tree alone leaves every lifecycle
   * verb absent, and the page then draws no lifecycle section rather than a
   * control that cannot work.
   */
  enable?: () => Promise<MemoryLifecycleTransportReply>;
  /** Disable the agent's memory store; refused locally unless confirmed. */
  disable?: (confirm: boolean) => Promise<MemoryLifecycleTransportReply>;
  /** Validate or create the agent's memory repository. */
  sync?: () => Promise<MemoryLifecycleTransportReply>;
  /** Read what a reset would replace; changes nothing. */
  planReset?: () => Promise<MemoryResetPlanTransportReply>;
  /** Replace the store after a verified backup; refused locally unless confirmed. */
  reset?: (
    plan: Record<string, unknown>,
    confirm: boolean,
  ) => Promise<MemoryLifecycleTransportReply>;
  /** Read the configured remote from the engine. */
  remoteStatus?: () => Promise<MemoryLifecycleTransportReply>;
  /** Store a remote URL; refused locally unless confirmed. */
  remoteSet?: (url: string, confirm: boolean) => Promise<MemoryLifecycleTransportReply>;
  /** Clear the stored remote; refused locally unless confirmed. */
  remoteUnset?: (confirm: boolean) => Promise<MemoryLifecycleTransportReply>;
  /** Push once to the configured remote; refused locally unless confirmed. */
  remotePush?: (confirm: boolean) => Promise<MemoryLifecycleTransportReply>;
}

/**
 * One lifecycle answer: the facts the engine reported, or a refusal.
 *
 * `outcome` is forwarded as an unread record; the renderer's lifecycle mapper
 * decodes it into the page's own facts, so a shape this surface cannot prove is
 * `unreadable-answer` rather than a guess.
 */
export type MemoryLifecycleTransportReply =
  | {
      readonly ok: true;
      readonly operation: MemoryLifecycleTransportOperation;
      readonly outcome: Record<string, unknown>;
    }
  | MemoryTransportFailure;

/** One reset-plan answer, which changes nothing. */
export type MemoryResetPlanTransportReply =
  | { readonly ok: true; readonly operation: "plan-reset"; readonly plan: Record<string, unknown> }
  | MemoryTransportFailure;

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a failure code the route answers */
function isFailureCode(value: unknown): value is MemoryTransportFailureCode {
  return (
    typeof value === "string" &&
    (MEMORY_TRANSPORT_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/** @param code a failure code @param detail its English sentence @returns the failure */
function failure(code: MemoryTransportFailureCode, detail: string): MemoryTransportFailure {
  return { ok: false, code, detail, engineText: null };
}

/**
 * Read one classified refusal out of an answer.
 *
 * The members are read strictly: a code this route does not answer, a non-string
 * detail or an `engineText` that is neither text nor `null` is not a refusal this
 * surface can show, so the caller turns it into `unreadable-answer` instead.
 *
 * @param value the answer's record
 * @returns the failure, or `null` when the shape is not one
 */
function readFailure(value: Record<string, unknown>): MemoryTransportFailure | null {
  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (!isFailureCode(code) || typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return { ok: false, code, detail, engineText: engineText === null ? null : engineText };
}

/**
 * Read one answer into the reply for the operation that was asked.
 *
 * @param value what `invoke` returned
 * @param operation the operation this call asked for
 * @returns the reply, or `null` when the answer is not that operation's reading
 */
function readReply<Operation extends MemoryOperation>(
  value: unknown,
  operation: Operation,
): MemoryTransportReply<Operation> | null {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") return null;

  if (value["ok"]) {
    const reading = value["reading"];

    if (value["operation"] !== operation || !isRecord(reading)) return null;

    return { ok: true, operation, reading };
  }

  return readFailure(value);
}

/** The sentence for a bridge that could not carry the call at all. */
const UNREACHABLE_TEXT = "the memory channel is not reachable from this window";

/** The sentence for an answer this surface could not read. */
const UNREADABLE_TEXT = "the memory answer could not be read";

/** The sentence for a mutation the caller did not confirm as its own act. */
const NOT_CONFIRMED_TEXT = "writing to memory requires the page's explicit action";

/**
 * Build the renderer transport over the preload bridge.
 *
 * @param options the bridge, the pane's claim and an optional diagnostic sink
 * @returns the handle a host calls for one pane
 */
export function createMemoryTransport(options: MemoryTransportOptions): MemoryTransport {
  const log = options.log ?? ((): void => undefined);

  /**
   * Send one payload and classify what came back.
   *
   * A missing bridge and a rejected `invoke` are the same wiring fact seen at two
   * moments: the preload did not load, or its guard refused the channel. Neither
   * is an engine answer, so both become `transport-failed`. One attempt, no retry:
   * a silent retry on a write is a second mutation the page did not ask for.
   *
   * @param payload the request, claim included
   * @param operation the operation the payload asks for
   * @param logCode the code to log when the answer is unreadable
   * @returns the reply, never a rejection
   */
  /**
   * Send one lifecycle payload and classify what came back.
   *
   * @param payload the request, claim included
   * @param operation the lifecycle operation it asks for
   * @param logCode the code to log when the answer is unreadable
   * @returns the reply, never a rejection
   */
  async function sendLifecycle(
    payload: Record<string, unknown>,
    operation: MemoryLifecycleTransportOperation,
    logCode: string,
  ): Promise<MemoryLifecycleTransportReply> {
    const bridge = options.bridge;

    if (bridge === null) {
      log("memory.bridge-missing");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    let raw: unknown;

    try {
      raw = await bridge.invoke(MEMORY_TRANSPORT_CHANNEL, payload);
    } catch {
      log("memory.invoke-rejected");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    return readLifecycleReply(raw, operation, log, logCode);
  }

  /**
   * Send one reset-plan payload; the answer carries a plan, not an outcome.
   *
   * @param payload the request, claim included
   * @returns the reply, never a rejection
   */
  async function sendPlan(
    payload: Record<string, unknown>,
  ): Promise<MemoryResetPlanTransportReply> {
    const bridge = options.bridge;

    if (bridge === null) {
      log("memory.bridge-missing");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    let raw: unknown;

    try {
      raw = await bridge.invoke(MEMORY_TRANSPORT_CHANNEL, payload);
    } catch {
      log("memory.invoke-rejected");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    if (!isRecord(raw) || typeof raw["ok"] !== "boolean") {
      log("memory.lifecycle.plan.unreadable-answer");

      return failure("unreadable-answer", UNREADABLE_TEXT);
    }

    if (!raw["ok"]) {
      return readFailure(raw) ?? failure("unreadable-answer", UNREADABLE_TEXT);
    }

    if (raw["operation"] !== "plan-reset" || !isRecord(raw["plan"])) {
      log("memory.lifecycle.plan.unreadable-answer");

      return failure("unreadable-answer", UNREADABLE_TEXT);
    }

    return { ok: true, operation: "plan-reset", plan: raw["plan"] };
  }

  async function send<Operation extends MemoryOperation>(
    payload: Record<string, unknown>,
    operation: Operation,
    logCode: string,
  ): Promise<MemoryTransportReply<Operation>> {
    const bridge = options.bridge;

    if (bridge === null) {
      log("memory.bridge-missing");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    let raw: unknown;

    try {
      raw = await bridge.invoke(MEMORY_TRANSPORT_CHANNEL, payload);
    } catch {
      log("memory.invoke-rejected");

      return failure("transport-failed", UNREACHABLE_TEXT);
    }

    const reply = readReply(raw, operation);

    if (reply === null) {
      log(logCode);

      return failure("unreadable-answer", UNREADABLE_TEXT);
    }

    return reply;
  }

  return {
    async list(request) {
      const includeReferences = request?.include_references;

      return send(
        {
          operation: "list",
          ...(includeReferences === undefined ? {} : { include_references: includeReferences }),
          claim: options.claim,
        },
        "list",
        "memory.list.unreadable-answer",
      );
    },

    async read(request) {
      return send(
        {
          operation: "read",
          path: request.path,
          ...(request.encoding === undefined ? {} : { encoding: request.encoding }),
          claim: options.claim,
        },
        "read",
        "memory.read.unreadable-answer",
      );
    },

    async write(request) {
      // The route applies the same rule; refusing here means a misspelled or
      // forgotten flag cannot even reach the store.
      if (request.confirm !== true) {
        log("memory.write.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return send(
        {
          operation: "write",
          path: request.path,
          content: request.content,
          ...(request.encoding === undefined ? {} : { encoding: request.encoding }),
          ...(request.commit_message === undefined
            ? {}
            : { commit_message: request.commit_message }),
          claim: options.claim,
          confirm: true,
        },
        "write",
        "memory.write.unreadable-answer",
      );
    },

    async delete(request) {
      if (request.confirm !== true) {
        log("memory.delete.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return send(
        {
          operation: "delete",
          path: request.path,
          ...(request.commit_message === undefined
            ? {}
            : { commit_message: request.commit_message }),
          claim: options.claim,
          confirm: true,
        },
        "delete",
        "memory.delete.unreadable-answer",
      );
    },

    async history(request) {
      const filePath = request?.file_path;
      const limit = request?.limit;

      return send(
        {
          operation: "history",
          ...(filePath === undefined ? {} : { file_path: filePath }),
          ...(limit === undefined ? {} : { limit }),
          claim: options.claim,
        },
        "history",
        "memory.history.unreadable-answer",
      );
    },

    async fileAtRef(request) {
      return send(
        { operation: "file-at-ref", path: request.path, ref: request.ref, claim: options.claim },
        "file-at-ref",
        "memory.file-at-ref.unreadable-answer",
      );
    },

    async commitDiff(request) {
      return send(
        { operation: "commit-diff", sha: request.sha, claim: options.claim },
        "commit-diff",
        "memory.commit-diff.unreadable-answer",
      );
    },

    async enable() {
      return sendLifecycle(
        { operation: "enable", claim: options.claim },
        "enable",
        "memory.lifecycle.enable.unreadable-answer",
      );
    },

    async disable(confirm) {
      if (confirm !== true) {
        log("memory.lifecycle.disable.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return sendLifecycle(
        { operation: "disable", claim: options.claim, confirm: true },
        "disable",
        "memory.lifecycle.disable.unreadable-answer",
      );
    },

    async sync() {
      return sendLifecycle(
        { operation: "sync", claim: options.claim },
        "sync",
        "memory.lifecycle.sync.unreadable-answer",
      );
    },

    async planReset() {
      return sendPlan({ operation: "plan-reset", claim: options.claim });
    },

    async reset(plan, confirm) {
      if (confirm !== true) {
        log("memory.lifecycle.reset.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return sendLifecycle(
        { operation: "reset", claim: options.claim, confirm: true, plan },
        "reset",
        "memory.lifecycle.reset.unreadable-answer",
      );
    },

    async remoteStatus() {
      return sendLifecycle(
        { operation: "remote-status", claim: options.claim },
        "remote-status",
        "memory.lifecycle.remote-status.unreadable-answer",
      );
    },

    async remoteSet(url, confirm) {
      if (confirm !== true) {
        log("memory.lifecycle.remote-set.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return sendLifecycle(
        { operation: "remote-set", claim: options.claim, confirm: true, url },
        "remote-set",
        "memory.lifecycle.remote-set.unreadable-answer",
      );
    },

    async remoteUnset(confirm) {
      if (confirm !== true) {
        log("memory.lifecycle.remote-unset.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return sendLifecycle(
        { operation: "remote-unset", claim: options.claim, confirm: true },
        "remote-unset",
        "memory.lifecycle.remote-unset.unreadable-answer",
      );
    },

    async remotePush(confirm) {
      if (confirm !== true) {
        log("memory.lifecycle.remote-push.not-confirmed");

        return failure("not-confirmed", NOT_CONFIRMED_TEXT);
      }

      return sendLifecycle(
        { operation: "remote-push", claim: options.claim, confirm: true },
        "remote-push",
        "memory.lifecycle.remote-push.unreadable-answer",
      );
    },
  };
}

/**
 * Read one lifecycle answer.
 *
 * A lifecycle success carries the operation name and the facts it reported; a
 * reply shaped like a file reading is not one of them, so it is unreadable rather
 * than drawn as a store state.
 *
 * @param value what `invoke` returned
 * @param operation the operation this call asked for
 * @param log the diagnostic sink
 * @param logCode the code to log when the answer is unreadable
 * @returns the reply
 */
function readLifecycleReply(
  value: unknown,
  operation: MemoryLifecycleTransportOperation,
  log: (code: string) => void,
  logCode: string,
): MemoryLifecycleTransportReply {
  if (!isRecord(value) || typeof value["ok"] !== "boolean") {
    log(logCode);

    return failure("unreadable-answer", UNREADABLE_TEXT);
  }

  if (!value["ok"]) {
    return readFailure(value) ?? failure("unreadable-answer", UNREADABLE_TEXT);
  }

  const outcome = value["outcome"];

  if (value["operation"] !== operation || !isRecord(outcome)) {
    log(logCode);

    return failure("unreadable-answer", UNREADABLE_TEXT);
  }

  return { ok: true, operation, outcome };
}
