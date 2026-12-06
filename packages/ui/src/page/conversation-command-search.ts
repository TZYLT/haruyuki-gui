/**
 * The `/search` word: how one typed line is read, and how the engine's answer
 * becomes the receipt the input area draws.
 *
 * ## Why the argument line is read here
 *
 * Both shells carry the same word and neither may invent a second spelling of
 * it. The flag window belongs to the command catalogue -- `readConversationCommandArguments`
 * reads it there -- so this module only has to say what a *search* does with the
 * values: which token is the query, which flags travel to the engine, and which
 * line is refused before anything is sent. One reader means a line typed in
 * Desktop and the same line typed in VS Code reach the same request, or are
 * refused with the same sentence.
 *
 * ## What a bare word means
 *
 * Nothing. `/search` with no query is a usage answer, never a search of
 * everything: the engine answers an empty query with an empty result set, which
 * a reader would have no way to tell apart from "no message contains the blank
 * text". A refusal keeps the line in front of the reader, which is the useful
 * outcome.
 *
 * ## Why quoting exists
 *
 * The line is split on whitespace, so a query that should stay one phrase is
 * quoted: `/search "two words"` looks for the two words together rather than
 * for two separate words in any order. The quotes are syntax and never part of
 * what is searched. An unclosed quote is the reader's unfinished word -- not a
 * query that contains a quote -- so it is refused rather than sent.
 *
 * ## Why a widening is refused instead of narrowed
 *
 * The catalogue still declares `--all-agents`, because the terminal's word has
 * it and a menu that hid a declared flag would be a second syntax. This build
 * cannot honour it: the engine answers a widening only when the host authorizes
 * every agent of a home, and neither shell holds that grant. Sending the line
 * as a single-agent search would answer a request to read every agent with one
 * agent's messages, which is the silent narrowing the scope rule forbids. So the
 * flag is refused, in the host's own sentence, and the ordinary word keeps
 * searching the agent the conversation belongs to.
 *
 * ## What a receipt says
 *
 * The header names the query and the scope the search was sent for, then the
 * engine's own rows in the engine's order. Each row is addressed by all three of
 * its identifiers, because one alone is ambiguous across agents and
 * conversations; the snippet is drawn only when the shell could project one, and
 * a row the projection left empty keeps its address rather than disappearing.
 * The two counts the decoder reports beside the rows -- results the visibility
 * check removed and results that named no scope -- are printed as their own note,
 * so a partial answer is never presented as a complete one. An answer with no
 * rows is stated as an empty search, not as a failure.
 */

import {
  conversationCommandOptionSpecs,
  readConversationCommandArguments,
} from "./conversation-command-catalog.js";

/* ------------------------------------------------------------------------- */
/* The vocabulary                                                            */
/* ------------------------------------------------------------------------- */

/** The canonical path, in the spelling the command tree declares. */
export const SEARCH_COMMAND_PATH = "search" as const;

/**
 * The usage line every syntax refusal prints.
 *
 * It names the flags the catalogue declares, including the one this build
 * refuses: a usage line that quietly dropped it would teach a syntax the tree
 * does not have, and the widening's own refusal says why it cannot be run.
 */
export const SEARCH_COMMAND_USAGE =
  "usage: /search <query> [--all-agents] [--limit <n>] [--from <iso-date>] [--to <iso-date>] [--mode <fts|vector|hybrid>]";

/** The sentence a widening request is answered with. */
export const SEARCH_COMMAND_WIDENING_REFUSED =
  "searching every agent is not authorized on this surface: this search runs as the agent the conversation belongs to.";

/** Why one typed line did not become a request. */
export type SearchCommandRefusal =
  /** No query was typed; the word alone is usage. */
  | "query-required"
  /** A quoted query that never closes. */
  | "unterminated-quote"
  /** A flag the catalogue does not declare for this path. */
  | "unknown-flag"
  /** The same flag twice in one line. */
  | "duplicate-flag"
  /** A flag whose value is absent. */
  | "missing-value"
  /** A flag whose value does not satisfy its declaration. */
  | "invalid-value"
  /** The explicit widening, which this surface cannot authorize. */
  | "widening-not-authorized";

/** The three mode names the catalogue declares for `/search --mode`. */
export const SEARCH_COMMAND_MODES = ["fts", "vector", "hybrid"] as const;

/** One of the mode names the declaration accepts. */
export type SearchCommandMode = (typeof SEARCH_COMMAND_MODES)[number];

/** What one line asked the engine for. */
export interface SearchCommandArguments {
  /** The words to look for, quotes removed and inner spacing kept. */
  readonly query: string;
  /** The declared mode, or `null` to let the transport apply its own default. */
  readonly mode: SearchCommandMode | null;
  /** The stated page size, or `null` for the transport's own. */
  readonly limit: number | null;
  /** The lower bound as typed, or `null`. */
  readonly from: string | null;
  /** The upper bound as typed, or `null`. */
  readonly to: string | null;
}

/** What reading one line came to. */
export type SearchCommandArgumentReading =
  | { readonly ok: true; readonly args: SearchCommandArguments }
  | {
      readonly ok: false;
      /** The machine code the shells log; the sentence is never derived from it. */
      readonly refusal: SearchCommandRefusal;
      /** The host's sentence for the reader; never empty. */
      readonly reason: string;
    };

/* ------------------------------------------------------------------------- */
/* Reading the line                                                          */
/* ------------------------------------------------------------------------- */

/** One scanned word, and whether quoting made it literal text. */
interface SearchCommandToken {
  readonly text: string;
  /** A quoted token is content, even when it looks like a flag. */
  readonly quoted: boolean;
}

/** The scan either produced words or named the quote that never closed. */
type SearchCommandScan =
  { readonly ok: true; readonly tokens: readonly SearchCommandToken[] } | { readonly ok: false };

/**
 * Split one line into words, keeping quoted spans whole.
 *
 * The split is the reader's own: whitespace separates, and a double quote opens
 * a run that lasts to the next double quote, so the words inside stay together
 * with their inner spacing. Nothing is normalised beyond removing the syntax:
 * the query is searched for the characters the reader typed.
 *
 * A quote that never closes cannot be read: there is no way to tell the
 * reader's unfinished sentence from a query that means a literal quote, so the
 * scan fails and the line is refused instead of guessed at.
 *
 * @param raw everything the reader typed after the path
 * @returns the words, or a scan that could not be completed
 */
function scanTokens(raw: string): SearchCommandScan {
  const tokens: SearchCommandToken[] = [];
  let index = 0;

  while (index < raw.length) {
    const character = raw[index] ?? "";

    if (/\s/u.test(character)) {
      index += 1;
      continue;
    }

    if (character === '"') {
      const close = raw.indexOf('"', index + 1);

      if (close === -1) return { ok: false };

      tokens.push({ text: raw.slice(index + 1, close), quoted: true });
      index = close + 1;
      continue;
    }

    const start = index;

    while (index < raw.length && !/\s/u.test(raw[index] ?? "")) index += 1;

    tokens.push({ text: raw.slice(start, index), quoted: false });
  }

  return { ok: true, tokens };
}

/** @param refusal the code @param reason the sentence @returns one refusal */
function refused(refusal: SearchCommandRefusal, reason: string): SearchCommandArgumentReading {
  return { ok: false, refusal, reason };
}

/**
 * Whether one flag takes a value, according to the declaration the menu reads.
 *
 * An undeclared flag answers `false`: its value, if it has one, is a query word,
 * and the argument reader refuses the flag itself before the value matters.
 *
 * @param flag the spelling, leading dashes included
 * @returns whether a value token follows it
 */
function flagTakesValue(flag: string): boolean {
  const spec = conversationCommandOptionSpecs(SEARCH_COMMAND_PATH)?.find(
    (candidate) => candidate.flag === flag,
  );

  return spec === undefined ? false : spec.value.kind !== "boolean";
}

/** @param option the flag the reader refused @returns the sentence to print */
function flagRefusalReason(refusal: SearchCommandRefusal, option: string): string {
  switch (refusal) {
    case "unknown-flag":
      return `/search does not accept "${option}". ${SEARCH_COMMAND_USAGE}`;
    case "duplicate-flag":
      return `"${option}" was given more than once. ${SEARCH_COMMAND_USAGE}`;
    case "missing-value":
      return `"${option}" needs a value. ${SEARCH_COMMAND_USAGE}`;
    case "invalid-value":
      return `"${option}" does not accept that value. ${SEARCH_COMMAND_USAGE}`;
    default:
      return SEARCH_COMMAND_USAGE;
  }
}

/**
 * Read one listed value out of the parsed flag record.
 *
 * The declaration decides the type: a `--limit` reads as a number and every
 * other value as the token that was typed. The argument reader already refused
 * a value outside its declaration, so this only narrows what it accepted.
 *
 * @param options the parsed flag record
 * @param flag the spelling to read
 * @returns the number, the string, or `null` when the flag was not given
 */
function numberOrNull(
  options: Readonly<Record<string, string | number | true>>,
  flag: string,
): number | null {
  const value = options[flag];

  return typeof value === "number" ? value : null;
}

/** @param options the parsed flag record @param flag the spelling @returns the value or `null` */
function textOrNull(
  options: Readonly<Record<string, string | number | true>>,
  flag: string,
): string | null {
  const value = options[flag];

  return typeof value === "string" ? value : null;
}

/**
 * Read the mode the declaration accepted.
 *
 * The argument reader already refused a name outside the declared set, so this
 * narrows the accepted value to the vocabulary the transports type rather than
 * casting it: a declaration and a value type that drift apart stay a compile
 * error instead of a guessed mode on the wire.
 *
 * @param options the parsed flag record
 * @returns the mode, or `null` when none was given
 */
function modeOf(
  options: Readonly<Record<string, string | number | true>>,
): SearchCommandMode | null {
  const value = textOrNull(options, "--mode");

  return value !== null && (SEARCH_COMMAND_MODES as readonly string[]).includes(value)
    ? (value as SearchCommandMode)
    : null;
}

/**
 * Turn one `/search` argument line into the request it names.
 *
 * The flags are judged by the catalogue's own declaration, through the same
 * reader the help surface and the completion menu use: a flag the tree does not
 * declare, a value outside its window and a repeated flag are refused there
 * rather than becoming a query word. What this function adds is the query
 * itself: the words between the flags, joined in the order they were typed.
 *
 * @param raw everything the reader typed after `/search`
 * @returns the request it names, or the host's sentence for refusing it
 */
export function readSearchCommandArguments(raw: string): SearchCommandArgumentReading {
  const scan = scanTokens(raw);

  if (!scan.ok) {
    return refused(
      "unterminated-quote",
      `a quoted query needs its closing quote. ${SEARCH_COMMAND_USAGE}`,
    );
  }

  const flagTokens: string[] = [];
  const queryWords: string[] = [];
  let literal = false;

  for (let index = 0; index < scan.tokens.length; index += 1) {
    const token = scan.tokens[index];

    if (token === undefined) break;

    // A bare separator ends the flag region: after it every word is content,
    // which is how a query can contain a flag-shaped word.
    if (!literal && !token.quoted && token.text === "--") {
      literal = true;
      continue;
    }

    if (literal || token.quoted || !token.text.startsWith("--")) {
      // An empty quoted token contributes nothing; it is not a query word.
      if (token.text !== "") queryWords.push(token.text);
      continue;
    }

    flagTokens.push(token.text);

    if (!flagTakesValue(token.text)) continue;

    const value = scan.tokens[index + 1];

    if (value !== undefined) {
      // The value is taken as typed, even when the reader quoted it: quoting a
      // value is a way to keep a space in it, not a way to change it.
      flagTokens.push(value.text);
      index += 1;
    }
  }

  const parsed = readConversationCommandArguments(SEARCH_COMMAND_PATH, flagTokens);

  if (parsed.kind === "not-declared") {
    return refused(
      "unknown-flag",
      `/search has no argument window in this build. ${SEARCH_COMMAND_USAGE}`,
    );
  }

  if (parsed.kind === "error") {
    const error = parsed.error;

    switch (error.kind) {
      case "unknown-option":
        return refused("unknown-flag", flagRefusalReason("unknown-flag", error.option));
      case "duplicate-option":
        return refused("duplicate-flag", flagRefusalReason("duplicate-flag", error.option));
      case "missing-value":
        return refused("missing-value", flagRefusalReason("missing-value", error.option));
      case "invalid-value":
        return refused("invalid-value", flagRefusalReason("invalid-value", error.option));
      case "missing-argument":
        return refused(
          "query-required",
          `a search needs the words to look for. ${SEARCH_COMMAND_USAGE}`,
        );
      case "unexpected-argument":
        return refused("query-required", `unexpected "${error.argument}". ${SEARCH_COMMAND_USAGE}`);
    }
  }

  // The widening is a syntactically valid request this surface cannot authorize:
  // the two shells search as the conversation's own agent, and neither holds the
  // whole-home grant the engine wants before it widens.
  if (parsed.options["--all-agents"] === true) {
    return refused("widening-not-authorized", SEARCH_COMMAND_WIDENING_REFUSED);
  }

  const query = queryWords.join(" ").trim();

  if (query === "") {
    return refused(
      "query-required",
      `a search needs the words to look for. ${SEARCH_COMMAND_USAGE}`,
    );
  }

  return {
    ok: true,
    args: {
      query,
      mode: modeOf(parsed.options),
      limit: numberOrNull(parsed.options, "--limit"),
      from: textOrNull(parsed.options, "--from"),
      to: textOrNull(parsed.options, "--to"),
    },
  };
}

/* ------------------------------------------------------------------------- */
/* The reading                                                               */
/* ------------------------------------------------------------------------- */

/** The text one match may quote, as the shell's projection answered. */
export interface SearchCommandText {
  /** The visible snippet, trimmed; empty when the projection withheld it. */
  readonly text: string;
  /** `true` when the snippet was cut to the projection's ceiling. */
  readonly truncated: boolean;
}

/**
 * One match, as a receipt row needs it.
 *
 * The three identifiers are the row's address: each alone is ambiguous across
 * agents and conversations, and a receipt that printed one of them would name a
 * message the reader could not find. `messageType` is the engine's own token
 * when the decoder carried one, and the row prints it as a label rather than
 * guessing what kind of message it was.
 */
export interface SearchCommandMatch {
  /** The agent the message belongs to. */
  readonly agentId: string;
  /** The conversation it sits in. */
  readonly conversationId: string;
  /** The message itself. */
  readonly messageId: string;
  /** The message's own creation time, as the engine reported it. */
  readonly createdAt: string;
  /** The engine's message-kind token, or `null` when it carried none. */
  readonly messageType: string | null;
  /** The visible text, already projected by the shell; empty when withheld. */
  readonly text: SearchCommandText;
}

/** One settled reading, with the decoder's two losses beside it. */
export interface SearchCommandReading {
  /** The matches, in the engine's order. */
  readonly matches: readonly SearchCommandMatch[];
  /** Matches the visibility re-check removed before they reached this shell. */
  readonly hidden: number;
  /** Results dropped because they named no agent or conversation. */
  readonly unattributed: number;
}

/** The pair the search was sent for, as the receipt names it. */
export interface SearchCommandScope {
  /** The agent the conversation belongs to. */
  readonly agentId: string;
  /** The conversation whose claim authorized the request. */
  readonly conversationId: string;
}

/** @param value any value @returns whether it is a plain record */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** @param value any value @returns a non-empty string, or `null` */
function idOf(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/**
 * Read one transported hit into a receipt row.
 *
 * The element is the shared decoder's own hit: a triple, the engine's creation
 * time, the kind token and the untouched message. All four of the first fields
 * are required -- a row with a missing identifier cannot be addressed and a row
 * with no time cannot be dated -- so an element this build cannot place refuses
 * the whole answer at the caller rather than being trimmed off the list. The
 * snippet is the shell's projection and is kept exactly as it answered.
 *
 * @param value the transported hit
 * @param textOf the shell's visible-text projection
 * @returns the row, or `null` when the element cannot be addressed
 */
export function searchCommandMatchOf(
  value: unknown,
  textOf: (raw: unknown) => SearchCommandText,
): SearchCommandMatch | null {
  if (!isRecord(value)) return null;

  const triple = value["triple"];

  if (!isRecord(triple)) return null;

  const agentId = idOf(triple["agentId"]);
  const conversationId = idOf(triple["conversationId"]);
  const messageId = idOf(triple["messageId"]);
  const createdAt = idOf(value["createdAt"]);
  const messageType = value["messageType"];

  if (agentId === null || conversationId === null || messageId === null) return null;
  if (createdAt === null) return null;
  if (messageType !== undefined && messageType !== null && typeof messageType !== "string") {
    return null;
  }

  return {
    agentId,
    conversationId,
    messageId,
    createdAt,
    messageType: messageType ?? null,
    text: textOf(value["raw"]),
  };
}

/* ------------------------------------------------------------------------- */
/* The receipt                                                               */
/* ------------------------------------------------------------------------- */

/** @param count a number of rows @returns `1 match` or `2 matches` */
function matchesText(count: number): string {
  return `${String(count)} ${count === 1 ? "match" : "matches"}`;
}

/** @param match one row @returns its line, with the snippet when one was projected */
function matchLine(match: SearchCommandMatch): string {
  const address = `${match.agentId}/${match.conversationId}#${match.messageId}`;
  const kind = match.messageType === null ? "" : ` ${match.messageType}`;
  const text =
    match.text.text === "" ? "" : `: ${match.text.text}${match.text.truncated ? "…" : ""}`;

  return `- ${match.createdAt}${kind} ${address}${text}`;
}

/**
 * The receipt one search produces.
 *
 * The header states what was searched for and the scope it was searched in, so
 * a receipt read later cannot be mistaken for another conversation's answer. The
 * rows keep the engine's order; an empty reading is its own sentence, because a
 * reader who sees "0 matches" must not read it as a failed request. The two
 * counts the decoder reports travel as notes: they are results the answer lost,
 * and a receipt that printed only the rows would present a partial answer as the
 * complete one.
 *
 * @param args what the line asked for
 * @param reading what the engine answered
 * @param scope the pair the request was authorized under
 * @returns the receipt the input area draws
 */
export function searchCommandReceipt(
  args: SearchCommandArguments,
  reading: SearchCommandReading,
  scope: SearchCommandScope,
): string {
  const where = `${scope.agentId}/${scope.conversationId}`;
  const lines = [`search for "${args.query}" as agent ${where}`];
  const bounds =
    args.from === null && args.to === null
      ? ""
      : ` (${args.from === null ? "any time" : `from ${args.from}`} to ${
          args.to === null ? "now" : args.to
        })`;

  if (reading.matches.length === 0) {
    lines.push(`the engine found no matching message${bounds}.`);
  } else {
    lines.push(`${matchesText(reading.matches.length)}${bounds}:`);
    for (const match of reading.matches) lines.push(matchLine(match));
  }

  if (reading.hidden > 0) {
    lines.push(
      `note: ${String(reading.hidden)} result${reading.hidden === 1 ? "" : "s"} were removed by the visibility check.`,
    );
  }

  if (reading.unattributed > 0) {
    lines.push(
      `note: ${String(reading.unattributed)} result${reading.unattributed === 1 ? "" : "s"} named no agent or conversation and cannot be shown.`,
    );
  }

  // A shell that has no visible-text projection still renders the rows, and this
  // line says why they carry no snippet: a receipt of bare addresses without it
  // would read like a projection that dropped the text.
  if (reading.matches.length > 0 && reading.matches.every((match) => match.text.text === "")) {
    lines.push("note: this window did not project the matches' text; each row names its message.");
  }

  return lines.join("\n");
}
