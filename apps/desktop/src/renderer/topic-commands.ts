/**
 * The topic family's command section: `/topic show`, the signed title form,
 * `list` and `search`, all read through the data plane the topic page already
 * mounts.
 *
 * ## Where the title/summary split comes from
 *
 * The split is not decided here. It is the terminal application's own rule,
 * transcribed into the shared command module both shells read, so a line typed in
 * this window and the same line typed in the terminal record the same marker. The
 * summary is the positional text after a quoted title; `--summary` is not a flag
 * and this shell does not invent one.
 *
 * ## Why the section drives the page's own transport
 *
 * The page rewrites a marker's span through `bridge:control.topic.show`, whose
 * reply the main process builds by re-resolving the pane's claim. A command that
 * reached the transcript by another path would be a second answer to the same
 * question, and the first one to disagree would be the one on screen. So a read
 * here is `createTopicTransport(...).show(...)`, and an export is the same
 * channel and the same `operation: "export"` the page's export control sends --
 * with one extra member, the absolute target the reader typed (`--out`), which
 * the host exporter uses instead of opening its choice dialog.
 *
 * ## Why the receipt states truncation
 *
 * The data plane cuts the displayed body at its byte budget and keeps the whole
 * span for the export. A receipt that printed only the body would look complete
 * while dropping messages, so the header counts what was shown and what was not,
 * names the tier the reader asked for, and says which command reaches the rest.
 * The numbers are the reading's own: this module recomputes no byte count.
 *
 * ## Why a cancel is a result
 *
 * The host's confirmation is part of the write. A cancellation is the reader's
 * answer, so it ends the run as a receipt that says nothing was written; only a
 * write that failed, or a refusal, keeps the reader's line in front of them.
 *
 * ## Why a relative path is refused here
 *
 * A relative target needs a trusted base directory, and this shell has none to
 * hand: the engine child runs in the application's own data directory, which is
 * not a directory the reader chose for exports. Resolving against the process
 * directory would guess, so the command refuses and says so instead of writing
 * somewhere the reader never named.
 */

import {
  createDomainActionCatalog,
  readTopicListArguments,
  readTopicMarkArguments,
  readTopicSearchKeyword,
  topicListReceipt,
  topicMarkMissingTitle,
  topicMarkReceipt,
  topicSearchReceipt,
  TOPIC_COMMAND_USAGE,
  type DomainAction,
  type DomainActionCatalog,
  type DomainActionGroup,
  type ReloadCommandResult,
  type TopicMarkReadBack,
  type TopicReceiptRow,
} from "@haruyuki/ui";

import {
  domainActionSection,
  type PaneCommandSection,
} from "./conversation-command-composition.js";
import { isRecord, listViewOf, markReplyOf, numberOf, textOf } from "./topic-command-answer.js";
import {
  createTopicTransport,
  TOPIC_TRANSPORT_CHANNELS,
  TOPIC_TRANSPORT_FAILURE_CODES,
  type TopicTransportFailureCode,
} from "./topic-transport.js";

/** The canonical paths, in the spellings the command tree declares. */
export const TOPIC_COMMAND_PATHS = Object.freeze({
  hub: "topic",
  show: "topic show",
  list: "topic list",
  search: "topic search",
  mark: "topic mark",
} as const);

/** The words this build runs, and the hub that explains the family. */
const TOPIC_ACTIONS: DomainActionGroup = {
  domain: "topic",
  actions: [
    // The export is this action's `--out` form, so the gate is the strongest one
    // it can need: a write. A read-only show still passes a write gate, which is
    // the safe direction for a gate to be wrong in.
    { action: "show", kind: "write", path: TOPIC_COMMAND_PATHS.show },
    // The same reasoning holds for `mark`: the write is the whole action.
    { action: "mark", kind: "write", path: TOPIC_COMMAND_PATHS.mark },
    { action: "list", kind: "read", path: TOPIC_COMMAND_PATHS.list },
    { action: "search", kind: "read", path: TOPIC_COMMAND_PATHS.search },
    // The hub is the bare title form; its write passes the same gate as `mark`.
    { action: "hub", kind: "write", path: TOPIC_COMMAND_PATHS.hub },
  ],
};

/** The typed table this section advertises. */
export const DESKTOP_TOPIC_COMMAND_CATALOG: DomainActionCatalog =
  createDomainActionCatalog(TOPIC_ACTIONS);

/** The usage line every refusal repeats. */
export const TOPIC_SHOW_USAGE = "usage: /topic show <#n|title> [--full] [--out <path>]";

/** The one member of the preload bridge this section uses. */
export interface TopicCommandBridge {
  invoke(channel: string, payload?: unknown): Promise<unknown>;
}

/** The confirmed binding a request is filed under. */
export interface TopicCommandBinding {
  readonly agentId: string;
  readonly conversationId: string;
}

/** What the window supplies to build one pane's section. */
export interface TopicCommandSectionInput {
  /** The preload bridge, or `null` when the page has none. */
  readonly bridge: TopicCommandBridge | null;
  /** The pane's confirmed binding, or `null` before one is settled. */
  readonly binding: TopicCommandBinding | null;
  /** The pane claim, read at press time: a re-bind replaces the token. */
  readonly claim: () => string | null;
  /**
   * Ask the page to re-read its topic index, once a mark has been accepted.
   *
   * Called only after the engine confirmed the marker and its read-back, never
   * before: a refusal must not cost a read, and a refresh that raced the write
   * would repaint the index from before the mark and make a successful mark look
   * lost.
   */
  readonly onMarked?: () => void;
}

/* ------------------------------------------------------------------------- */
/* Reading the arguments                                                     */
/* ------------------------------------------------------------------------- */

/** What one `/topic show` line asked for. */
export interface TopicShowArguments {
  /** `#3`, `3`, or a title; forwarded and resolved by the data plane. */
  readonly selector: string;
  /** Ask for the wider text tier instead of the ordinary one. */
  readonly full: boolean;
  /** The absolute file to write, or `null` for a read-only show. */
  readonly out: string | null;
}

/** The two flags the declared window carries. */
const TOPIC_SHOW_FLAGS = new Set(["--full", "--out"]);

/**
 * Read one `--out` value, including a quoted path.
 *
 * A path may contain spaces, and quoting is the only way a whitespace-split line
 * can carry one. A quote that never closes is the reader's unfinished word, not a
 * path with a quote in it, so it is refused with the usage line rather than
 * written under a name nobody chose.
 *
 * @param words the tokens after the flag
 * @param from the first token of the value
 * @returns the value and the next index, or `null` when the value is unusable
 */
function readPathValue(
  words: readonly string[],
  from: number,
): { readonly value: string; readonly next: number } | null {
  const first = words[from];

  if (first === undefined) return null;

  if (!first.startsWith('"')) return { value: first, next: from + 1 };

  const parts: string[] = [];
  let index = from;

  while (index < words.length) {
    const part = words[index] ?? "";

    parts.push(index === from ? part.slice(1) : part);
    index += 1;

    if (part.endsWith('"') && (index > from + 1 || part.length > 1)) break;
    if (index >= words.length) return null;
  }

  const joined = parts.join(" ").replace(/"$/, "");

  return joined === "" ? null : { value: joined, next: index };
}

/**
 * Write a path the way a command line accepts one.
 *
 * Only an absolute path can be written from this shell: there is no trusted base
 * directory to resolve a relative one against, so a relative target would be a
 * guess about which folder the reader meant. Windows drive paths, UNC shares and
 * POSIX paths are the three shapes this build can see.
 *
 * @param target the reader's path
 * @returns whether it is absolute
 */
export function isAbsoluteTopicTarget(target: string): boolean {
  return /^[A-Za-z]:[\\/]/u.test(target) || target.startsWith("\\\\") || target.startsWith("/");
}

/** What reading one show line came to. */
export type TopicShowArgumentReading =
  | { readonly ok: true; readonly value: TopicShowArguments }
  | { readonly ok: false; readonly reason: string };

/**
 * Read `/topic show`'s words into the data plane's selector and the two options.
 *
 * The split follows the tree's own rule: only a flag the node declares is a flag,
 * while every other word -- including one that starts with `--` -- is the
 * reader's text. A topic really can be called `--release`, and an action that
 * rewrote that spelling would address another topic.
 *
 * @param raw everything the reader typed after the path
 * @returns the arguments, or the sentence the line is refused with
 */
export function readTopicShowArguments(raw: string): TopicShowArgumentReading {
  const words = raw.trim() === "" ? [] : raw.trim().split(/\s+/u);
  const selectorWords: string[] = [];
  let full = false;
  let out: string | null = null;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";

    if (word === "--full") {
      if (full) return { ok: false, reason: `--full is given twice. ${TOPIC_SHOW_USAGE}` };

      full = true;
      continue;
    }

    if (word === "--out") {
      if (out !== null) return { ok: false, reason: `--out is given twice. ${TOPIC_SHOW_USAGE}` };

      const next = words[index + 1];

      if (next === undefined || TOPIC_SHOW_FLAGS.has(next)) {
        return { ok: false, reason: `--out needs a file path. ${TOPIC_SHOW_USAGE}` };
      }

      const value = readPathValue(words, index + 1);

      if (value === null) {
        return { ok: false, reason: `--out needs one closed file path. ${TOPIC_SHOW_USAGE}` };
      }

      out = value.value;
      index = value.next - 1;
      continue;
    }

    selectorWords.push(word);
  }

  if (selectorWords.length === 0) {
    return { ok: false, reason: `a topic is required. ${TOPIC_SHOW_USAGE}` };
  }

  const selector = selectorWords.join(" ");

  if (out !== null && !isAbsoluteTopicTarget(out)) {
    return {
      ok: false,
      reason: `--out must be an absolute path: this window has no working directory of its own to resolve ${out} against, so nothing was written. ${TOPIC_SHOW_USAGE}`,
    };
  }

  return { ok: true, value: { selector, full, out } };
}

/* ------------------------------------------------------------------------- */
/* Reading the answers                                                       */
/* ------------------------------------------------------------------------- */

/** Every fact the receipt prints, taken from the reading unchanged. */
export interface TopicShowView {
  readonly markerNumber: number | null;
  readonly title: string | null;
  readonly createdBy: string | null;
  readonly createdAt: string | null;
  /** The displayed body, already cut to the budget. */
  readonly body: string;
  readonly messageCount: number | null;
  readonly shownMessageCount: number | null;
  readonly omittedMessageCount: number | null;
  readonly bytes: number | null;
  readonly completeBytes: number | null;
  readonly budgetBytes: number | null;
  readonly truncated: boolean;
  readonly newerMessageCount: number | null;
  readonly endsConversation: boolean;
}

/**
 * Read one preview reading into the facts the receipt prints.
 *
 * A reading the data plane built always carries these members; a reply that lost
 * one is answered `null` rather than reported, because a receipt that invented a
 * count would be worse than a sentence saying the answer could not be read.
 *
 * @param value what the transport answered
 * @returns the view, or `null` when it is not a preview reading
 */
export function topicShowViewOf(value: unknown): TopicShowView | null {
  if (!isRecord(value)) return null;

  const target = value["target"];
  const body = value["body"];

  if (!isRecord(target) || typeof body !== "string") return null;

  if (typeof value["truncated"] !== "boolean") return null;

  return {
    markerNumber: numberOf(target["markerNumber"]),
    title: textOf(target["title"]),
    createdBy: textOf(target["createdBy"]),
    createdAt: textOf(target["createdAt"]),
    body,
    messageCount: numberOf(value["messageCount"]),
    shownMessageCount: numberOf(value["shownMessageCount"]),
    omittedMessageCount: numberOf(value["omittedMessageCount"]),
    bytes: numberOf(value["bytes"]),
    completeBytes: numberOf(value["completeBytes"]),
    budgetBytes: numberOf(value["budgetBytes"]),
    truncated: value["truncated"],
    newerMessageCount: numberOf(value["newerMessageCount"]),
    endsConversation: value["endsConversation"] === true,
  };
}

/** One export receipt, as the route measured it on disk. */
export interface TopicExportView {
  readonly path: string;
  readonly bytes: number;
  readonly overwritten: boolean;
}

/**
 * Read one export receipt.
 *
 * @param value what the bridge answered
 * @returns the receipt, or `null` when it does not state a path and its size
 */
export function topicExportViewOf(value: unknown): TopicExportView | null {
  if (!isRecord(value)) return null;

  const receipt = value["receipt"];

  if (!isRecord(receipt)) return null;

  const path = textOf(receipt["path"]);
  const bytes = numberOf(receipt["bytes"]);

  if (path === null || bytes === null) return null;

  return { path, bytes, overwritten: receipt["overwritten"] === true };
}

/** One classified failure the routes answer with. */
export interface TopicCommandFailure {
  readonly code: TopicTransportFailureCode;
  readonly detail: string;
  readonly engineText: string | null;
}

/**
 * Read one classified refusal out of an answer.
 *
 * @param value the answer's record
 * @returns the failure, or `null` when the shape is not one
 */
function failureOf(value: Record<string, unknown>): TopicCommandFailure | null {
  const code = value["code"];
  const detail = value["detail"];
  const engineText = value["engineText"];

  if (typeof code !== "string") return null;
  if (!(TOPIC_TRANSPORT_FAILURE_CODES as readonly string[]).includes(code)) return null;
  if (typeof detail !== "string") return null;
  if (engineText !== null && typeof engineText !== "string") return null;

  return {
    code: code as TopicTransportFailureCode,
    detail,
    engineText: engineText === null ? null : engineText,
  };
}

/**
 * Whether one refusal proves nothing was sent.
 *
 * The route classifies its own failures. The ones that decide before anything
 * leaves this window are the request, claim, scope and target checks; a transport
 * or decode failure may have happened after the write left, so those two are not
 * refusals and the reader is told the outcome is unknown.
 *
 * @param code the route's code
 * @returns `true` when nothing reached the engine or the file system
 */
function provesNothingSent(code: TopicTransportFailureCode): boolean {
  return (
    code === "invalid-request" ||
    code === "not-claimed" ||
    code === "claim-mismatch" ||
    code === "invalid-target" ||
    code === "refused"
  );
}

/* ------------------------------------------------------------------------- */
/* The receipts                                                              */
/* ------------------------------------------------------------------------- */

/** @param value a number or `null` @returns the number as text, or a dash */
function countText(value: number | null): string {
  return value === null ? "not reported" : String(value);
}

/**
 * The receipt for `/topic show`.
 *
 * The first lines are the reading's own facts, the body follows verbatim, and a
 * truncated body ends with the two commands that reach the rest. Nothing here
 * says the topic is complete unless the reading did.
 *
 * @param reading the preview view
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @param full whether the reader asked for the wide tier
 * @returns the receipt the input area draws
 */
export function topicShowReceipt(
  reading: TopicShowView,
  selector: string,
  scope: string,
  full: boolean,
): string {
  const tier = full ? "wide tier" : "ordinary tier";
  const lines = [`topic show ${selector} for ${scope}`];

  lines.push(
    reading.markerNumber === null
      ? "the marker reported no number"
      : `#${String(reading.markerNumber)} "${reading.title ?? "untitled"}" by ${
          reading.createdBy ?? "an unknown author"
        } at ${reading.createdAt ?? "an unreported time"}`,
  );
  lines.push(
    `messages: ${countText(reading.messageCount)} in the span, ${countText(
      reading.shownMessageCount,
    )} shown, ${countText(reading.omittedMessageCount)} omitted`,
  );
  lines.push(
    `bytes: ${countText(reading.bytes)} of ${countText(reading.completeBytes)}; budget ${countText(
      reading.budgetBytes,
    )} (${tier})`,
  );

  if (reading.newerMessageCount !== null) {
    lines.push(
      reading.endsConversation
        ? "this topic ends the conversation as it stands"
        : `${String(reading.newerMessageCount)} newer messages follow this topic`,
    );
  }

  lines.push("", reading.body);

  if (reading.truncated) {
    lines.push(
      "",
      "the body above is truncated: it does not carry every message of the span.",
      `run /topic show ${selector} --full for the wide tier, or /topic show ${selector} --out <path> to write the complete text.`,
    );
  }

  return lines.join("\n");
}

/**
 * The receipt for an export the reader confirmed.
 *
 * @param receipt where the file is and how many bytes are on it
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt line
 */
export function topicExportReceipt(
  receipt: TopicExportView,
  selector: string,
  scope: string,
): string {
  const written = receipt.overwritten ? "replaced the file that was there" : "created a new file";

  return `topic export ${selector} for ${scope}: wrote ${String(
    receipt.bytes,
  )} bytes to ${receipt.path} (${written}).`;
}

/**
 * The receipt for an export the reader dismissed.
 *
 * A cancellation is the reader's answer, so it is a finished run -- and it writes
 * nothing, which is the fact the sentence leads with.
 *
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt line
 */
export function topicExportCancelledReceipt(selector: string, scope: string): string {
  return `topic export ${selector} for ${scope}: nothing was written; the reader dismissed the host's confirmation.`;
}

/* ------------------------------------------------------------------------- */
/* The section                                                               */
/* ------------------------------------------------------------------------- */

/** The sentence a pane without a claim is refused with. */
const NO_CLAIM = "this pane has no verified claim yet, so the topic request was not sent.";

/** The sentence for an answer whose list rows could not be read. */
const UNREADABLE_LIST = "the topic list answer could not be read.";

/** The sentence for a write answer that carried no marker id. */
const UNREADABLE_MARK = "the topic write answer named no marker, so the write is not confirmed.";

/** The sentence for a show answer that could not be read as a preview. */
const UNREADABLE_SHOW = "the topic preview answer could not be read.";

/** What one read of the topic data plane came to. */
type ShowReply =
  | { readonly ok: true; readonly reading: TopicShowView }
  | { readonly ok: false; readonly failure: TopicCommandFailure | null };

/** What one export request came to. */
type ExportReply =
  | { readonly ok: true; readonly receipt: TopicExportView }
  | { readonly ok: false; readonly failure: TopicCommandFailure | null };

/**
 * Build the topic section one pane contributes to its command slot.
 *
 * @param input the window's bridge, the pane's binding and its claim
 * @returns the section, or `undefined` when this pane cannot reach the route
 */
export function buildTopicCommandSection(
  input: TopicCommandSectionInput,
): PaneCommandSection | undefined {
  const bridge = input.bridge;
  const binding = input.binding;

  if (bridge === null || binding === null) return undefined;

  const scopeText = `${binding.agentId}/${binding.conversationId}`;

  /** The claim the pane holds now, or the refusal the run ends with. */
  const presentedClaim = (): string | ReloadCommandResult => {
    const token = input.claim();

    return token === null ? { kind: "refused", reason: NO_CLAIM } : token;
  };

  /** Read one marker's rebuilt span for the claim this pane holds at press time. */
  const read = async (selector: string, full: boolean, token: string): Promise<ShowReply> => {
    const transport = createTopicTransport({
      bridge,
      claim: {
        token,
        agentId: binding.agentId,
        conversationId: binding.conversationId,
      },
    });
    const reply = await transport.show({
      conversationId: binding.conversationId,
      selector,
      ...(full ? { full: true } : {}),
    });

    if (!reply.ok) return { ok: false, failure: reply };

    const view = topicShowViewOf(reply.reading);

    return view === null ? { ok: false, failure: null } : { ok: true, reading: view };
  };

  /**
   * Write the complete text through the page's export operation, pointed at the
   * target the reader named.
   *
   * The channel and the `operation` are the page's own; the extra member is the
   * absolute target, which the host exporter uses instead of its choice dialog.
   * The claim travels with it, so the main process re-resolves the pane before it
   * writes a byte.
   */
  const write = async (selector: string, target: string, token: string): Promise<ExportReply> => {
    let answer: unknown;

    try {
      answer = await bridge.invoke(TOPIC_TRANSPORT_CHANNELS.show, {
        operation: "export",
        conversationId: binding.conversationId,
        selector,
        target,
        claim: {
          token,
          agentId: binding.agentId,
          conversationId: binding.conversationId,
        },
      });
    } catch {
      return { ok: false, failure: null };
    }

    if (!isRecord(answer) || typeof answer["ok"] !== "boolean") {
      return { ok: false, failure: null };
    }

    if (answer["ok"]) {
      const receipt = topicExportViewOf(answer);

      return receipt === null ? { ok: false, failure: null } : { ok: true, receipt };
    }

    return { ok: false, failure: failureOf(answer) };
  };

  /** Turn a read failure into the run's arm, keeping the reader's line on a refusal. */
  const readFailure = (failure: TopicCommandFailure | null): ReloadCommandResult => {
    if (failure === null) return { kind: "unknown" };

    if (!provesNothingSent(failure.code)) return { kind: "unknown" };

    return {
      kind: "refused",
      reason: failure.engineText === null ? failure.detail : failure.engineText,
    };
  };

  /**
   * Turn a failed export into the run's arm.
   *
   * The three answers are deliberately different. A cancelled confirmation is the
   * reader's own answer and finishes the run; a target the host refused before
   * writing keeps the line, because the reader must correct it; and anything that
   * may have reached the file system is unknown, because claiming no file was
   * written would be the one wrong statement to act on.
   */
  const exportFailure = (failure: TopicCommandFailure | null): ReloadCommandResult => {
    if (failure === null) return { kind: "unknown" };

    if (failure.code === "cancelled") return { kind: "completed", output: null };

    // A write that failed, a target that moved and a refusal the host decided are
    // all reports about the real file, so the reader keeps their line and reads the
    // host's sentence. A lost answer is the one case where nothing may be stated
    // about the file at all.
    if (
      failure.code === "write-failed" ||
      failure.code === "stale" ||
      provesNothingSent(failure.code)
    ) {
      return {
        kind: "refused",
        reason: failure.engineText === null ? failure.detail : failure.engineText,
      };
    }

    return { kind: "unknown" };
  };

  /** Run `/topic show` for this pane. */
  const show = async (args: string): Promise<ReloadCommandResult> => {
    const parsed = readTopicShowArguments(args);

    if (!parsed.ok) return { kind: "refused", reason: parsed.reason };

    const { selector, full, out } = parsed.value;
    const token = presentedClaim();

    if (typeof token !== "string") return token;

    const reply = await read(selector, full, token);

    if (!reply.ok) return readFailure(reply.failure);

    const body = topicShowReceipt(reply.reading, selector, scopeText, full);

    if (out === null) return { kind: "completed", output: body };

    // The claim is read again at the write: a pane that re-bound between the read
    // and the export must not write a file the old claim was verified for.
    const writeToken = presentedClaim();

    if (typeof writeToken !== "string") return writeToken;

    const written = await write(selector, out, writeToken);

    if (!written.ok) {
      const failed = exportFailure(written.failure);

      // A dismissal still answered the question the reader asked with `--out`
      // (nothing was written), so the body they asked for travels with it; the
      // arms that keep the line carry the host's sentence alone.
      return failed.kind === "completed"
        ? {
            kind: "completed",
            output: `${body}\n\n${topicExportCancelledReceipt(selector, scopeText)}`,
          }
        : failed;
    }

    return {
      kind: "completed",
      output: `${body}\n\n${topicExportReceipt(written.receipt, selector, scopeText)}`,
    };
  };

  /**
   * Build the transport a request is sent through, with the claim this pane holds
   * right now.
   *
   * Every verb re-reads the claim instead of reusing one from an earlier step: a
   * pane that re-bound between two requests must not send the second one under a
   * token the host has already replaced.
   *
   * @param token the claim the request presents
   * @returns the transport for that claim
   */
  const transportFor = (token: string): ReturnType<typeof createTopicTransport> =>
    createTopicTransport({
      bridge,
      claim: {
        token,
        agentId: binding.agentId,
        conversationId: binding.conversationId,
      },
    });

  /**
   * Read the list back after a write and say what it established.
   *
   * The write's own answer is the engine's word; the list is this pane's. A marker
   * the engine named but the list does not show is reported as absent, never as
   * recorded, because the reader acts on the row they can see.
   *
   * @param markerId the marker the write answered with
   * @param token the claim the read is filed under
   * @returns what the read-back established
   */
  const confirmMark = async (markerId: string, token: string): Promise<TopicMarkReadBack> => {
    const reply = await transportFor(token).list({ mode: "context" });

    if (!reply.ok) {
      return { kind: "unreadable", reason: reply.engineText ?? reply.detail };
    }

    const markers = reply.reading["markers"];

    if (!Array.isArray(markers)) {
      return { kind: "unreadable", reason: UNREADABLE_LIST };
    }

    for (const marker of markers) {
      if (isRecord(marker) && marker["id"] === markerId) {
        return { kind: "listed", number: numberOf(marker["number"]) };
      }
    }

    return { kind: "absent" };
  };

  /**
   * Turn a failed read into the run's arm.
   *
   * A list or a search changes nothing, so every classified answer is the host's
   * own sentence about the question; the reader keeps their line and the reading
   * is never invented as empty. The one unreadable answer is the shape check,
   * which no classification covers.
   *
   * @param failure the route's classified refusal, or `null` for an unreadable answer
   * @returns the arm the run ends with
   */
  const listFailure = (failure: TopicCommandFailure | null): ReloadCommandResult =>
    failure === null
      ? { kind: "unknown" }
      : { kind: "refused", reason: failure.engineText ?? failure.detail };

  /** Record one marker for the title the reader typed, then read it back. */
  const mark = async (args: string): Promise<ReloadCommandResult> => {
    const parsed = readTopicMarkArguments(args);

    if (parsed.title === "") return { kind: "refused", reason: topicMarkMissingTitle() };

    const token = presentedClaim();

    if (typeof token !== "string") return token;

    const reply = await transportFor(token).mark({
      title: parsed.title,
      ...(parsed.summary === undefined ? {} : { summary: parsed.summary }),
    });

    if (!reply.ok) return readFailure(reply);

    const receipt = markReplyOf(reply.receipt);

    if (receipt === null) return { kind: "refused", reason: UNREADABLE_MARK };

    const readBack = await confirmMark(receipt.markerId, token);

    // The write is stored and confirmed; the page's own index still predates it,
    // so ask for a fresh read. This is what makes the new block exist for the
    // page to draw, rather than the receipt being the only visible result.
    input.onMarked?.();

    return {
      kind: "completed",
      output: topicMarkReceipt(
        parsed,
        {
          markerId: receipt.markerId,
          anchorMessageId: receipt.anchorMessageId,
          contextMessageCount: receipt.contextMessageCount,
          conversationId: receipt.conversationId,
        },
        scopeText,
        readBack,
      ),
    };
  };

  /** Read one of the three list shapes and print its rows. */
  const list = async (args: string): Promise<ReloadCommandResult> => {
    const parsed = readTopicListArguments(args);

    if (!parsed.ok) return { kind: "refused", reason: parsed.reason };

    const token = presentedClaim();

    if (typeof token !== "string") return token;

    const reply = await transportFor(token).list({ mode: parsed.mode });

    if (!reply.ok) return listFailure(reply);

    const view = listViewOf(reply.reading);

    if (view === null) return { kind: "refused", reason: UNREADABLE_LIST };

    return {
      kind: "completed",
      output: topicListReceipt(view.rows, parsed.mode, scopeText, view.caveats),
    };
  };

  /** Search every topic this agent has recorded, by title or summary. */
  const search = async (args: string): Promise<ReloadCommandResult> => {
    const keyword = readTopicSearchKeyword(args);
    const token = presentedClaim();

    if (typeof token !== "string") return token;

    // The agent-wide read is the only shape that sees every conversation, so the
    // search reads it once and filters the rows this pane was handed. The wire
    // rows carry the title and the summary; the terminal also matches the
    // section's first line, which this build's reading does not carry.
    const reply = await transportFor(token).list({ mode: "all" });

    if (!reply.ok) return listFailure(reply);

    const view = listViewOf(reply.reading);

    if (view === null) return { kind: "refused", reason: UNREADABLE_LIST };

    const needle = keyword.toLowerCase();
    const rows =
      needle === ""
        ? view.rows
        : view.rows.filter(
            (row) =>
              row.title.toLowerCase().includes(needle) ||
              (row.excerpt?.toLowerCase().includes(needle) ?? false),
          );

    return {
      kind: "completed",
      output: topicSearchReceipt(keyword, rows, scopeText, view.caveats),
    };
  };

  /**
   * Run one declared action for this pane.
   *
   * The verb is read off the typed action rather than the raw path, so the
   * declaration and its handler cannot disagree about which word was declared.
   * The hub is the bare title form: a word after `/topic` is the signed write,
   * and a bare `/topic` is the usage answer.
   */
  const run = (action: DomainAction, args: string): Promise<ReloadCommandResult> => {
    switch (action.action) {
      case "hub":
        return args.trim() === ""
          ? Promise.resolve({ kind: "completed", output: TOPIC_COMMAND_USAGE })
          : mark(args);
      case "list":
        return list(args);
      case "search":
        return search(args);
      case "mark":
        return mark(args);
      default:
        return show(args);
    }
  };

  return domainActionSection({ catalog: DESKTOP_TOPIC_COMMAND_CATALOG, run });
}
