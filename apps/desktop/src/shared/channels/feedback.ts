/**
 * The local feedback report route: one export, and the folder it went to.
 *
 * ## Why the shell has a route for this at all
 *
 * `/maintenance feedback` writes a diagnostics file the reader can inspect
 * themselves. The renderer may not touch the file system, so the write is the
 * main process's: the page asks for one report under its own pane claim and the
 * host answers with the absolute path, the byte count and what went in. Nothing
 * is sent to an external service, and there is no verb that would.
 *
 * ## Why one channel for both verbs
 *
 * The export and the "open location" action are two moments of one report: the
 * folder the second opens is the one the first wrote to, and both are filed under
 * the same confirmed binding. A second channel would let the two disagree about
 * which folder that is.
 *
 * ## Why the reveal carries no path
 *
 * The renderer never names a path the host will open. The request carries the
 * pane's claim and its binding only, and the host resolves the one folder it
 * documents (see `FEEDBACK_FOLDER_NAME` in core). A route that opened a
 * renderer-supplied path would be a general "open anything on this machine"
 * verb, which is not what a receipt's button asks for.
 *
 * The name lives here so the preload allowlist, the main-process registrar and
 * the renderer cannot drift: the preload refuses a name it cannot find, which is
 * what a route that works in the main process and not from the page looks like.
 */

import type { FeedbackContentSummary } from "@haruyuki/core";

/** The one channel the feedback report travels on. */
export const FEEDBACK_REPORT_CHANNEL = "bridge:control.feedback.report";

/** The two verbs the route answers, as the page spells them. */
export const FEEDBACK_OPERATIONS = ["export", "reveal"] as const;

/** One verb from {@link FEEDBACK_OPERATIONS}. */
export type FeedbackOperation = (typeof FEEDBACK_OPERATIONS)[number];

/**
 * The verified binding a request is filed under.
 *
 * Every field is the host's own fact: the claim attributes the request to one
 * pane, the pair names what that pane shows, and the scope names the connection
 * it was read under. A request without all of them is refused before anything is
 * written.
 */
export interface FeedbackTarget {
  readonly agentId: string;
  readonly conversationId: string;
  readonly scope: {
    /** The engine home token, as the runtime published it. */
    readonly home: string;
    /** The connection generation the pane's claim was verified under. */
    readonly generation: number;
  };
}

/**
 * One request over the route.
 *
 * A union rather than one loose shape, so a verb cannot be sent without the
 * claim and the target that attribute it.
 */
export type FeedbackWireRequest =
  | {
      readonly verb: "export";
      readonly claim: string;
      readonly target: FeedbackTarget;
    }
  | {
      readonly verb: "reveal";
      readonly claim: string;
      readonly target: FeedbackTarget;
    };

/**
 * The failure codes the route can answer with.
 *
 * `write-failed` and `reveal-failed` carry the host's own error text: the
 * operating system's sentence is the only thing that can say why a directory
 * refused the file, and a page that replaced it with its own words would be
 * guessing.
 */
export const FEEDBACK_FAILURE_CODES = [
  /** The payload is not a feedback request with a readable claim and target. */
  "invalid-request",
  /** The sender is not a window this process tracks, or the claim is gone. */
  "not-claimed",
  /** The claim still resolves, but to another agent or conversation. */
  "claim-mismatch",
  /** The report could not be written; `detail` is the host's error. */
  "write-failed",
  /** The folder could not be opened; `detail` is the host's error. */
  "reveal-failed",
] as const;

/** One failure code from {@link FEEDBACK_FAILURE_CODES}. */
export type FeedbackFailureCode = (typeof FEEDBACK_FAILURE_CODES)[number];

/** What one written report is, as the receipt draws it. */
export interface FeedbackReportView {
  /** The absolute path of the report file. */
  readonly path: string;
  /** Its size on disk, after the write. */
  readonly bytes: number;
  /** What went into it, for the receipt's masked-content line. */
  readonly contents: FeedbackContentSummary;
  /** The masked-content description, as one English sentence. */
  readonly description: string;
}

/** One refusal, with the host's sentence when it had one. */
export interface FeedbackRefusal {
  readonly ok: false;
  /** The verb the request named, when it decoded that far. */
  readonly verb: FeedbackOperation | null;
  readonly code: FeedbackFailureCode;
  /** English ASCII sentence for a receipt; never translated here. */
  readonly detail: string;
  /** Whether a file may exist despite the refusal. */
  readonly sent: boolean;
}

/** One successful export: where the report went and what it holds. */
export interface FeedbackExportReply {
  readonly ok: true;
  readonly verb: "export";
  readonly report: FeedbackReportView;
}

/** One successful reveal: the folder the host opened. */
export interface FeedbackRevealReply {
  readonly ok: true;
  readonly verb: "reveal";
  /** The absolute path of the folder that was opened. */
  readonly path: string;
}

/** One answer: a report, a revealed folder, or a classified refusal. */
export type FeedbackReply = FeedbackExportReply | FeedbackRevealReply | FeedbackRefusal;
