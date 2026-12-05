/**
 * The write half of the renderer's memory route: the two operations that change
 * the store, and the confirmation rule that lets them run.
 *
 * A mutation is explicit twice over, and this module owns the second half of
 * that: the route refuses a write or a delete whose payload did not carry the
 * page's own `confirm: true`, before this module is reached at all. A payload
 * that merely carries a body or a path is therefore never inferred into a write,
 * and a misspelled flag leaves the store untouched. The sentence the page is
 * given for that refusal lives here, beside the rule it explains.
 *
 * Both operations answer with a receipt rather than a reading: a write says
 * whether it committed, and a delete says whether the path was found as well,
 * because deleting an absent file is a success the engine reports without a
 * commit. Neither receipt is a claim that the store now reads a particular way;
 * the surface re-reads when it needs that.
 *
 * The shared vocabulary (the encoding and the action outcome) comes from the
 * read half beside this file, so the import edge runs one way and neither half
 * needs the route that calls them.
 */

import type { MemoryActionOutcome, MemoryEncoding } from "./memory-ipc-reads.js";

/** The two mutating operations, as the page spells them. */
export const MUTATING_OPERATIONS = ["write", "delete"] as const;

/** One operation from {@link MUTATING_OPERATIONS}. */
export type MutatingOperation = (typeof MUTATING_OPERATIONS)[number];

/**
 * The refusal sentence for a mutation the page did not confirm as its own act.
 *
 * Kept with the rule it explains: a surface that shows this sentence is showing
 * the reason the operation did not run.
 */
export const NOT_CONFIRMED_TEXT = "writing to memory requires the page's explicit action";

/**
 * One mutating operation in the action's own vocabulary: structurally the
 * request the shared memory action accepts, restated rather than imported
 * because this shell build cannot reach that module through the package entry
 * yet. Every request carries the verified `agentId`, never a scope the page
 * stated.
 */
export interface MemoryWriteActionRequest {
  readonly agentId: string;
  readonly path: string;
  readonly content: string;
  readonly encoding?: MemoryEncoding;
  readonly commitMessage?: string;
}

export interface MemoryDeleteActionRequest {
  readonly agentId: string;
  readonly path: string;
  readonly commitMessage?: string;
}

/** The receipt one write answers with. */
export interface MemoryWriteReceiptView {
  readonly path: string;
  /** `false` means the write made no change. */
  readonly committed: boolean;
  readonly commitSha: string | null;
}

/** The receipt one delete answers with. */
export interface MemoryDeleteReceiptView {
  readonly path: string;
  /** Delete reports success without a commit when the path was already absent. */
  readonly found: boolean;
  readonly committed: boolean;
  readonly commitSha: string | null;
}

/** The write slice of the action the route drives. */
export interface MemoryWritePorts {
  readonly writeFile: (request: MemoryWriteActionRequest) => Promise<MemoryActionOutcome>;
  readonly deleteFile: (request: MemoryDeleteActionRequest) => Promise<MemoryActionOutcome>;
}

/** One mutating request as the page stated it, without the claim the route verifies. */
export type MemoryWriteRequest =
  | {
      readonly operation: "write";
      readonly path: string;
      readonly content: string;
      readonly encoding?: MemoryEncoding;
      readonly commitMessage?: string;
    }
  | {
      readonly operation: "delete";
      readonly path: string;
      readonly commitMessage?: string;
    };

/** One successful mutating answer, in the shape the page receives. */
export type MemoryWriteReply =
  | { readonly ok: true; readonly operation: "write"; readonly reading: MemoryWriteReceiptView }
  | { readonly ok: true; readonly operation: "delete"; readonly reading: MemoryDeleteReceiptView };

/**
 * What one mutation settled to: a receipt, the reason the answer was not its
 * receipt, or the action's failure. The failure arm is the action's own code and
 * sentence, so the route classifies it once for both halves.
 */
export type MemoryWriteSettled =
  | { readonly kind: "answered"; readonly reply: MemoryWriteReply }
  | { readonly kind: "unreadable"; readonly detail: string }
  | {
      readonly kind: "failed";
      readonly failure: { readonly code: string; readonly message: string };
    };

/**
 * Whether the page's payload confirmed the mutation it asks for.
 *
 * A read needs no confirmation; a write or a delete is an act the page must have
 * stated, and only a literal `true` from the decoder counts.
 *
 * @param request the decoded request
 * @returns `true` when the page is allowed to mutate the store
 */
export function confirmedMutation(request: {
  readonly operation: string;
  readonly confirmed: boolean;
}): boolean {
  if (request.operation !== "write" && request.operation !== "delete") return true;

  return request.confirmed;
}

/* ------------------------------------------------------------------------- */
/* Reading the action's answers                                              */
/* ------------------------------------------------------------------------- */

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a boolean field, or `null` */
function boolOf(value: unknown): boolean | null {
  return typeof value === "boolean" ? value : null;
}

/** @param value any value @returns a string field, or `null` */
function stringOf(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/** @param value any value @returns `null` when the commit sha is absent */
function shaOf(value: unknown): string | null {
  return value === undefined || value === null ? null : stringOf(value);
}

/** @param value the action's value @returns the write receipt, or `null` */
function readWriteReceipt(value: unknown): MemoryWriteReceiptView | null {
  if (!isRecord(value)) return null;

  const path = stringOf(value["path"]);
  const committed = boolOf(value["committed"]);

  if (path === null || committed === null) return null;

  return { path, committed, commitSha: shaOf(value["commitSha"]) };
}

/** @param value the action's value @returns the delete receipt, or `null` */
function readDeleteReceipt(value: unknown): MemoryDeleteReceiptView | null {
  if (!isRecord(value)) return null;

  const path = stringOf(value["path"]);
  const found = boolOf(value["found"]);
  const committed = boolOf(value["committed"]);

  if (path === null || found === null || committed === null) return null;

  return { path, found, committed, commitSha: shaOf(value["commitSha"]) };
}

/* ------------------------------------------------------------------------- */
/* The write operation                                                       */
/* ------------------------------------------------------------------------- */

/**
 * Call the one mutating function the request names.
 *
 * @param ports the write slice of the action
 * @param request the decoded mutating request
 * @param agentId the verified agent
 * @returns what the action settled to
 */
function callWriteAction(
  ports: MemoryWritePorts,
  request: MemoryWriteRequest,
  agentId: string,
): Promise<MemoryActionOutcome> {
  switch (request.operation) {
    case "write":
      return ports.writeFile({
        agentId,
        path: request.path,
        content: request.content,
        ...(request.encoding === undefined ? {} : { encoding: request.encoding }),
        ...(request.commitMessage === undefined ? {} : { commitMessage: request.commitMessage }),
      });
    default:
      return ports.deleteFile({
        agentId,
        path: request.path,
        ...(request.commitMessage === undefined ? {} : { commitMessage: request.commitMessage }),
      });
  }
}

/**
 * Read one settled value into the page's receipt for its operation.
 *
 * @param request the decoded mutating request
 * @param value the action's value
 * @returns the reply, or the sentence saying the answer was not its receipt
 */
function writeReplyOf(request: MemoryWriteRequest, value: unknown): MemoryWriteSettled {
  if (request.operation === "write") {
    const reading = readWriteReceipt(value);

    return reading === null
      ? { kind: "unreadable", detail: "the action answered no readable write receipt" }
      : { kind: "answered", reply: { ok: true, operation: "write", reading } };
  }

  const reading = readDeleteReceipt(value);

  return reading === null
    ? { kind: "unreadable", detail: "the action answered no readable delete receipt" }
    : { kind: "answered", reply: { ok: true, operation: "delete", reading } };
}

/**
 * Run one mutation once and read its receipt.
 *
 * One attempt, no retry: a silent retry on a write is a second mutation the page
 * did not ask for. The action's throw is not caught here; the route turns any
 * throw into `transport-failed` for both halves at once.
 *
 * @param ports the write slice of the action
 * @param request the decoded mutating request
 * @param agentId the verified agent
 * @returns what the mutation settled to
 */
export async function runWriteOperation(
  ports: MemoryWritePorts,
  request: MemoryWriteRequest,
  agentId: string,
): Promise<MemoryWriteSettled> {
  const outcome = await callWriteAction(ports, request, agentId);

  return outcome.ok
    ? writeReplyOf(request, outcome.value)
    : { kind: "failed", failure: outcome.failure };
}
