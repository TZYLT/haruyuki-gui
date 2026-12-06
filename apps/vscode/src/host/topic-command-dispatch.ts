/**
 * The panel's topic commands: `/topic show`, read through the shared topic data
 * plane, and its export form `--out` written by the shell's own export flow.
 *
 * Why the verbs are not re-implemented
 *   Resolving `#3` or a title, reading the transcript pages, rebuilding the span
 *   and cutting it to its byte budget already live in the shared topic action,
 *   which the topic page mounts. This module chooses the conversation, reads the
 *   tier the reader asked for and turns one answer into the panel's reply
 *   vocabulary; it owns no decision of its own, so a command and the page cannot
 *   disagree about what a marker's text is.
 *
 * Why the working directory is supplied
 *   `--out notes/topic.md` is a real form a reader types, and it means the file
 *   inside the conversation's own folder. That folder is the one the engine child
 *   runs in -- the host's fact, not the panel's -- so it is read when the request
 *   is composed and named in the refusal when this window has none. Resolving
 *   against the process directory would write somewhere nobody named.
 *
 * Why every refusal keeps the reader's line
 *   A refused target, a selector that addresses nothing, a pane stamped under an
 *   activation this host no longer serves: each proves nothing was written, so the
 *   page keeps the reader's words in front of them. A timeout, a link that closed
 *   in flight, or a write whose read-back did not hold is reported as unknown or as
 *   the host's own sentence, never as a success.
 */

import type { CommandReply, TopicListReading, TopicShowReading } from "@haruyuki/core";
import {
  readTopicListArguments,
  readTopicMarkArguments,
  topicDegradationCaveats,
  readTopicSearchKeyword,
  topicListReceipt,
  topicMarkMissingTitle,
  topicMarkReceipt,
  topicSearchReceipt,
  TOPIC_COMMAND_USAGE,
  type TopicCommandListMode,
  type TopicMarkReadBack,
  type TopicReceiptRow,
} from "@haruyuki/ui";

import type { PanelCommandDispatch, PanelCommandScope } from "../shared/panel-command-messages.js";
import type { AgentCommandSource } from "./agent-command-owner.js";
import { createTopicCommandService } from "./topic-command-data.js";
import {
  resolveTopicExportTarget,
  writeCommandTopicExport,
  type TopicExplicitSaveFile,
} from "./topic-command-export.js";

/** The canonical paths, in the spellings the command tree declares. */
export const TOPIC_COMMAND_PATHS = Object.freeze({
  hub: "topic",
  show: "topic show",
  list: "topic list",
  search: "topic search",
  mark: "topic mark",
} as const);

/** The paths the panel's whitelist must carry for these commands to arrive. */
export const TOPIC_COMMAND_ACTION_PATHS: readonly string[] = Object.freeze(
  Object.values(TOPIC_COMMAND_PATHS),
);

/**
 * @param path a canonical tree path
 * @returns whether this dispatcher carries it
 */
export function topicCommandCarries(path: string): boolean {
  return (Object.values(TOPIC_COMMAND_PATHS) as readonly string[]).includes(path);
}

/** The usage line every show refusal repeats. */
const USAGE = "usage: /topic show <#n|title> [--full] [--out <path>]";

/** The sentence for a list answer whose reading could not be built. */
const UNREADABLE_LIST = "the topic list answer could not be read.";

/** The sentence for a write answer that named no marker. */
const UNREADABLE_MARK = "the topic write answer named no marker, so the write is not confirmed.";

/** The sentence a build with no file writer answers an export with. */
const NO_WRITER = "this build has no file writer for a topic export, so nothing was written.";

/** What the dispatcher needs from the extension host. */
export interface TopicCommandDispatchDeps {
  /** The live connection and one validated command for the current child. */
  readonly source: AgentCommandSource;
  /**
   * The conversation's working directory, which a relative `--out` resolves
   * against; `null` when this window has none.
   */
  readonly workingDirectory: () => string | null;
  /**
   * Build the explicit-target file port, when this shell can write.
   *
   * Absent means no export: the read still answers, and `--out` is refused with a
   * sentence rather than writing nothing silently.
   */
  readonly saveFileFor?: (target: string, guard: () => string | null) => TopicExplicitSaveFile;
  /** Diagnostic sink; codes only, never a title or a reading. */
  readonly log?: (code: string, detail?: Record<string, unknown>) => void;
}

/** The panel channel's half of the topic commands. */
export interface TopicCommandDispatch extends PanelCommandDispatch {
  /**
   * @param path a canonical tree path
   * @returns whether this dispatcher carries it
   */
  handles(path: string): boolean;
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
  /** The file to write, as the reader typed it, or `null` for a read-only show. */
  readonly out: string | null;
}

/** The two flags the declared window carries. */
const TOPIC_SHOW_FLAGS = new Set(["--full", "--out"]);

/**
 * Read one `--out` value, including a quoted path.
 *
 * A path may contain spaces, and quoting is the only way a whitespace-split line
 * can carry one. A quote that never closes is an unfinished word, not a path with
 * a quote in it, so it is refused with the usage line.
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

/** What reading one show line came to. */
export type TopicShowArgumentReading =
  | { readonly ok: true; readonly value: TopicShowArguments }
  | { readonly ok: false; readonly reason: string };

/**
 * Read `/topic show`'s words into the selector and the two options.
 *
 * The split follows the tree's own rule: only a flag the node declares is a flag,
 * while every other word -- including one that starts with `--` -- is the reader's
 * text. A topic really can be called `--release`.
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
      if (full) return { ok: false, reason: `--full is given twice. ${USAGE}` };

      full = true;
      continue;
    }

    if (word === "--out") {
      if (out !== null) return { ok: false, reason: `--out is given twice. ${USAGE}` };

      const next = words[index + 1];

      if (next === undefined || TOPIC_SHOW_FLAGS.has(next)) {
        return { ok: false, reason: `--out needs a file path. ${USAGE}` };
      }

      const value = readPathValue(words, index + 1);

      if (value === null) {
        return { ok: false, reason: `--out needs one closed file path. ${USAGE}` };
      }

      out = value.value;
      index = value.next - 1;
      continue;
    }

    selectorWords.push(word);
  }

  if (selectorWords.length === 0) return { ok: false, reason: `a topic is required. ${USAGE}` };

  return { ok: true, value: { selector: selectorWords.join(" "), full, out } };
}

/* ------------------------------------------------------------------------- */
/* The receipts                                                              */
/* ------------------------------------------------------------------------- */

/** @param value a number @returns it as text */
function countText(value: number): string {
  return String(value);
}

/**
 * The receipt for `/topic show`.
 *
 * The reading's own facts come first, the body follows verbatim, and a truncated
 * body ends with the two commands that reach the rest -- the wide tier, or the
 * complete text in a file. Nothing here says the topic is complete unless the
 * reading did.
 *
 * @param reading the rebuilt span
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @param full whether the reader asked for the wide tier
 * @returns the receipt the input area draws
 */
export function topicShowReceipt(
  reading: TopicShowReading,
  selector: string,
  scope: string,
  full: boolean,
): string {
  const tier = full ? "wide tier" : "ordinary tier";
  const lines = [
    `topic show ${selector} for ${scope}`,
    `#${countText(reading.target.markerNumber)} "${reading.target.title}" by ${
      reading.target.createdBy
    } at ${reading.target.createdAt}`,
    `messages: ${countText(reading.messageCount)} in the span, ${countText(
      reading.shownMessageCount,
    )} shown, ${countText(reading.omittedMessageCount)} omitted`,
    `bytes: ${countText(reading.bytes)} of ${countText(reading.completeBytes)}; budget ${countText(
      reading.budgetBytes,
    )} (${tier})`,
    reading.endsConversation
      ? "this topic ends the conversation as it stands"
      : `${countText(reading.newerMessageCount)} newer messages follow this topic`,
    "",
    reading.body,
  ];

  if (reading.truncated) {
    lines.push(
      "",
      "the body above is truncated: it does not carry every message of the span.",
      `run /topic show ${selector} --full for the wide tier, or /topic show ${selector} --out <path> to write the complete text.`,
    );
  }

  return lines.join("\n");
}

/** One written export, as the flow measured it on disk. */
export interface TopicExportReceipt {
  readonly path: string;
  readonly bytes: number;
  readonly overwritten: boolean;
}

/**
 * The receipt for a written export.
 *
 * @param receipt where the file is and how many bytes are on it
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt line
 */
export function topicExportReceipt(
  receipt: TopicExportReceipt,
  selector: string,
  scope: string,
): string {
  const written = receipt.overwritten ? "replaced the file that was there" : "created a new file";

  return `topic export ${selector} for ${scope}: wrote ${countText(
    receipt.bytes,
  )} bytes to ${receipt.path} (${written}).`;
}

/**
 * The receipt for an export the reader dismissed.
 *
 * @param selector what the reader asked for
 * @param scope the agent and conversation the read was filed under
 * @returns the receipt line
 */
export function topicExportCancelledReceipt(selector: string, scope: string): string {
  return `topic export ${selector} for ${scope}: nothing was written; the reader dismissed the host's confirmation.`;
}

/* ------------------------------------------------------------------------- */
/* The rows a list or search receipt prints                                  */
/* ------------------------------------------------------------------------- */

/**
 * Narrow one list reading to the rows the receipt prints.
 *
 * The three shapes carry different rows -- blocks have titles but no marker
 * number, the other two carry markers, and only the agent-wide one names the
 * conversation -- so the mode is read off the reading rather than guessed from
 * the request.
 *
 * @param reading the data plane's reading
 * @returns the rows, in the reading's own order
 */
function receiptRowsOf(reading: TopicListReading): readonly TopicReceiptRow[] {
  if (reading.mode === "blocks") {
    return reading.blocks.map((block) => ({
      number: null,
      title: block.title ?? "",
      ...(block.createdBy === null ? {} : { createdBy: block.createdBy }),
      ...(block.taggedAt === null ? {} : { createdAt: block.taggedAt }),
      ...(block.summary === null ? {} : { excerpt: block.summary }),
    }));
  }

  if (reading.mode === "context") {
    return reading.markers.map((marker) => ({
      number: marker.number,
      title: marker.title,
      createdBy: marker.createdBy,
      createdAt: marker.createdAt,
      ...(marker.summary === undefined ? {} : { excerpt: marker.summary }),
    }));
  }

  return reading.markers.map((marker) => ({
    number: marker.number,
    title: marker.title,
    conversationId: marker.conversationId,
    createdBy: marker.createdBy,
    createdAt: marker.createdAt,
    ...(marker.summary === undefined ? {} : { excerpt: marker.summary }),
  }));
}

/**
 * The caveats an agent-wide reading carries.
 *
 * A per-conversation reading has none; the agent-wide one reports why it is not
 * one engine snapshot, and those reasons travel with the rows.
 *
 * @param reading the data plane's reading
 * @returns the sentences the receipt prints
 */
function caveatsOf(reading: TopicListReading): readonly string[] {
  if (reading.mode !== "all") return [];

  return topicDegradationCaveats(
    reading.degradation.reasons,
    reading.degradation.unreadableConversations.length,
  );
}

/* ------------------------------------------------------------------------- */
/* The dispatcher                                                            */
/* ------------------------------------------------------------------------- */

/**
 * Build the panel's topic commands over the live child.
 *
 * @param deps the extension host's connection, working directory and file writer
 * @returns the dispatcher the panel command chain registers
 */
export function createTopicCommandDispatch(deps: TopicCommandDispatchDeps): TopicCommandDispatch {
  const log = deps.log ?? ((): void => undefined);

  const service = createTopicCommandService({
    invoke: (call) => {
      const live = deps.source.connection();

      return deps.source.invoke(live.home, call);
    },
  });

  /** One refusal that proves nothing was sent. */
  const refused = (detail: string): CommandReply => ({ ok: false, code: "REJECTED", detail });

  /** One receipt for the input area. */
  const completed = (output: string): CommandReply => ({
    ok: true,
    completion: "answered",
    data: { output },
  });

  /**
   * The sentence for a page stamped under an activation this host no longer
   * serves, or `null` when the live connection is the one it names.
   *
   * The same check runs before the read and, through the export's guard, again
   * after the reader confirmed the write: a re-bind between the two must not land
   * a file written from a reading the panel never showed.
   */
  const staleReason = (scope: PanelCommandScope): string | null => {
    const origin = scope.origin;

    if (origin === undefined) return null;

    const live = deps.source.connection();

    if (live.phase !== "connected" || live.home === "") {
      return "the engine is not connected, so the topic request was not sent.";
    }

    if (origin.homeId !== live.home || origin.connectionGeneration !== String(live.generation)) {
      return "the connection moved since this page read it, so the topic request was not sent. Run the command again once the panel is bound to the live connection.";
    }

    return null;
  };

  /**
   * Turn one failed data-plane answer into the panel's reply.
   *
   * The data plane's own refusals decide before anything leaves this process, so
   * they keep the reader's line and its sentence. A transport failure may have
   * happened after the request left, so it is reported as unknown rather than as a
   * denial someone would act on by retrying.
   */
  const readFailure = (code: string, message: string): CommandReply => {
    switch (code) {
      case "invalid-request":
      case "no-topic-match":
      case "no-such-marker":
      case "ambiguous":
      case "stale-index":
      case "refused":
      case "unavailable":
        return refused(message);
      default:
        return { ok: false, code: "TIMEOUT", detail: message };
    }
  };

  /** What the export form left to say, or the reply that ends the run. */
  type ExportAnswer =
    | { readonly ok: true; readonly line: string }
    | { readonly ok: false; readonly reply: CommandReply };

  /** Run the export form for one reading. */
  const exportReading = async (
    scope: PanelCommandScope,
    selector: string,
    target: string,
    reading: TopicShowReading,
  ): Promise<ExportAnswer> => {
    const build = deps.saveFileFor;

    if (build === undefined) return { ok: false, reply: refused(NO_WRITER) };

    const saveFile = build(target, () => staleReason(scope));
    const scopeText = `${scope.agentId}/${scope.conversationId}`;

    let outcome;

    try {
      outcome = await writeCommandTopicExport(saveFile, {
        completeText: reading.completeText,
        title: reading.target.title,
        markerNumber: reading.target.markerNumber,
      });
    } catch {
      return {
        ok: false,
        reply: {
          ok: false,
          code: "TIMEOUT",
          detail: "the topic export failed before it could answer",
        },
      };
    }

    if (outcome.kind === "written") {
      return {
        ok: true,
        line: topicExportReceipt(
          { path: outcome.path, bytes: outcome.bytes, overwritten: outcome.overwritten },
          selector,
          scopeText,
        ),
      };
    }

    if (outcome.kind === "cancelled") {
      return { ok: true, line: topicExportCancelledReceipt(selector, scopeText) };
    }

    // The host's own sentence about the real file, with the reader's line kept.
    return { ok: false, reply: refused(outcome.message) };
  };

  /** Run `/topic show` for one checked binding. */
  const show = async (scope: PanelCommandScope, args: string): Promise<CommandReply> => {
    const parsed = readTopicShowArguments(args);

    if (!parsed.ok) return refused(parsed.reason);

    const stale = staleReason(scope);

    if (stale !== null) return refused(stale);

    const { selector, full, out } = parsed.value;

    // The target is resolved before anything is read: a path this window cannot
    // resolve is refused without asking the engine a question whose answer could
    // not be used.
    const target = out === null ? null : resolveTopicExportTarget(out, deps.workingDirectory());

    if (target !== null && !target.ok) return refused(target.reason);

    log("topic.command", { verb: "show", full });

    const settled = await service.show({
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      selector,
      ...(full ? { full: true } : {}),
    });

    if (!settled.ok) return readFailure(settled.failure.code, settled.failure.message);

    const reading = settled.value;
    const body = topicShowReceipt(
      reading,
      selector,
      `${scope.agentId}/${scope.conversationId}`,
      full,
    );

    if (target === null) return completed(body);

    const written = await exportReading(scope, selector, target.target, reading);

    return written.ok ? completed(`${body}\n\n${written.line}`) : written.reply;
  };

  /**
   * Turn a failed read into the panel's reply.
   *
   * A list or a search changes nothing, so the host's own sentence is the answer
   * the reader acts on: the line stays in front of them and the reading is never
   * invented as empty. Only an answer that broke its own shape is unknown.
   *
   * @param failure the data plane's failure
   * @returns the reply the run ends with
   */
  const listedFailure = (failure: {
    readonly code: string;
    readonly message: string;
  }): CommandReply =>
    failure.code === "unreadable-answer"
      ? { ok: false, code: "TIMEOUT", detail: failure.message }
      : refused(failure.message);

  /**
   * Read the marker list back after a write and say what it established.
   *
   * @param scope the pair the write was filed under
   * @param markerId the marker the write answered with
   * @returns what the read established
   */
  const confirmMark = async (
    scope: PanelCommandScope,
    markerId: string,
  ): Promise<TopicMarkReadBack> => {
    const settled = await service.list({
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      mode: "context",
    });

    if (!settled.ok) {
      return { kind: "unreadable", reason: settled.failure.message };
    }

    if (settled.value.mode !== "context") {
      return { kind: "unreadable", reason: UNREADABLE_LIST };
    }

    for (const marker of settled.value.markers) {
      if (marker.id === markerId) return { kind: "listed", number: marker.number };
    }

    return { kind: "absent" };
  };

  /** Record one marker for the title the reader typed, then read it back. */
  const mark = async (scope: PanelCommandScope, args: string): Promise<CommandReply> => {
    const parsed = readTopicMarkArguments(args);

    if (parsed.title === "") return refused(topicMarkMissingTitle());

    const stale = staleReason(scope);

    if (stale !== null) return refused(stale);

    log("topic.command", { verb: "mark" });

    const settled = await service.mark({
      agentId: scope.agentId,
      conversationId: scope.conversationId,
      title: parsed.title,
      ...(parsed.summary === undefined ? {} : { summary: parsed.summary }),
    });

    if (!settled.ok) return listedFailure(settled.failure);

    const receipt = settled.value;

    if (receipt.markerId === "") return refused(UNREADABLE_MARK);

    const readBack = await confirmMark(scope, receipt.markerId);

    return completed(
      topicMarkReceipt(
        parsed,
        {
          markerId: receipt.markerId,
          anchorMessageId: receipt.anchorMessageId,
          contextMessageCount: receipt.contextMessageCount,
          conversationId: receipt.conversationId,
        },
        `${scope.agentId}/${scope.conversationId}`,
        readBack,
      ),
    );
  };

  /** Read one of the three list shapes and print its rows. */
  const list = async (scope: PanelCommandScope, args: string): Promise<CommandReply> => {
    const parsed = readTopicListArguments(args);

    if (!parsed.ok) return refused(parsed.reason);

    const stale = staleReason(scope);

    if (stale !== null) return refused(stale);

    log("topic.command", { verb: "list", mode: parsed.mode });

    const mode: TopicCommandListMode = parsed.mode;
    const settled = await service.list(
      mode === "all"
        ? { agentId: scope.agentId, mode }
        : { agentId: scope.agentId, conversationId: scope.conversationId, mode },
    );

    if (!settled.ok) return listedFailure(settled.failure);

    return completed(
      topicListReceipt(
        receiptRowsOf(settled.value),
        mode,
        `${scope.agentId}/${scope.conversationId}`,
        caveatsOf(settled.value),
      ),
    );
  };

  /** Search every topic this agent has recorded, by title or summary. */
  const search = async (scope: PanelCommandScope, args: string): Promise<CommandReply> => {
    const stale = staleReason(scope);

    if (stale !== null) return refused(stale);

    const keyword = readTopicSearchKeyword(args);

    log("topic.command", { verb: "search" });

    // The agent-wide read is the only shape that sees every conversation, so the
    // search reads it once and filters the rows this panel was handed. The wire
    // rows carry the title and the summary; the terminal also matches the
    // section's first line, which this build's reading does not carry.
    const settled = await service.list({ agentId: scope.agentId, mode: "all" });

    if (!settled.ok) return listedFailure(settled.failure);

    const needle = keyword.toLowerCase();
    const rows = receiptRowsOf(settled.value).filter(
      (row) =>
        needle === "" ||
        row.title.toLowerCase().includes(needle) ||
        (row.excerpt?.toLowerCase().includes(needle) ?? false),
    );

    return completed(
      topicSearchReceipt(
        keyword,
        rows,
        `${scope.agentId}/${scope.conversationId}`,
        caveatsOf(settled.value),
      ),
    );
  };

  return {
    handles(path: string): boolean {
      return topicCommandCarries(path);
    },

    async run(scope, path, args): Promise<CommandReply> {
      if (!topicCommandCarries(path)) {
        return {
          ok: false,
          code: "COMMAND_UNKNOWN_CAPABILITY",
          detail: "this dispatcher does not carry that path",
        };
      }

      switch (path) {
        case TOPIC_COMMAND_PATHS.hub:
          return args.trim() === "" ? completed(TOPIC_COMMAND_USAGE) : mark(scope, args);
        case TOPIC_COMMAND_PATHS.list:
          return list(scope, args);
        case TOPIC_COMMAND_PATHS.search:
          return search(scope, args);
        case TOPIC_COMMAND_PATHS.mark:
          return mark(scope, args);
        default:
          return show(scope, args);
      }
    },
  };
}
