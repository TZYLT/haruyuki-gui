/**
 * The desktop window's half of `/maintenance feedback`.
 *
 * ## Why this is a renderer module
 *
 * The shared command table resolves `/maintenance feedback` to one canonical
 * path, and the shared run store draws the receipt. Neither of them knows which
 * pane asked, which binding it shows, or which claim attributes the request to
 * that pane: those are the window's facts. This module is the adapter between the
 * two. It declares the one action the domain contributes, builds the section the
 * pane's command slot composes, and turns one answer into the receipt line the
 * input area draws.
 *
 * ## Why the receipt is English machine text
 *
 * A receipt is not something the agent said, and the shared toolbar draws it
 * verbatim: the route's refusal sentences and these receipts all travel as
 * English ASCII so a log and a page read the same words. The receipt names the
 * absolute path and the byte count, repeats the host's masked-content
 * description, and says what did not happen -- nothing was sent anywhere.
 *
 * ## Why the folder is opened by a second run, not by the first
 *
 * The export writes and reports; it does not open a window on top of the reader.
 * Opening the location is its own run of the same command, so the button a
 * receipt describes is one the reader can also type: `/maintenance feedback
 * open`. The route resolves the folder itself, so this module never names a path
 * the host would open.
 *
 * ## What it never does
 *
 * It reads no transcript, writes nothing itself, and names no file path. The main
 * process re-checks the claim, the binding and the write behind every request
 * this module builds.
 */

import {
  createDomainActionCatalog,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
} from "@haruyuki/ui";

import type { PaneCommandSection } from "./conversation-command-composition.js";
import { domainActionSection } from "./conversation-command-composition.js";
import { reportDiagnostic } from "./diagnostics.js";
import { FEEDBACK_REPORT_CHANNEL, type FeedbackWireRequest } from "../shared/channels/feedback.js";

/** The canonical path this domain contributes. */
export const FEEDBACK_COMMAND_PATH = "maintenance feedback";

/** The argument that opens the folder the last report went to. */
export const FEEDBACK_OPEN_ARGUMENT = "open";

/**
 * The words on the receipt's one follow-up button.
 *
 * The host supplies it, like the rest of a maintenance receipt: a receipt is
 * machine text and its reader can compare the page's button with the sentence
 * the same command prints when typed.
 */
export const FEEDBACK_OPEN_LABEL = "Open location";

/**
 * The actions this window declares.
 *
 * One `write` action: the export writes a real file, which is the strongest gate
 * it needs. Opening the folder is the same action's second form, not a second
 * declaration, because a host that can write the report can always show it.
 */
export const DESKTOP_FEEDBACK_ACTIONS: DomainActionGroup = {
  domain: "maintenance",
  actions: [{ action: "feedback", kind: "write", path: FEEDBACK_COMMAND_PATH }],
};

/** The typed table built from {@link DESKTOP_FEEDBACK_ACTIONS}. */
export const DESKTOP_FEEDBACK_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(DESKTOP_FEEDBACK_ACTIONS);

/** The usage line a malformed feedback command is refused with. */
export const FEEDBACK_USAGE = `usage: /${FEEDBACK_COMMAND_PATH} | /${FEEDBACK_COMMAND_PATH} ${FEEDBACK_OPEN_ARGUMENT}`;

/** The one member of the preload bridge this section uses. */
export interface FeedbackCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface FeedbackCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
  /** The engine home token the runtime published. */
  readonly home: string;
  /** The activation of that home the window is serving. */
  readonly generation: number;
}

/** What the window supplies to build one pane's section. */
export interface FeedbackCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: FeedbackCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: FeedbackCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /** The agent the window shows now, for the late-answer guard. */
  readonly currentAgentId?: () => string | null;
  /** The conversation the window shows now, for the late-answer guard. */
  readonly currentConversationId?: () => string | null;
  /** Diagnostic sink; codes only, never a path or the reader's text. */
  readonly report?: (code: string, detail?: Record<string, unknown>) => void;
}

/** One request, with the claim left out until the press is handled. */
type FeedbackCommandRequest =
  | { readonly verb: "export"; readonly target: FeedbackWireRequest["target"] }
  | { readonly verb: "reveal"; readonly target: FeedbackWireRequest["target"] };

/** The report view this module reads out of one answer. */
interface FeedbackReceiptView {
  readonly path: string;
  readonly bytes: number;
  readonly description: string;
}

/** One answer, read without trusting its shape. */
type ParsedReply =
  | { readonly ok: true; readonly verb: "export"; readonly report: FeedbackReceiptView }
  | { readonly ok: true; readonly verb: "reveal"; readonly path: string }
  | { readonly ok: false; readonly code: string; readonly detail: string; readonly sent: boolean };

/** @param value any value @returns whether it is a non-array object */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns whether it is a non-blank string */
function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

/**
 * Read one route answer.
 *
 * A successful answer that this page cannot read becomes `null`, which the
 * caller reports as unknown rather than as a refusal: the file may exist, and a
 * refusal would invite a retry that writes a second report.
 *
 * @param value whatever crossed the bridge
 * @returns the answer, or `null` when this window cannot read it
 */
function replyOf(value: unknown): ParsedReply | null {
  if (!isRecord(value)) return null;

  if (value["ok"] === false) {
    const code = value["code"];
    const detail = value["detail"];

    if (!isText(code) || typeof detail !== "string") return null;

    return { ok: false, code, detail, sent: value["sent"] === true };
  }

  if (value["ok"] !== true) return null;

  if (value["verb"] === "reveal") {
    return isText(value["path"]) ? { ok: true, verb: "reveal", path: value["path"] } : null;
  }

  if (value["verb"] === "export" && isRecord(value["report"])) {
    const report = value["report"];
    const path = report["path"];
    const bytes = report["bytes"];
    const description = report["description"];

    if (!isText(path) || typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
      return null;
    }

    return {
      ok: true,
      verb: "export",
      report: {
        path,
        bytes,
        description: typeof description === "string" ? description : "",
      },
    };
  }

  return null;
}

/**
 * The receipt one written report is drawn with.
 *
 * @param report what the host answered
 * @returns the receipt line, path first so a reader can copy it
 */
export function feedbackExportReceipt(report: FeedbackReceiptView): string {
  const description =
    report.description === ""
      ? "contents: the shell's own diagnostics records"
      : report.description;

  return [
    `saved a local feedback report to ${report.path} (${report.bytes} bytes)`,
    description,
    "nothing was sent anywhere; this file stays on this machine.",
    `Run /${FEEDBACK_COMMAND_PATH} ${FEEDBACK_OPEN_ARGUMENT} to show the folder.`,
  ].join("\n");
}

/**
 * The receipt one revealed folder is drawn with.
 *
 * @param folder the absolute path the host opened
 * @returns the receipt line
 */
export function feedbackRevealReceipt(folder: string): string {
  return `opened the local feedback folder: ${folder}`;
}

/**
 * The sentence one refusal is drawn with.
 *
 * The route's own detail already says what was refused and why, and a failed
 * write's detail is the operating system's message: replacing it with a sentence
 * of this module's own would be a guess about a directory this side cannot see.
 *
 * @param reply the refusal the route answered with
 * @returns the sentence to draw, never empty
 */
export function feedbackRefusalText(reply: { readonly detail: string }): string {
  return reply.detail === "" ? "the feedback report was not written." : reply.detail;
}

/**
 * Build the feedback section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot run the path
 */
export function buildFeedbackCommandSection(
  input: FeedbackCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const report = input.report ?? reportDiagnostic;

  const target = {
    agentId: binding.agentId,
    conversationId: binding.conversationId,
    scope: { home: binding.home, generation: binding.generation },
  };

  /**
   * Whether the pane still shows the pair this request was filed under.
   *
   * A report that outlived its pane belongs to the binding that asked for it; a
   * receipt drawn against the pane now on screen would describe a write this
   * reader did not request.
   *
   * @returns whether the pane still shows the captured pair
   */
  const stillBound = (): boolean => {
    try {
      const agentId = input.currentAgentId?.() ?? binding.agentId;
      const conversationId = input.currentConversationId?.() ?? binding.conversationId;

      return agentId === binding.agentId && conversationId === binding.conversationId;
    } catch {
      return false;
    }
  };

  /**
   * Send one request under the claim the pane presents now.
   *
   * @param request the verb and the target
   * @returns the route's answer, or the arm that stands in for one
   */
  const send = async (
    request: FeedbackCommandRequest,
  ): Promise<ReloadCommandResult | ParsedReply> => {
    let claim: string | null;

    try {
      claim = input.claim();
    } catch {
      claim = null;
    }

    if (claim === null || claim === "") {
      return {
        kind: "refused",
        reason:
          "this pane has no verified claim yet, so no feedback report was written. Run the command again once the conversation is bound.",
      };
    }

    let answer: unknown;

    try {
      answer = await bridge.invoke(FEEDBACK_REPORT_CHANNEL, { ...request, claim });
    } catch {
      // The route answers rather than throws; a throw means nothing proves whether
      // the report was written, so the outcome stays unknown rather than refused.
      return { kind: "unknown" };
    }

    const reply = replyOf(answer);

    return reply ?? { kind: "unknown" };
  };

  /** Export one report, or report why there is none. */
  const exportReport = async (): Promise<ReloadCommandResult> => {
    if (!stillBound()) return { kind: "unknown" };

    const reply = await send({ verb: "export", target });

    if ("kind" in reply) return reply;
    if (!stillBound()) return { kind: "unknown" };

    if (!reply.ok) {
      return reply.sent
        ? { kind: "unknown" }
        : { kind: "refused", reason: feedbackRefusalText(reply) };
    }

    if (reply.verb !== "export") {
      return { kind: "unknown" };
    }

    return {
      kind: "completed",
      output: feedbackExportReceipt(reply.report),
      // The receipt's one follow-up: open the folder it just named. The button's
      // verb is fire-and-forget by contract, so a refusal it meets is recorded in
      // the shell log; the same command typed as `/maintenance feedback open`
      // draws that sentence in the receipt instead.
      action: {
        label: FEEDBACK_OPEN_LABEL,
        run: () => {
          void openFolder().then((outcome) => {
            if (outcome.kind === "refused") report("feedback.reveal-refused");
            else if (outcome.kind === "unknown") report("feedback.reveal-unknown");
          });
        },
      },
    };
  };

  /** Open the folder the reports are written to. */
  const openFolder = async (): Promise<ReloadCommandResult> => {
    if (!stillBound()) return { kind: "unknown" };

    const reply = await send({ verb: "reveal", target });

    if ("kind" in reply) return reply;
    if (!stillBound()) return { kind: "unknown" };

    if (!reply.ok) {
      return reply.sent
        ? { kind: "unknown" }
        : { kind: "refused", reason: feedbackRefusalText(reply) };
    }

    return reply.verb === "reveal"
      ? { kind: "completed", output: feedbackRevealReceipt(reply.path) }
      : { kind: "unknown" };
  };

  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    if (action.path !== FEEDBACK_COMMAND_PATH) {
      return Promise.resolve({ kind: "refused", reason: null });
    }

    const words = args.trim();

    if (words === "") return exportReport();
    if (words === FEEDBACK_OPEN_ARGUMENT) return openFolder();

    return Promise.resolve({ kind: "refused", reason: FEEDBACK_USAGE });
  };

  return domainActionSection({ catalog: DESKTOP_FEEDBACK_CATALOG, run });
}
