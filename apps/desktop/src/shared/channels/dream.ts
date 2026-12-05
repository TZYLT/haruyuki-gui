/**
 * The dream route.
 *
 * One channel rather than eight: the page asks for one dream operation and the
 * main process answers once with that operation's reading, receipt or a
 * classified refusal. Nothing is pushed afterwards, because a dream read is a
 * question about the agent's queue and settings at a moment, not a subscription
 * to them.
 *
 * The name lives here, beside the other domain declarations, because the preload
 * allowlist, the main-process registrar and the renderer's call must name one
 * string each. The registrar in `main/runtime/dream-ipc.ts` declares the same
 * literal so it can be tested without this catalogue; the channel test asserts
 * the two are equal, and the allowlist is what makes the name reachable from the
 * page at all.
 *
 * The request and reply shapes are declared beside the name for the same reason
 * the memory and topic channels declare theirs: the main process answers this
 * one and the renderer asks it, and neither side may value-import the Node
 * package that owns the dream data plane. The payload keeps the spelling the
 * main process decodes -- camel-case operation names and members -- so a caller
 * that passes one of these values is sending a payload the route accepts, and a
 * drift is a compile error at the call site.
 *
 * The reading is deliberately opaque here: the route forwards the data plane's
 * own resolved reading, and the shapes that draw it live in the page layer. A
 * surface that needs a field decodes it rather than re-deriving it from this
 * file.
 *
 * The manual run and the whole-queue clear are the only requests whose answer is
 * not the fact. A run's receipt is a launch, and the state it caused is read back
 * through this same channel; a clear's count is a receipt of an atomic rewrite,
 * and the queue read after it is what proves the queue is now empty. The route
 * composes both, so the page is handed readings rather than a promise that
 * something was supposed to happen.
 */

/** The eight operations the route answers, as the page spells them. */
export const DREAM_RUN_OPERATIONS = [
  "readStatus",
  "readSettings",
  "writeSettings",
  "readNotes",
  "addNote",
  "removeNote",
  "runNow",
  "clearNotes",
] as const;

/** One operation from {@link DREAM_RUN_OPERATIONS}. */
export type DreamRunOperation = (typeof DREAM_RUN_OPERATIONS)[number];

/** The claim a pane presents: the token and the pair it was issued for. */
export interface DreamRunClaim {
  /** The opaque value the pane's own bind returned. */
  readonly token: string;
  readonly agentId: string;
  readonly conversationId: string;
}

/**
 * The settings write the page states.
 *
 * These are the three knobs the page draws, not the engine's whole patch: a
 * host that writes one switch restates the values it is showing, so a save never
 * silently clears a knob the reader did not touch. The route owns the mapping to
 * the engine's own patch spelling.
 */
export interface DreamRunSettingsPatch {
  readonly enabled: boolean;
  /** Whole tokens above zero, as the resolved settings report it. */
  readonly maxPerRun: number;
  readonly tiers: Readonly<Record<string, boolean>>;
}

/** The members every operation carries. */
interface DreamRunBase {
  readonly claim: DreamRunClaim;
}

/** One request, per operation, in the spelling the main process decodes. */
export type DreamRunPayload =
  | (DreamRunBase & { readonly operation: "readStatus" })
  | (DreamRunBase & { readonly operation: "readSettings" })
  | (DreamRunBase & {
      readonly operation: "writeSettings";
      readonly patch: DreamRunSettingsPatch;
    })
  | (DreamRunBase & { readonly operation: "readNotes" })
  | (DreamRunBase & {
      readonly operation: "addNote";
      readonly text: string;
      /**
       * How many notes the caller last saw queued. Omitted when the caller has
       * no reading of the queue; the engine then decides without a local check.
       */
      readonly queuedNotes?: number;
    })
  | (DreamRunBase & {
      readonly operation: "removeNote";
      readonly noteId: string;
    })
  | (DreamRunBase & {
      readonly operation: "runNow";
      /**
       * The one-run token override, or `null` for the engine's own budget.
       *
       * The member is required and never absent: "no override" is `null`, so a
       * payload that simply forgot the number cannot be read as an unbounded run.
       */
      readonly budgetTokens: number | null;
    })
  | (DreamRunBase & { readonly operation: "clearNotes" });

/* ------------------------------------------------------------------------- */
/* What the page gets back                                                   */
/* ------------------------------------------------------------------------- */

/** The failure codes the main process can answer with. */
export const DREAM_RUN_FAILURE_CODES = [
  /** The payload is not a dream request with a readable claim. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The engine understood the request and declined it; its words are in `engineText`. */
  "refused",
  /** The engine answered with a failure rather than a value. */
  "engine-failed",
  /** Nothing could be read (the route or the engine is not able to answer). */
  "unavailable",
  /** The engine did not answer inside the request's budget. */
  "timeout",
  /** There was no live link to send the request on. */
  "disconnected",
  /** The answer arrived but could not be read as the operation's reading. */
  "unreadable-answer",
  /** The transport itself broke its port contract (it threw). */
  "transport-failed",
  /** The pane moved while the request was out; the answer is not delivered. */
  "stale",
] as const;

/** One failure code from {@link DREAM_RUN_FAILURE_CODES}. */
export type DreamRunFailureCode = (typeof DREAM_RUN_FAILURE_CODES)[number];

/**
 * One refusal, with the engine's own words when it wrote any.
 *
 * `engineText` is `null` when the engine wrote nothing; it is shown as text and
 * never parsed for control flow.
 */
export interface DreamRunFailureReply {
  readonly ok: false;
  readonly code: DreamRunFailureCode;
  /** English ASCII sentence for a log; never translated. */
  readonly detail: string;
  /** The engine's sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/**
 * One successful reading, forwarded untouched.
 *
 * The shape belongs to the dream data plane, which the renderer may not
 * value-import, so this declaration proves only the operation the answer
 * belongs to; the host decodes the fields it draws.
 */
export type DreamRunReadingReply =
  | { readonly ok: true; readonly operation: "readStatus"; readonly reading: unknown }
  | { readonly ok: true; readonly operation: "readSettings"; readonly reading: unknown }
  | { readonly ok: true; readonly operation: "readNotes"; readonly reading: unknown }
  | { readonly ok: true; readonly operation: "writeSettings"; readonly reading: unknown }
  | { readonly ok: true; readonly operation: "addNote"; readonly reading: unknown };

/**
 * One removal receipt.
 *
 * `deleted: false` is a value, not an error: the queue held no note with that
 * id, so a caller re-reads the queue before claiming the note is gone.
 */
export interface DreamRunRemovalReceipt {
  readonly deleted: boolean;
}

/** One removal answer. */
export interface DreamRunRemoveNoteReply {
  readonly ok: true;
  readonly operation: "removeNote";
  readonly receipt: DreamRunRemovalReceipt;
}

/**
 * The page's own failure classes, as the host relays one follow-up read.
 *
 * A run that started is followed by a status read and a queue read; one that
 * produced nothing is reported beside the started receipt instead of turning it
 * into a failure. The class is the page's vocabulary rather than the route's code
 * table, because the page draws it directly and a code it had to translate would
 * be a second decision about what went wrong.
 */
export const DREAM_PAGE_FAILURE_KINDS = [
  "refused",
  "transport",
  "permission",
  "engine",
  "invalid",
  "malformed",
] as const;

/** One class from {@link DREAM_PAGE_FAILURE_KINDS}. */
export type DreamPageFailureKind = (typeof DREAM_PAGE_FAILURE_KINDS)[number];

/** One follow-up read a started run could not obtain. */
export interface DreamRunReadBackFailure {
  readonly kind: DreamPageFailureKind;
  /** English ASCII sentence naming what could not be read back. */
  readonly message: string;
  /** The engine's sentence, verbatim, or `null`. */
  readonly engineText: string | null;
}

/**
 * One started run's receipt, with whatever follow-up reading the route obtained.
 *
 * `runId` is `null` when the engine's own reply carried none, and `status` or
 * `notes` is `null` when that read failed: the missing member is named in
 * {@link readBackFailures} and the page says "started, state not read" instead of
 * inventing a state. The readings are opaque here for the same reason every other
 * dream reading is: the page layer decodes the fields it draws.
 */
export interface DreamRunStartedReceipt {
  readonly started: true;
  readonly runId: string | null;
  readonly status: unknown;
  readonly notes: unknown;
  readonly readBackFailures: readonly DreamRunReadBackFailure[];
}

/** One started run's answer. A declined run is a refusal, never this arm. */
export interface DreamRunStartedReply {
  readonly ok: true;
  readonly operation: "runNow";
  readonly receipt: DreamRunStartedReceipt;
}

/**
 * What one atomic clear removed.
 *
 * `0` is a successful "the queue was already empty", never a failure. The route
 * answered this count only after reading the queue back empty, so the count and
 * the empty read are two facts about the same rewrite.
 */
export interface DreamRunClearReceipt {
  readonly cleared: number;
}

/** One whole-queue clear's answer. */
export interface DreamRunClearReply {
  readonly ok: true;
  readonly operation: "clearNotes";
  readonly receipt: DreamRunClearReceipt;
}

/** One answer: a reading, a removal receipt, a run, a clear, or a refusal. */
export type DreamRunReply =
  | DreamRunReadingReply
  | DreamRunRemoveNoteReply
  | DreamRunStartedReply
  | DreamRunClearReply
  | DreamRunFailureReply;

/** The dream route: one operation in, one answer out, and nothing pushed after. */
export const DREAM_RUN_CHANNEL = "bridge:control.dream.run";
