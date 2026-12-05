/**
 * The dream route.
 *
 * One channel rather than six: the page asks for one dream operation and the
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
 * The manual run is not one of the operations. The engine answers a run request,
 * but it is not registered as a capability in this build, so the route offers no
 * verb for it; a page that lacks the verb draws its own "no manual run" hint
 * instead of a channel nobody answers.
 */

/** The six operations the route answers, as the page spells them. */
export const DREAM_RUN_OPERATIONS = [
  "readStatus",
  "readSettings",
  "writeSettings",
  "readNotes",
  "addNote",
  "removeNote",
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
    });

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

/** One answer: a reading, a removal receipt, or a classified refusal. */
export type DreamRunReply = DreamRunReadingReply | DreamRunRemoveNoteReply | DreamRunFailureReply;

/** The dream route: one operation in, one answer out, and nothing pushed after. */
export const DREAM_RUN_CHANNEL = "bridge:control.dream.run";
