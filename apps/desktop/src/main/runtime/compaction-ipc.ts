/**
 * The desktop shell's compaction channel.
 *
 * Why a registrar of its own
 *   The three compaction steps are request/response, not frames, and their
 *   replies are parsed by the renderer, so nothing here belongs to the content
 *   stream or to the conversation feed. What is left is a bridge channel: take a
 *   request, narrow it, hand it to `./compaction.ts`, and carry the reply back
 *   unread. That is the same division `./topics.ts` makes for a topic index, and
 *   the reply-crosses-as-data rule is the same one: the shared parsers live in a
 *   Node package the renderer may only type-import, so the reply travels as data
 *   and the reading happens on the far side.
 *
 * Why the request is narrowed here rather than in the renderer
 *   A renderer is the untrusted side of this bridge. Every field a command body
 *   is built from is checked here -- the operation is one of three, the
 *   conversation is a non-empty string, a prepare names its owner, a commit or
 *   cancel names its handle, and a block index is a positive integer -- so a
 *   malformed request never reaches the capability module and never becomes a
 *   confusing engine refusal. The narrowing is the same shape the renderer's own
 *   message carries, deliberately: a second vocabulary would be a second place
 *   for the two halves to drift.
 *
 * Why a throw becomes a reply
 *   `./compaction.ts` deliberately lets a wiring failure throw, because a throw
 *   there means the command client is broken rather than that the engine refused.
 *   An IPC handler that let it throw would leave the renderer's promise
 *   unresolved -- a panel that spins forever with no diagnosis. The boundary is
 *   therefore here: a throw becomes one `ok: false` reply carrying the message.
 */

import type { CommandReply } from "@haruyuki/core";

import { BRIDGE_CHANNEL_NAMES } from "../../shared/bridge.js";
import {
  type CompactionInvoker,
  cancelCompaction,
  commitCompaction,
  prepareCompaction,
} from "./compaction.js";

/** The three steps a request may name. */
const OPERATIONS = Object.freeze(["prepare", "commit", "cancel"] as const);

/** One of the three steps, as a request spells it. */
type CompactionOperation = (typeof OPERATIONS)[number];

/**
 * The one request this channel accepts.
 *
 * Every field is optional in the wire type and mandatory per operation, because
 * that is what a request from an untrusted side is: a bag of values whose
 * admissibility depends on the operation it names.
 */
interface CompactionRequest {
  readonly operation: CompactionOperation;
  readonly conversationId: string;
  readonly agentId?: string;
  readonly prepareId?: string;
  readonly blockIndex?: number;
}

/** What this channel needs from the composition root. */
export interface CompactionIpcDeps {
  /** The IPC surface the shell was handed. */
  readonly ipc: CompactionIpcMain;
  /** The one command client the shell has, or `undefined` before it exists. */
  readonly invoke: CompactionInvoker | undefined;
}

/** The slice of `ipcMain` this channel uses, so a test can pass a small double. */
export interface CompactionIpcMain {
  handle(channel: string, listener: (event: unknown, ...args: readonly unknown[]) => unknown): void;
  removeHandler(channel: string): void;
}

/**
 * Register the channel and answer it until the returned function is called.
 *
 * @param deps the IPC surface and the command client
 * @returns a disposer that removes the handler exactly once
 */
export function registerCompactionIpc(deps: CompactionIpcDeps): () => void {
  deps.ipc.handle(BRIDGE_CHANNEL_NAMES.compaction, async (_event, raw) => {
    const request = readCompactionRequest(raw);

    if (request === null) return refused("the compaction request is not valid");

    if (deps.invoke === undefined) return refused("the command client is not running");

    try {
      return await run(deps.invoke, request);
    } catch (error) {
      // The module below lets a wiring failure through on purpose; this is the
      // boundary that turns it into a value, so the renderer's promise settles.
      return refused(messageOf(error, "the compaction call failed"));
    }
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(BRIDGE_CHANNEL_NAMES.compaction);
  };
}

/**
 * Narrow one raw request, or answer `null` when it cannot be used.
 *
 * @param raw whatever arrived on the channel
 * @returns the request, or `null` when a field the operation needs is missing
 */
export function readCompactionRequest(raw: unknown): CompactionRequest | null {
  if (!isRecord(raw)) return null;

  const operation = raw["operation"];

  if (!isOperation(operation)) return null;

  const conversationId = raw["conversationId"];

  if (!isNonEmptyString(conversationId)) return null;

  if (operation === "prepare") {
    const agentId = raw["agentId"];

    // The engine cannot resolve the implicit conversation without its owner, so
    // a prepare without one is refused here rather than after a round trip.
    return isNonEmptyString(agentId) ? { operation, conversationId, agentId } : null;
  }

  const prepareId = raw["prepareId"];

  if (!isNonEmptyString(prepareId)) return null;

  if (operation === "cancel") return { operation, conversationId, prepareId };

  const blockIndex = raw["blockIndex"];

  // Absent is meaningful: the engine uses its own rate. Present must be a row
  // number, and zero names no row in a 1-based table.
  if (blockIndex === undefined) return { operation, conversationId, prepareId };

  if (!Number.isInteger(blockIndex) || (blockIndex as number) < 1) return null;

  return { operation, conversationId, prepareId, blockIndex: blockIndex as number };
}

/** Run one narrowed request against the capability module. */
function run(invoke: CompactionInvoker, request: CompactionRequest): Promise<CommandReply> {
  switch (request.operation) {
    case "prepare":
      return prepareCompaction(invoke, {
        conversationId: request.conversationId,
        // Narrowing guarantees this for a prepare; the assertion is the type
        // system's, not a claim about the wire.
        agentId: request.agentId as string,
      });
    case "commit":
      return commitCompaction(invoke, {
        conversationId: request.conversationId,
        prepareId: request.prepareId as string,
        ...(request.blockIndex === undefined ? {} : { blockIndex: request.blockIndex }),
      });
    case "cancel":
      return cancelCompaction(invoke, {
        conversationId: request.conversationId,
        prepareId: request.prepareId as string,
      });
  }
}

/** A reply that carries no data and one reason. */
function refused(detail: string): CommandReply {
  return { ok: false, code: "REJECTED", detail };
}

/** The message of a caught value, or a fallback when it carries none. */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== "" ? error.message : fallback;
}

/** @param value any value @returns whether it is one of the three steps */
function isOperation(value: unknown): value is CompactionOperation {
  return typeof value === "string" && (OPERATIONS as readonly string[]).includes(value);
}

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a string with content */
function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}
