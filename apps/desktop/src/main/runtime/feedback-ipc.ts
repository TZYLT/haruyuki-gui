/**
 * The route over the local feedback report, and what it refuses before writing.
 *
 * ## Why the route fences like the other maintenance verbs
 *
 * `bridge:control.feedback.report` is a write of a real file, so it carries the
 * pane's own claim and the pair that claim was verified for. Every tab of one
 * window arrives over the same sender, so a request naming only an agent and a
 * conversation cannot be attributed to the pane the reader is looking at; the
 * claim is that attribution. A request from another agent or another
 * conversation is refused before the file system is touched.
 *
 * ## What it writes, and what it cannot
 *
 * One report, built by the shared module from the facts collected beside this
 * file: the shell log, the crash list, and the app and engine facts. There is no
 * transcript, message text or settings value in anything this route reads, so
 * the report cannot contain one. The reply names the absolute path, the byte
 * count, what went in and the one-sentence masked-content description the
 * receipt draws.
 *
 * ## Why the reveal names no file
 *
 * The "open location" verb opens the one folder this module documents. The
 * renderer sends no path, so a modified renderer cannot turn the button into
 * "open any file on this machine"; the host resolves the folder itself.
 *
 * ## Why a failure is a value
 *
 * A rejected `invoke` reaches the renderer as an opaque promise rejection, which
 * is the least useful form of "the button did nothing". The operating system's
 * own message travels in `detail` so the receipt can print the real reason.
 */

import {
  createFeedbackReport,
  describeFeedbackContent,
  type FeedbackAppFacts,
  type FeedbackEngineFacts,
  type FeedbackReport,
} from "@haruyuki/core";

import {
  FEEDBACK_REPORT_CHANNEL,
  type FeedbackFailureCode,
  type FeedbackOperation,
  type FeedbackReply,
  type FeedbackReportView,
  type FeedbackTarget,
} from "../../shared/channels/feedback.js";
import {
  ensureFeedbackFolder,
  feedbackCrashList,
  feedbackFolderOf,
  readFeedbackLog,
  writeFeedbackReport,
} from "./feedback-export.js";

/**
 * The channel the route answers on.
 *
 * Re-exported from the shared declaration rather than spelled again here: the
 * preload allowlist and this registrar must name one string, and the catalogue is
 * the one place that string is written.
 */
export const FEEDBACK_IPC_CHANNEL = FEEDBACK_REPORT_CHANNEL;

/** The slice of `ipcMain` this route needs. */
export interface FeedbackReportIpcMain {
  handle(channel: string, listener: (event: unknown, request?: unknown) => unknown): void;
  removeHandler(channel: string): void;
}

/** The one claim lookup this route needs. */
export interface FeedbackClaimRegistry {
  resolve(
    senderKey: string,
    generation: number,
    token: string,
  ): { readonly agentId: string; readonly conversationId: string } | null;
}

/** The sender identity and document generation this route needs. */
export interface FeedbackSenderLedger {
  keyOf(sender: unknown): string | null;
  generationOf(sender: unknown): number;
}

/** The directories a report reads and writes, read at request time. */
export interface FeedbackPaths {
  /** The app's data directory; the feedback folder lives under it. */
  readonly userData: string;
  /** `app.getPath("logs")`, where the daily shell log lives. */
  readonly logDir: string;
}

/** Everything the route is handed by the process that owns it. */
export interface FeedbackReportIpcDeps {
  readonly ipc: FeedbackReportIpcMain;
  readonly bindings: FeedbackClaimRegistry;
  readonly ledger: FeedbackSenderLedger;
  /** The directories to read and write. Read at request time, never cached. */
  readonly paths: () => FeedbackPaths;
  /** The app facts, read at request time. */
  readonly app: () => FeedbackAppFacts;
  /** The engine facts, or `null` when none are readable. */
  readonly engine: () => FeedbackEngineFacts | null;
  /** Open one local folder; resolves `""` on success and a message on failure. */
  readonly openPath: (target: string) => Promise<string>;
  /** Clock, injected so a test can pin the report's name. */
  readonly now?: () => Date;
  /** Diagnostic sink; codes and counters only, never a log line or a path. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
  /** Override the channel name; defaults to the shared declaration. */
  readonly channel?: string;
}

/** Longest agent id, conversation id or claim this route accepts. */
const MAX_ID = 512;

/** One decoded request: a verb, the claim that attributes it, the target it names. */
type DecodedRequest = {
  readonly verb: FeedbackOperation;
  readonly claim: string;
  readonly target: FeedbackTarget;
};

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a bounded non-blank string, or `null` */
function idOf(value: unknown): string | null {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  return trimmed === "" || trimmed.length > MAX_ID ? null : trimmed;
}

/** @param value any value @returns its message, or its string form */
function detailOf(value: unknown): string {
  if (value instanceof Error) return value.message;

  try {
    return String(value);
  } catch {
    return "unknown error";
  }
}

/**
 * The target a request names, or `null` when any quarter is unusable.
 *
 * A home token is never invented from another field and a generation is never
 * defaulted: the route compares the exact pair the claim verified, and a
 * fabricated quarter would name a connection nobody bound.
 *
 * @param value the request's `target` field
 * @returns the target, or `null`
 */
function targetOf(value: unknown): FeedbackTarget | null {
  if (!isRecord(value)) return null;

  const agentId = idOf(value["agentId"]);
  const conversationId = idOf(value["conversationId"]);
  const scope = value["scope"];
  const home = isRecord(scope) ? idOf(scope["home"]) : null;
  const generation = isRecord(scope) ? scope["generation"] : null;

  if (
    agentId === null ||
    conversationId === null ||
    home === null ||
    typeof generation !== "number" ||
    !Number.isSafeInteger(generation) ||
    generation < 1
  ) {
    return null;
  }

  return { agentId, conversationId, scope: { home, generation } };
}

/**
 * Decode one request.
 *
 * @param value the request, unvalidated
 * @returns the decoded request, or the failure that stands in for one
 */
function decodeRequest(
  value: unknown,
):
  | { readonly ok: true; readonly request: DecodedRequest }
  | { readonly ok: false; readonly verb: FeedbackOperation | null; readonly detail: string } {
  if (!isRecord(value)) {
    return { ok: false, verb: null, detail: "the request is not an object" };
  }

  const rawVerb = value["verb"];

  if (rawVerb !== "export" && rawVerb !== "reveal") {
    return { ok: false, verb: null, detail: "the request names no feedback operation" };
  }

  const claim = idOf(value["claim"]);

  if (claim === null) {
    return { ok: false, verb: rawVerb, detail: "the request presents no pane claim" };
  }

  const target = targetOf(value["target"]);

  if (target === null) {
    return {
      ok: false,
      verb: rawVerb,
      detail: "the request needs an agent, a conversation and the connection they were read under",
    };
  }

  return { ok: true, request: { verb: rawVerb, claim, target } };
}

/** One refusal, in the shape the renderer's port already branches on. */
function refusal(
  verb: FeedbackOperation | null,
  code: FeedbackFailureCode,
  detail: string,
  sent = false,
): FeedbackReply {
  return { ok: false, verb, code, detail, sent };
}

/**
 * Export one report and answer where it went.
 *
 * @param deps the route's dependencies
 * @param request the decoded request
 * @returns the report's view, or the failure that prevented it
 */
async function exportReport(
  deps: FeedbackReportIpcDeps,
  request: DecodedRequest,
): Promise<FeedbackReply> {
  const log = deps.log ?? ((): void => undefined);
  const at = deps.now === undefined ? new Date() : deps.now();

  let report: FeedbackReport;
  let bytes: number;
  let reportPath: string;

  try {
    const paths = deps.paths();
    const read = await readFeedbackLog(paths.logDir, at);

    report = createFeedbackReport({
      generatedAt: at,
      app: deps.app(),
      engine: deps.engine(),
      scope: {
        agentId: request.target.agentId,
        conversationId: request.target.conversationId,
        home: request.target.scope.home,
        generation: request.target.scope.generation,
      },
      log: {
        records: read.records,
        read: read.read,
        unreadableLines: read.unreadableLines,
      },
      crashRecords: feedbackCrashList(paths.userData),
    });

    const written = await writeFeedbackReport(
      feedbackFolderOf(paths.userData),
      report.fileName,
      report.text,
    );

    bytes = written.bytes;
    reportPath = written.path;
  } catch (error) {
    log("feedback.export-failed", { code: "write-failed" });

    return refusal("export", "write-failed", `the report could not be written: ${detailOf(error)}`);
  }

  const view: FeedbackReportView = {
    path: reportPath,
    bytes,
    contents: report.summary,
    description: describeFeedbackContent(report.summary),
  };

  log("feedback.exported", {
    bytes,
    logRecords: report.summary.logRecords,
    crashRecords: report.summary.crashRecords,
  });

  return { ok: true, verb: "export", report: view };
}

/**
 * Open the documented feedback folder.
 *
 * @param deps the route's dependencies
 * @returns the folder's path, or the failure that prevented opening it
 */
async function revealFolder(deps: FeedbackReportIpcDeps): Promise<FeedbackReply> {
  const log = deps.log ?? ((): void => undefined);

  let folder: string;

  try {
    folder = await ensureFeedbackFolder(deps.paths().userData);
  } catch (error) {
    log("feedback.reveal-failed", { code: "folder" });

    return refusal(
      "reveal",
      "reveal-failed",
      `the feedback folder could not be created: ${detailOf(error)}`,
    );
  }

  let failure: string;

  try {
    failure = await deps.openPath(folder);
  } catch (error) {
    log("feedback.reveal-failed", { code: "open" });

    return refusal(
      "reveal",
      "reveal-failed",
      `the feedback folder could not be opened: ${detailOf(error)}`,
    );
  }

  if (failure !== "") {
    log("feedback.reveal-refused", { code: "open" });

    return refusal(
      "reveal",
      "reveal-failed",
      `the feedback folder could not be opened: ${failure}`,
    );
  }

  log("feedback.revealed");

  return { ok: true, verb: "reveal", path: folder };
}

/**
 * Register the route, at most once per `ipcMain`.
 *
 * @param deps the route's dependencies
 * @returns an idempotent unregister
 */
export function registerFeedbackReportIpc(deps: FeedbackReportIpcDeps): () => void {
  const channel = deps.channel ?? FEEDBACK_IPC_CHANNEL;
  const log = deps.log ?? ((): void => undefined);

  deps.ipc.handle(channel, async (event, raw): Promise<unknown> => {
    const sender = isRecord(event) ? event["sender"] : null;
    const senderKey = deps.ledger.keyOf(sender);

    if (senderKey === null) {
      log("feedback.sender-refused");

      return refusal(
        null,
        "not-claimed",
        "the request did not come from a window this process tracks",
      );
    }

    const decoded = decodeRequest(raw);

    if (!decoded.ok) {
      log("feedback.invalid-request");

      return refusal(decoded.verb, "invalid-request", decoded.detail);
    }

    const generation = deps.ledger.generationOf(sender);
    const pane = deps.bindings.resolve(senderKey, generation, decoded.request.claim);

    if (pane === null) {
      log("feedback.claim-refused", { verb: decoded.request.verb });

      return refusal(
        decoded.request.verb,
        "not-claimed",
        "the pane claim is not current in this window",
      );
    }

    const target = decoded.request.target;

    if (target.agentId !== pane.agentId || target.conversationId !== pane.conversationId) {
      log("feedback.target-not-claimed", { verb: decoded.request.verb });

      return refusal(
        decoded.request.verb,
        "claim-mismatch",
        "the claim belongs to another agent or conversation, so nothing was written",
      );
    }

    return decoded.request.verb === "export"
      ? exportReport(deps, decoded.request)
      : revealFolder(deps);
  });

  let disposed = false;

  return () => {
    if (disposed) return;

    disposed = true;
    deps.ipc.removeHandler(channel);
  };
}
