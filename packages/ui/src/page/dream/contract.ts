/**
 * What the dream page is handed, and what it may ask a host to do.
 *
 * ## Why the page takes an injection instead of reaching for a transport
 *
 * Dream is the engine's background run over an agent's own memory. The data
 * surface that validates and decodes its local requests lives in
 * `@haruyuki/core`; the transport, the scope and the connection belong to the
 * shell that mounted the page. Neither shell may give the renderer a socket, and
 * a page that minted request ids would have to know wire vocabulary this package
 * deliberately does not carry. So every fact arrives as data and every action
 * arrives as a function, exactly the way the settings and compaction pages take
 * their verbs.
 *
 * The consequence is that this module names no capability, no command id and no
 * engine message. A host with no dream link can still mount the page and hand it
 * read verbs that resolve to a failure; the page then says the value is unknown
 * rather than drawing a default.
 *
 * ## Why the reading is a union instead of a nullable value
 *
 * `null` already means something precise in the engine's own status: no run is
 * recorded, and no idle window holds the next evaluation. If the page also used
 * `null` for "the host never read this", a reader would not be able to tell
 * "nothing has run" from "nobody has looked". {@link DreamReading} keeps those
 * apart: `unknown` is the page saying it has not been told, and the ready arm
 * carries the engine's own two meanings unchanged. This is the difference the
 * task calls "write unknown for unknown".
 *
 * ## Why a declined run is not a failure value
 *
 * The engine answers a declined manual run with a *successful* reply whose
 * `started` is `false` and whose `reason` explains the decline. The data surface
 * turns that into a `refused` failure so that a caller cannot mistake it for a
 * started run; the page accepts either spelling in {@link DreamRunReceipt} and
 * {@link DreamFailureView}, and both reach one display state that says the engine
 * declined. A refusal is the engine's considered answer, not a broken link, and
 * the page never paints it green: nothing started, so nothing is reported as
 * started.
 *
 * ## Why the settings patch is the whole trio
 *
 * The page writes exactly the three knobs it draws: the master switch, the
 * per-run budget and the tier switches. Sending all three every time (rather than
 * only the changed ones) means a host does not have to reconstruct a partial
 * patch from a draft diff, and a save cannot silently leave one of the drawn
 * controls unset. The host maps this shape onto the engine patch; the page does
 * not know the engine's spelling.
 *
 * ## Scope
 *
 * The queue and the status are per agent; the conversation id is not a selector
 * but the engine drops a scoped frame without one. The page therefore does not
 * carry either id itself: the host binds every verb to one scope and mounts the
 * page with {@link DreamPageProps.scopeKey} so a host that switches agent
 * remounts the surface instead of drawing one agent's queue under another's
 * heading.
 */

import type { DreamTranslate } from "./copy.js";

/**
 * Longest note text accepted, measured after trimming.
 *
 * Mirrors the queue's own rule so an over-long note is refused here instead of
 * travelling to the engine to be refused there. The host's data surface checks
 * the same bound again; the page repeats it because the reader deserves the
 * refusal before a round trip, not because it is the authority.
 */
export const DREAM_NOTE_MAX_CHARS = 2_000;

/** How many notes one agent may queue before an append is refused. */
export const DREAM_NOTE_QUEUE_LIMIT = 50;

/**
 * The largest one-run token budget the page will offer.
 *
 * Mirrors the data surface's own ceiling, exactly the way the note limits above
 * mirror the queue's rules: the host checks the same bound again before it sends,
 * and the engine is the authority, but a field that accepts a number the engine
 * refuses would send the reader to a round trip to learn a rule this page can
 * state. A budget above this is refused before anything is sent, never clamped.
 */
export const DREAM_RUN_BUDGET_MAX_TOKENS = 100_000;

/* ------------------------------------------------------------------------- */
/* Readings                                                                  */
/* ------------------------------------------------------------------------- */

/** One live run, as the status reading reports it. */
export interface DreamRunningView {
  /** The engine's run id. Empty when the engine did not report one. */
  readonly runId: string;
  /** Milliseconds since the epoch. */
  readonly startedAt: number;
  /** Tokens accounted so far. */
  readonly spentTokens: number;
  /** The cap this run was resolved against. */
  readonly budgetTokens: number;
  /** Highest tier reached so far, or `null` before the first tier completes. */
  readonly tier: string | null;
}

/** The newest finished run, as the status reading reports it. */
export interface DreamLastRunView {
  readonly runId: string;
  /** The engine's own word for how the run ended (`completed`, `failed`, ...). */
  readonly status: string;
  /** What caused the run (`idle`, `manual`, `scheduled`). */
  readonly triggerSource: string;
  /** Milliseconds since the epoch. */
  readonly startedAt: number;
  /** Milliseconds since the epoch, or `null` when the run never ended. */
  readonly endedAt: number | null;
}

/** One resolved status reading. */
export interface DreamStatusView {
  /** Whether the master switch is on for this agent. */
  readonly enabled: boolean;
  /** The live run; `null` is a measured "nothing is running". */
  readonly running: DreamRunningView | null;
  /** Earliest next automatic evaluation, ISO; `null` is a measured "no window". */
  readonly nextEligibleAt: string | null;
  /** The newest finished run; `null` is a measured "none recorded". */
  readonly lastRun: DreamLastRunView | null;
}

/* ------------------------------------------------------------------------- */
/* Opening a recorded run                                                    */
/* ------------------------------------------------------------------------- */

/**
 * One recorded run, as the page asks a host to open it.
 *
 * The page names the run, not a conversation: the status reading has no
 * conversation id, so the host resolves one from the hidden records before it
 * navigates and reports back when none matches.
 */
export interface DreamRunOpenRequest {
  /** The engine's run id. */
  readonly runId: string;
  /** The engine's own word for how the run ended. */
  readonly status: string;
  /** What caused the run (`idle`, `manual`, `scheduled`). */
  readonly triggerSource: string;
  /** Milliseconds since the epoch. */
  readonly startedAt: number;
  /** Milliseconds since the epoch, or `null` when the run never ended. */
  readonly endedAt: number | null;
}

/** What a host did with one open request. */
export type DreamRunOpenView =
  | {
      readonly state: "opened";
      /** Whether the transcript it opened is read-only (a hidden record). */
      readonly readOnly: boolean;
    }
  | {
      readonly state: "missing";
      /** Why no transcript was opened; the page draws its own sentence. */
      readonly reason: "no-record" | "no-run" | "read-failed";
    };

/**
 * The three settings knobs this page draws.
 *
 * `tiers` is an open record rather than a closed union: the page enumerates what
 * the read reports, so a tier the engine adds appears as another switch without
 * a page change, and a tier the host does not send is never drawn as a control
 * that would save a value nobody read.
 */
export interface DreamSettingsView {
  readonly enabled: boolean;
  /** Whole tokens above zero, as the resolved settings report it. */
  readonly maxPerRun: number;
  readonly tiers: Readonly<Record<string, boolean>>;
}

/** One settings write: every knob the page draws, not only the changed ones. */
export interface DreamSettingsPatch {
  readonly enabled: boolean;
  readonly maxPerRun: number;
  readonly tiers: Readonly<Record<string, boolean>>;
}

/** One queued note, as the queue reading reports it. */
export interface DreamNoteView {
  readonly id: string;
  /** The note's stored text. Drawn verbatim, never shortened by the page. */
  readonly text: string;
  /** Who wrote it (`user`, `agent`, `dream`); an engine word, drawn as data. */
  readonly author: string;
  /** Milliseconds since the epoch. */
  readonly createdAt: number;
  /** The last run's verdict on the note, or `null` when no run answered it. */
  readonly lastOutcome: string | null;
}

/**
 * Why an injected action produced no value.
 *
 * The set is the data surface's own reasons collapsed to what changes the
 * sentence a reader needs: a link that could not deliver, a permission refusal, a
 * value the host refused before sending, an engine-side error, an unreadable
 * answer, and the engine's considered decline.
 */
export type DreamFailureKind =
  "refused" | "transport" | "permission" | "engine" | "invalid" | "malformed";

/**
 * One failure, as a host relays it.
 *
 * `message` is the host's sentence (it may already be localised); `engineText` is
 * the engine's own untrusted text, shown for recognition and never parsed for a
 * decision.
 */
export interface DreamFailureView {
  readonly kind: DreamFailureKind;
  readonly message: string;
  readonly engineText: string | null;
}

/** One action's answer: a value, or the failure that prevented one. */
export type DreamOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly failure: DreamFailureView };

/**
 * One reading's state, as the page draws it.
 *
 * `unknown` is "not told"; `loading` is "asked and waiting"; `error` is "asked and
 * could not learn"; `ready` is the value itself.
 */
export type DreamReading<T> =
  | { readonly kind: "unknown" }
  | { readonly kind: "loading" }
  | { readonly kind: "error"; readonly failure: DreamFailureView }
  | { readonly kind: "ready"; readonly value: T };

/* ------------------------------------------------------------------------- */
/* The run receipt                                                           */
/* ------------------------------------------------------------------------- */

/**
 * One manual-run answer, as the engine states it.
 *
 * The `started: false` arm is the declined case: a successful reply that started
 * nothing. The `started: true` arm carries whatever follow-up reading the host
 * could obtain; a missing reading is reported as `null` and `readBackFailures`
 * says why, which is what lets the page say "started, state not read" instead of
 * inventing a state.
 */
export type DreamRunReceipt =
  | {
      readonly started: true;
      /** The engine's run id, or `null` when the reply carried none. */
      readonly runId: string | null;
      /** The status read after the run started, or `null` when that read failed. */
      readonly status: DreamStatusView | null;
      /** The queue read after the run started, or `null` when that read failed. */
      readonly notes: readonly DreamNoteView[] | null;
      /** The follow-up reads that produced nothing; empty when both landed. */
      readonly readBackFailures: readonly DreamFailureView[];
    }
  | {
      readonly started: false;
      /** The engine's sentence explaining the decline. */
      readonly reason: string;
    };

/* ------------------------------------------------------------------------- */
/* The injection                                                             */
/* ------------------------------------------------------------------------- */

/**
 * The verbs a host injects.
 *
 * The three reads are required: a page that cannot read its subject would be a
 * column of unknowns with no way out, and the initial load is the page's whole
 * job. The writes are optional, because a host that can read a status but cannot
 * run or write is a real state (a read-only panel, a tests-only host), and a
 * control that cannot honour its action must be absent or drawn as unavailable
 * rather than as a button that fails on press.
 */
export interface DreamPageActions {
  /** Read the agent's status. */
  readonly readStatus: () => Promise<DreamOutcome<DreamStatusView>>;
  /** Read the agent's resolved dream settings. */
  readonly readSettings: () => Promise<DreamOutcome<DreamSettingsView>>;
  /** Read the agent's queued notes, oldest first. */
  readonly readNotes: () => Promise<DreamOutcome<readonly DreamNoteView[]>>;
  /**
   * Write the three drawn knobs.
   *
   * The answer is the data surface's resolved snapshot; the page does not draw it
   * as the new value. A save is a receipt, and only the fresh read that follows
   * is proof, exactly as the settings sections next door treat a write.
   */
  readonly writeSettings?: (patch: DreamSettingsPatch) => Promise<DreamOutcome<DreamSettingsView>>;
  /**
   * Queue one note.
   *
   * `queuedNotes` is the count this page last read, or `null` when it has no
   * count. The host forwards it to the data surface, which refuses locally when
   * the cap is reached; passing `null` means "let the engine decide".
   */
  readonly addNote?: (
    text: string,
    queuedNotes: number | null,
  ) => Promise<DreamOutcome<DreamNoteView>>;
  /**
   * Remove one note.
   *
   * `deleted: false` is a successful answer: the queue no longer held that note.
   * It is not an error, and the page re-reads the list before saying the note is
   * gone.
   */
  readonly removeNote?: (noteId: string) => Promise<DreamOutcome<{ readonly deleted: boolean }>>;
  /**
   * Start one manual run, optionally bounded to `budgetTokens`.
   *
   * `null` asks for the engine's own per-run budget; a number is a one-run
   * override. The answer is a receipt plus whatever follow-up reading the host
   * could obtain, and a declined launch is refused rather than reported as a
   * started run.
   */
  readonly runNow?: (budgetTokens: number | null) => Promise<DreamOutcome<DreamRunReceipt>>;
  /**
   * Empty the whole note queue in one operation.
   *
   * The answer carries how many notes the atomic clear removed, and the host has
   * already re-read the queue before answering it; the page re-reads once more
   * because the list it draws is the queue, not the receipt. A `0` count is a
   * successful "the queue was already empty", never a failure.
   */
  readonly clearNotes?: () => Promise<DreamOutcome<{ readonly cleared: number }>>;
  /**
   * Open the read-only transcript of one recorded run.
   *
   * The status names a run, not a conversation, so the host resolves the record
   * from the agent's hidden conversations -- by the run id its provenance states,
   * or by the run's origin and start when no record states an id -- and then
   * navigates. A run no hidden record knows about comes back as `missing` with
   * the reason, and the page says so instead of leaving the button without an
   * answer. Absent means this shell has no transcript to open.
   */
  readonly openRun?: (request: DreamRunOpenRequest) => Promise<DreamOutcome<DreamRunOpenView>>;
}

/**
 * Turn one instant into display text.
 *
 * Injected because the two shells and a test each need a different clock
 * presentation, and a page that formatted with the ambient locale would make its
 * own tests depend on the machine. A number is milliseconds since the epoch; a
 * string is an ISO instant the reading supplied and is drawn through the same
 * function so one format serves both.
 */
export type DreamInstantFormatter = (instant: number | string) => string;

/** Props of the dream page. */
export interface DreamPageProps {
  /** The host's verbs. The three reads are required. */
  readonly actions: DreamPageActions;
  /**
   * Wording. Omitted keys keep the module's English defaults, so a shell can
   * translate this page without this package owning the catalogue entries.
   */
  readonly t?: DreamTranslate;
  /** Instant presentation. Defaults to a short locale-neutral stamp. */
  readonly formatInstant?: DreamInstantFormatter;
  /**
   * The scope this page is bound to.
   *
   * A host that changes agent or connection changes this value; the page then
   * starts over instead of carrying one scope's draft, notices and queue into
   * another. An answer that arrives after the change is dropped, because it
   * belongs to the scope that was left.
   */
  readonly scopeKey?: string;
}
