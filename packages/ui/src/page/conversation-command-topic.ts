/**
 * The `/topic` family's argument rules and receipts, in the one place both shells
 * read them.
 *
 * ## The title/summary rule is not invented here
 *
 * The terminal application is the source of truth for how `/topic <title>
 * [summary]` separates a title from a summary, and this module reproduces that
 * rule word for word: with no opening double quote the whole line is the title;
 * when the line opens with a double quote, the text inside the first pair is the
 * title and everything after the closing quote is the summary; an unbalanced
 * quote is not an error, the whole line becomes the title. `--summary` is not a
 * flag in that syntax and this build does not add one -- the summary is the
 * positional text after the quoted title.
 *
 * The rule lives here rather than in each shell because a second copy is how the
 * two shells come to disagree about what one line says. The result is plain
 * data: the caller decides whether the text is sent, refused or shown.
 *
 * ## The reserved words are the caller's problem
 *
 * `show`, `list`, `search` and `mark` are read as subcommands by the command
 * tree before a line ever reaches this module, so a topic titled `show` has to
 * be quoted (`/topic "show" rest`) to stay a title. That is the same price the
 * terminal pays for its own subcommand words, and it is stated in the usage
 * lines rather than discovered.
 *
 * ## Receipts are facts, never promises
 *
 * A list or search receipt prints the rows it was handed and says how many it
 * did not print; it never claims a complete sweep. A marker receipt prints the
 * ids the engine answered plus the one fact the read-back established.
 */

/** What one `/topic <title> [summary]` line asked to record. */
export interface TopicMarkArguments {
  /** The title. Empty when the reader quoted nothing, which the write refuses. */
  readonly title: string;
  /** The text after a quoted title; absent when the line carried none. */
  readonly summary?: string;
}

/** The three shapes a `/topic list` line can ask for. */
export type TopicCommandListMode = "blocks" | "context" | "all";

/** The usage line every mark refusal repeats. */
export const TOPIC_MARK_USAGE = "usage: /topic <title> [summary]";

/** The usage line every list refusal repeats. */
export const TOPIC_LIST_USAGE = "usage: /topic list [--all|--context]";

/** The usage line every search refusal repeats. */
export const TOPIC_SEARCH_USAGE = "usage: /topic search <keyword>";

/** The usage line the whole family repeats when a line names no word. */
export const TOPIC_COMMAND_USAGE = [
  "/topic <title> [summary] | list [--all|--context] | search <keyword> | show <#n|title> [--full] [--out <path>]",
  "",
  "MARKING",
  "  /topic Auth token refresh bug            — the whole line is the title",
  '  /topic "Auth token refresh bug" Details  — quote the title to add a summary',
  "",
  "READING",
  "  /topic list            — the topic blocks this conversation defines",
  "  /topic list --context  — this conversation's markers",
  "  /topic list --all      — every topic this agent has recorded",
  "  /topic search deploy   — topics whose title or first line mentions deploy",
  "  /topic show 2          — one marker's text (see /topic show --help)",
].join("\n");

/**
 * Split the argument words into a title and an optional summary.
 *
 * This is the terminal's own rule, transcribed: the words are joined with one
 * space first, because quoting is only meaningful on the line the reader typed,
 * not on the token array. Everything up to a closing double quote is the title
 * and the rest is the summary. A line that does not open with a double quote is
 * entirely the title, so a multi-word unquoted line needs no quoting and a
 * flag-shaped word is prose like any other.
 *
 * An empty quoted title (`""`) is returned as an empty title so the write can
 * refuse it by name rather than this reader guessing what was meant.
 *
 * @param args the words after the path, as the command reader split them
 * @returns the title and the summary when the line carried one
 */
export function parseTopicCommandArgs(args: readonly string[]): TopicMarkArguments {
  const raw = args.join(" ").trim();

  if (raw.startsWith('"')) {
    const closing = raw.indexOf('"', 1);

    // `closing === 1` is an empty title, which the write refuses by name; a
    // closing quote before the first character cannot exist.
    if (closing >= 1) {
      const title = raw.slice(1, closing).trim();
      const summary = raw.slice(closing + 1).trim();

      return summary.length > 0 ? { title, summary } : { title };
    }
  }

  return { title: raw };
}

/**
 * Read one whole `/topic` line as the mark form.
 *
 * The command layer hands the path's arguments as one string, so the words are
 * split on whitespace exactly as the command tree splits them and the split rule
 * above is applied to the same words.
 *
 * @param raw everything the reader typed after the path
 * @returns the title and the summary when the line carried one
 */
export function readTopicMarkArguments(raw: string): TopicMarkArguments {
  const trimmed = raw.trim();

  return parseTopicCommandArgs(trimmed === "" ? [] : trimmed.split(/\s+/u));
}

/** What reading one list line came to. */
export type TopicListArgumentReading =
  | { readonly ok: true; readonly mode: TopicCommandListMode }
  | { readonly ok: false; readonly reason: string };

/**
 * Read `/topic list`'s words into one of the three shapes.
 *
 * Only the two documented flags are accepted, and only one of them: both at once
 * is a contradiction this layer refuses by name instead of silently picking a
 * shape. Any other word is refused too, because a list line has no positional
 * text -- refusing it here keeps the refusal in one place rather than letting a
 * shell ignore it.
 *
 * @param raw everything the reader typed after the path
 * @returns the shape, or the sentence the line is refused with
 */
export function readTopicListArguments(raw: string): TopicListArgumentReading {
  const words = raw.trim() === "" ? [] : raw.trim().split(/\s+/u);

  if (words.length === 0) return { ok: true, mode: "blocks" };

  if (words.length === 1) {
    if (words[0] === "--all") return { ok: true, mode: "all" };
    if (words[0] === "--context") return { ok: true, mode: "context" };
  }

  return {
    ok: false,
    reason: `a list line takes --all or --context and nothing else. ${TOPIC_LIST_USAGE}`,
  };
}

/**
 * Read `/topic search`'s words into one keyword.
 *
 * The terminal searches for the whole remainder as typed, and an empty remainder
 * lists every topic the agent has recorded rather than refusing -- that is the
 * documented way to see the index. The words are joined with one space, so
 * quoting a phrase is only for the reader's own habit; it does not change the
 * keyword.
 *
 * @param raw everything the reader typed after the path
 * @returns the keyword, possibly empty
 */
export function readTopicSearchKeyword(raw: string): string {
  return raw.trim().replace(/\s+/gu, " ");
}

/** One row a list or search receipt prints. */
export interface TopicReceiptRow {
  /** The write-order number, or `null` when the row is a block rather than a marker. */
  readonly number: number | null;
  /** The topic's title; a block without one keeps an empty string. */
  readonly title: string;
  /** The conversation the row belongs to, when the reading was agent-wide. */
  readonly conversationId?: string;
  /** Who wrote the marker, when the reading carries it. */
  readonly createdBy?: string;
  /** When it was written, in the engine's own spelling. */
  readonly createdAt?: string;
  /** The first line of the section, when the reading carries one. */
  readonly excerpt?: string;
}

/**
 * The heading a list receipt leads with.
 *
 * @param mode the shape that was read
 * @param scope the agent and conversation the read was filed under
 * @returns the heading line
 */
export function topicListHeading(mode: TopicCommandListMode, scope: string): string {
  const shape =
    mode === "blocks" ? "blocks" : mode === "context" ? "markers" : "agent-wide markers";

  return `topic list ${scope} (${mode}): ${shape}`;
}

/**
 * The receipt for `/topic list`.
 *
 * A reading that carries no row is answered as an empty reading, not as a
 * failure, and the sentence says which shape was empty -- an agent-wide reading
 * has the additional caveat that its fan-out is never one engine snapshot, which
 * the caller states through `caveats`.
 *
 * @param rows the rows the reading carried, in its own order
 * @param mode the shape that was read
 * @param scope the agent and conversation the read was filed under
 * @param caveats limitations the caller must not hide
 * @returns the receipt the input area draws
 */
export function topicListReceipt(
  rows: readonly TopicReceiptRow[],
  mode: TopicCommandListMode,
  scope: string,
  caveats: readonly string[] = [],
): string {
  const lines = [topicListHeading(mode, scope)];

  if (rows.length === 0) {
    lines.push(
      mode === "blocks"
        ? "this conversation defines no topic blocks yet."
        : "no topic marker was reported for this reading.",
    );
  } else {
    for (const row of rows) lines.push(topicReceiptRowLine(row));
  }

  lines.push(...caveats.map((caveat) => `note: ${caveat}`));

  return lines.join("\n");
}

/**
 * The receipt for `/topic search`.
 *
 * @param keyword the keyword the reader typed; empty means "every topic"
 * @param rows the matching rows
 * @param scope the agent and conversation the read was filed under
 * @param caveats limitations the caller must not hide
 * @returns the receipt the input area draws
 */
export function topicSearchReceipt(
  keyword: string,
  rows: readonly TopicReceiptRow[],
  scope: string,
  caveats: readonly string[] = [],
): string {
  const named = keyword === "" ? "every topic" : `topics matching "${keyword}"`;
  const lines = [`topic search ${scope}: ${named}`];

  if (rows.length === 0) {
    lines.push(
      keyword === ""
        ? "this agent has no topic markers to list."
        : `no topic title or first line matches "${keyword}".`,
    );
  } else {
    lines.push(`${String(rows.length)} match${rows.length === 1 ? "" : "es"}:`);
    for (const row of rows) lines.push(topicReceiptRowLine(row));
  }

  lines.push(...caveats.map((caveat) => `note: ${caveat}`));

  return lines.join("\n");
}

/**
 * One row, in the spelling every topic receipt uses.
 *
 * @param row the row to print
 * @returns its line
 */
export function topicReceiptRowLine(row: TopicReceiptRow): string {
  const number = row.number === null ? "" : `#${String(row.number)} `;
  const title = row.title === "" ? "(untitled)" : row.title;
  const conversation = row.conversationId === undefined ? "" : ` · ${row.conversationId}`;
  const author = row.createdBy === undefined ? "" : ` by ${row.createdBy}`;
  const at = row.createdAt === undefined ? "" : ` at ${row.createdAt}`;
  const excerpt = row.excerpt === undefined || row.excerpt === "" ? "" : ` · ${row.excerpt}`;

  return `${number}${title}${conversation}${author}${at}${excerpt}`;
}

/** The sentence each machine-readable degradation reason stands for. */
const DEGRADATION_TEXT: Readonly<Record<string, string>> = {
  "no-agent-wide-wire":
    "the engine has no agent-wide topic index, so this reading is a fan-out of per-conversation reads",
  "per-conversation-reads": "each conversation was read separately",
  "default-conversation-not-listed":
    "the implicit default conversation is not listed, so its markers are not enumerated",
  "visibility-decided-by-host": "which conversations are visible is the host's decision",
  "enumeration-truncated": "the conversation enumeration stopped at its bound",
};

/**
 * Read the caveats an agent-wide reading carries.
 *
 * The reasons are machine codes; one this build does not know is repeated as it
 * came rather than dropped, because a caveat nobody classified is still a caveat.
 * The caller passes the reason list and the failing-conversation count, not the
 * reading shape, so both shells can use this without sharing a reading type.
 *
 * @param reasons the reading's own reason codes
 * @param unreadableConversations how many conversations the fan-out could not read
 * @returns the sentences a receipt prints
 */
export function topicDegradationCaveats(
  reasons: readonly string[],
  unreadableConversations: number,
): readonly string[] {
  const caveats = reasons.map(
    (reason) => DEGRADATION_TEXT[reason] ?? `the reading reports ${reason}`,
  );

  if (unreadableConversations > 0) {
    caveats.push(
      `${String(unreadableConversations)} conversation(s) could not be read, so their markers are missing`,
    );
  }

  return caveats;
}

/** What the read-back after a write established. */
export type TopicMarkReadBack =
  | { readonly kind: "listed"; readonly number: number | null }
  | { readonly kind: "absent" }
  | { readonly kind: "unreadable"; readonly reason: string };

/**
 * The receipt for `/topic <title> [summary]`.
 *
 * The ids are the engine's answer, and the last line states the read-back: the
 * marker the engine named is either in the list the same scope just read, or it
 * is not. A receipt never calls a write recorded before the list agreed.
 *
 * @param args the title and summary the marker was written with
 * @param receipt the ids the engine answered
 * @param scope the agent and conversation the write was filed under
 * @param readBack what reading the list back established
 * @returns the receipt the input area draws
 */
export function topicMarkReceipt(
  args: TopicMarkArguments,
  receipt: {
    readonly markerId: string;
    readonly anchorMessageId?: string | null;
    readonly contextMessageCount?: number | null;
    readonly conversationId?: string;
  },
  scope: string,
  readBack: TopicMarkReadBack,
): string {
  const lines = ["Topic marker recorded.", `  title:    ${args.title}`];

  if (args.summary !== undefined) lines.push(`  summary:  ${args.summary}`);

  lines.push(`  id:       ${receipt.markerId}`);

  if (receipt.anchorMessageId !== undefined && receipt.anchorMessageId !== null) {
    lines.push(
      receipt.contextMessageCount === undefined || receipt.contextMessageCount === null
        ? `  anchor:   ${receipt.anchorMessageId}`
        : `  anchor:   ${receipt.anchorMessageId} (the newest of ${String(
            receipt.contextMessageCount,
          )} in-context messages)`,
    );
  }

  if (receipt.conversationId !== undefined) lines.push(`  scope:    ${scope}`);

  lines.push(readBackLine(readBack));

  return lines.join("\n");
}

/**
 * The sentence the receipt ends with, which is the only claim it makes about the
 * write having landed.
 *
 * @param readBack what the list read established
 * @returns the line
 */
function readBackLine(readBack: TopicMarkReadBack): string {
  switch (readBack.kind) {
    case "listed":
      return readBack.number === null
        ? "  read back: the marker is in this conversation's list."
        : `  read back: marker #${String(readBack.number)} is in this conversation's list.`;
    case "absent":
      return "  read back: the marker the engine named is NOT in the list this scope read, so the write is not confirmed.";
    default:
      return `  read back: the list could not be read (${readBack.reason}), so the write is not confirmed.`;
  }
}

/**
 * The sentence for a line that carried no title.
 *
 * The write's own validation states the rule for an empty title, so this line
 * only names the gap; a title of spaces is the same gap.
 *
 * @returns the refusal sentence
 */
export function topicMarkMissingTitle(): string {
  return `a topic title is required. ${TOPIC_MARK_USAGE}`;
}
