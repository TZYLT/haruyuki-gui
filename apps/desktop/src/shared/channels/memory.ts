/**
 * The memory route.
 *
 * One channel rather than a pair: the page asks for one memory operation and the
 * main process answers once with that operation's reading or a classified
 * refusal. Nothing is pushed afterwards, because a memory read is a question
 * about the store at a moment, not a subscription to it.
 *
 * The name lives here, beside the other domain declarations, because the preload
 * allowlist, the main-process registrar and the renderer's call must name one
 * string. The registrar in `main/runtime/memory-ipc.ts` declares the same literal
 * so it can be tested without this catalogue; the channel test asserts the two
 * are equal, and the allowlist is what makes the name reachable from the page at
 * all.
 *
 * The request and reply shapes are declared beside the name for the same reason
 * the conversation channels declare theirs: the main process answers this one and
 * the renderer asks it, and neither side may value-import the Node package that
 * owns the store. The payload keeps the spelling the main process decodes -- snake
 * case for the wire-named members -- so a caller that passes one of these values
 * is sending a payload the route accepts, and a drift is a compile error at the
 * call site.
 *
 * The declarations mirror the route's own request and reply branches. They are
 * restated rather than imported because a shared declaration may not depend on a
 * main-process module; the route's test compares the two surfaces so a branch
 * added on one side cannot be handed to the other silently.
 */

/** The six operations the route answers, as the page spells them. */
export const MEMORY_RUN_OPERATIONS = [
  "list",
  "read",
  "write",
  "delete",
  "history",
  "file-at-ref",
] as const;

/** One operation from {@link MEMORY_RUN_OPERATIONS}. */
export type MemoryRunOperation = (typeof MEMORY_RUN_OPERATIONS)[number];

/** The two encodings the file commands accept. */
export type MemoryRunEncoding = "utf8" | "base64";

/** The claim a pane presents: the token and the pair it was issued for. */
export interface MemoryRunClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/** The members every operation carries. */
interface MemoryRunBase {
  readonly claim: MemoryRunClaim;
  /**
   * The page's explicit action.
   *
   * A read needs no confirmation; a write or a delete is an act the page must
   * have stated, and only a literal `true` confirms it. Absent means `false`, and
   * a value that is neither a boolean nor absent refuses the whole request.
   */
  readonly confirm?: boolean;
}

/** One request, per operation, in the spelling the main process decodes. */
export type MemoryRunPayload =
  | (MemoryRunBase & {
      readonly operation: "list";
      /** Ask the store to resolve wiki links between entries. */
      readonly include_references?: boolean;
    })
  | (MemoryRunBase & {
      readonly operation: "read";
      /** The folder-relative path; the store owns the spelling it finally sends. */
      readonly path: string;
      readonly encoding?: MemoryRunEncoding;
    })
  | (MemoryRunBase & {
      readonly operation: "write";
      readonly path: string;
      readonly content: string;
      readonly encoding?: MemoryRunEncoding;
      /** The commit subject; omitted lets the store write its own default. */
      readonly commit_message?: string;
    })
  | (MemoryRunBase & {
      readonly operation: "delete";
      readonly path: string;
      readonly commit_message?: string;
    })
  | (MemoryRunBase & {
      readonly operation: "history";
      /** Absent reads the whole tree. */
      readonly file_path?: string;
      /** The newest commits to read; the action bounds and defaults it. */
      readonly limit?: number;
    })
  | (MemoryRunBase & {
      readonly operation: "file-at-ref";
      readonly path: string;
      readonly ref: string;
    });

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** One successful listing, in the shape the route forwards. */
export interface MemoryListRunReading {
  readonly entries: readonly unknown[];
  readonly total: number;
  /** `null` when the answer did not state it. */
  readonly memfsEnabled: boolean | null;
  /** `null` when the answer did not state it. */
  readonly memfsInitialized: boolean | null;
  /** The read holds less than the tree; the action marked it, not the route. */
  readonly truncated: boolean;
  /** The tree answered with nothing and nothing was cut. */
  readonly empty: boolean;
}

/** One successful file read. */
export interface MemoryFileRunReading {
  readonly path: string;
  readonly encoding: MemoryRunEncoding;
  readonly content: string;
}

/** One successful history read. */
export interface MemoryHistoryRunReading {
  readonly filePath: string;
  /** Passed through undecoded: the action owns the commits' shape. */
  readonly commits: readonly unknown[];
  /** The engine's limit was reached, so older commits may exist. */
  readonly truncated: boolean;
  readonly empty: boolean;
}

/** One successful read at a revision. */
export interface MemoryFileAtRefRunReading {
  readonly filePath: string;
  readonly ref: string;
  readonly content: string;
}

/** One write receipt. */
export interface MemoryWriteRunReceipt {
  readonly path: string;
  /** `false` means the write made no change. */
  readonly committed: boolean;
  readonly commitSha: string | null;
}

/** One delete receipt; delete reports success without a commit when absent. */
export interface MemoryDeleteRunReceipt {
  readonly path: string;
  readonly found: boolean;
  readonly committed: boolean;
  readonly commitSha: string | null;
}

/** One successful answer, per operation. */
export type MemoryRunSuccess =
  | { readonly ok: true; readonly operation: "list"; readonly reading: MemoryListRunReading }
  | { readonly ok: true; readonly operation: "read"; readonly reading: MemoryFileRunReading }
  | { readonly ok: true; readonly operation: "history"; readonly reading: MemoryHistoryRunReading }
  | {
      readonly ok: true;
      readonly operation: "file-at-ref";
      readonly reading: MemoryFileAtRefRunReading;
    }
  | { readonly ok: true; readonly operation: "write"; readonly reading: MemoryWriteRunReceipt }
  | { readonly ok: true; readonly operation: "delete"; readonly reading: MemoryDeleteRunReceipt };

/** The failure codes the main process can answer with. */
export const MEMORY_RUN_FAILURE_CODES = [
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
] as const;

/** One failure code from {@link MEMORY_RUN_FAILURE_CODES}. */
export type MemoryRunFailureCode = (typeof MEMORY_RUN_FAILURE_CODES)[number];

/**
 * One refusal, with the engine's own words when it wrote any.
 *
 * `engineText` is `null` when the engine wrote nothing; it is shown as text and
 * never parsed for control flow.
 */
export interface MemoryRunFailureReply {
  readonly ok: false;
  readonly code: MemoryRunFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/** One answer: the reading for the operation that was asked, or a refusal. */
export type MemoryRunReply = MemoryRunSuccess | MemoryRunFailureReply;

/** The runtime-declared memory route. */
export const MEMORY_RUN_CHANNEL = "bridge:control.memory.run";
