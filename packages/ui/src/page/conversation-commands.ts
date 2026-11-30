/**
 * The slash-command grammar, and the one table the completion menu and the
 * submit path both read.
 *
 * Why one module for both
 *   "What does this draft mean?" has two askers: the menu, which has to decide
 *   whether the reader is typing a command and which commands to offer, and the
 *   submit path, which has to decide whether to send, to run, or to refuse and
 *   leave the draft alone. Answered in two places, the two answers drift -- one
 *   accepts a trailing space, the other does not -- and the drift is visible: a
 *   menu that offers a word the submit path rejects, or a refused word that gets
 *   sent as a message nobody typed.
 *
 * What it deliberately is not
 *   No React, no transport, no storage and no copy. Every refusal is a code
 *   (`param-not-allowed`, `unknown-command`, `command-unavailable`), and the
 *   layer that shows text maps the code to a sentence in the reader's language.
 *   Nothing here waits on the engine either: availability is an argument, so the
 *   same reading can be taken against a live advertisement or against a test
 *   fixture.
 *
 * The grammar
 *   - Command mode is a single line, after trimming its edges, whose first
 *     character is `/` and whose first word names a command: it starts with a
 *     letter and carries only letters, digits and hyphens, with no second slash.
 *     A path, a URL, a multi-line draft, a numeric word such as `/123` and a
 *     sentence that happens to contain a slash are messages.
 *   - A bare `/` is command mode too, because it is how the reader discovers the
 *     list. It is neither a message nor an unknown word: nothing runs and
 *     nothing is sent, and the draft stays.
 *   - The word after `/` is matched exactly against the table -- canonical name
 *     or alias, case-sensitively. A word that fits the grammar but nobody
 *     registered is unknown; it is not a message, so the reader keeps the text
 *     and may still send it explicitly.
 *   - Everything after the first run of whitespace is the argument list. A row
 *     that takes no arguments refuses them, and a refused argument is not a
 *     message: nothing runs and the draft stays where it is. The context window
 *     command takes words, and its words are judged by the command rather than
 *     by the grammar: "29k" is a well formed argument whose value is a result
 *     the reader has to see, not a refusal a parser can decide. That command
 *     also answers its engine-text spelling (`/context limit ...`), which is
 *     routed to the same row instead of becoming a second table entry.
 *   - Availability is consulted last. "This command takes no arguments" is
 *     therefore answered the same way whether or not the runtime advertises the
 *     command, and an unknown advertisement never hides a local action.
 */

import type { PageId } from "./contract.js";
import { parseCompactionEntry } from "./pages/compaction-entry.js";

/** The commands this build offers, named by their canonical spelling. */
export type CommandName =
  "compact" | "context" | "context-limit" | "context-pending" | "help" | "reload" | "usage";

/**
 * What a local command runs.
 *
 * `compaction` is the existing compression panel; `command-list` is the list the
 * completion menu and the help command share; `context-page` opens the context
 * and cost page and `usage-section` opens it at its usage section; and
 * `context-limit` / `context-pending` are the two commands that are not a page
 * at all -- one asks to change the window the engine keeps, the other asks what
 * prefix changes are registered but not applied. Local means the page can decide
 * without asking the engine first, so no advertisement can hide it -- and nothing
 * is sent for any of them: the reader asked a question of the tool, not to say
 * something in the conversation.
 */
export type LocalCommandAction =
  | "compaction"
  | "command-list"
  | "context-limit"
  | "context-page"
  | "context-pending"
  | "usage-section";

/**
 * The page a local action opens, and the section it asks that page for.
 *
 * The destination is data rather than a call site so the table stays the one
 * place that says what a command does. `pageId` is a catalogue id, so a page that
 * is renamed without updating this row stops compiling.
 *
 * `section` names the part of the page to put in view; `null` means its ordinary
 * first view. It travels through the page contract's own channel -- a page is
 * opened with a params record and reads it back as `props.params` -- so naming a
 * section needs no new field on the contract.
 */
export interface CommandPageTarget {
  readonly pageId: PageId;
  readonly section: string | null;
}

/**
 * How a command treats the text after its name.
 *
 * `none` refuses every argument: "this command takes no words" is a property of
 * the grammar, and it is answered before availability so a runtime that has not
 * spoken cannot change it. `accepted` hands the words to the row's own reader --
 * {@link parseContextLimitArgs} for the context window -- because whether a word
 * is good news depends on facts the grammar does not have: the model's default
 * window and the minimum this build will apply without an override.
 */
export type CommandParamsRule = { readonly kind: "none" } | { readonly kind: "accepted" };

/** Who performs a command once it is accepted. */
export type CommandAction =
  | { readonly kind: "local"; readonly localAction: LocalCommandAction }
  | { readonly kind: "engine" };

/** What has to be true before a command may run. */
export type CommandAvailabilityRequirement =
  { readonly kind: "always" } | { readonly kind: "advertised"; readonly name: string };

/** One row of the command table. */
export interface CommandDefinition {
  /** Canonical spelling, shown in the menu and routed to exactly once. */
  readonly name: CommandName;
  /** Other spellings that route here. Empty for every command in this build. */
  readonly aliases: readonly string[];
  readonly params: CommandParamsRule;
  readonly action: CommandAction;
  readonly availability: CommandAvailabilityRequirement;
}

/**
 * What the current runtime said its supported commands are.
 *
 * `null` is "no status yet" and is not the same as `[]`: an explicit empty list
 * means the runtime answered and has nothing, while `null` means nobody has
 * answered. Both hide an engine command; only the first is a fact. A local
 * command is offered in either case, because the page can run it alone.
 */
export interface CommandAvailability {
  readonly advertised: readonly string[] | null;
}

/** Availability before any status has arrived. */
export const UNKNOWN_COMMAND_AVAILABILITY: CommandAvailability = { advertised: null };

/**
 * What is known about one command right now, narrowed to three states.
 *
 * A consumer above the projection -- the composer, a menu, a submit check --
 * must not receive the engine's advertisement: the list is somebody else's
 * payload, it carries commands this build does not implement, and handing it to
 * a component invites that component to grow its own reading of it. The three
 * states below are the whole vocabulary such a consumer needs, and the
 * difference between the last two is the point: "nobody has answered yet" is
 * not "the runtime said no".
 */
export type CommandSupport = "unknown" | "supported" | "unsupported";

/** What is known about every command, keyed by canonical name. */
export type CommandSupportMap = {
  readonly [name in CommandName]?: CommandSupport;
};

/** Nothing known yet, which is the state before the first status frame. */
export const UNKNOWN_COMMAND_SUPPORT: CommandSupportMap = {};

/**
 * Turn the narrowed states into the availability the parser and menu read.
 *
 * The one conversion between the two vocabularies. `supported` names the command
 * on the advertised list; `unsupported` is an explicit empty answer; `unknown`
 * is the absent answer. A local command ignores all three.
 *
 * @param support what is known per command
 * @returns availability for the parser and menu functions
 */
export function availabilityFromSupport(support: CommandSupportMap): CommandAvailability {
  const advertised: string[] = [];
  let answered = false;

  for (const definition of COMMAND_REGISTRY) {
    if (definition.availability.kind !== "advertised") continue;

    const state = support[definition.name];

    if (state === "supported") advertised.push(definition.availability.name);

    // `unsupported` is the runtime saying "not this one", so the list it implies
    // is a fact rather than an absence.
    if (state === "unsupported") answered = true;
  }

  if (advertised.length > 0) return { advertised };
  if (answered) return { advertised: [] };

  return UNKNOWN_COMMAND_AVAILABILITY;
}

/**
 * Why a slash input did not become a runnable command.
 *
 * The display layer maps exactly this set; it is exported so that layer cannot
 * quietly invent a fourth code, and so a test can assert every member is
 * reachable.
 */
export type CommandRefusalReason = "param-not-allowed" | "unknown-command" | "command-unavailable";

/**
 * The command table delivered by this build, in menu order.
 *
 * A row is added when a command has a real destination: a name whose action is
 * still being designed belongs in nobody's menu. The two context rows were added
 * with their argument reader and their policy, not with a page to open, because
 * what they answer ("set to 200,000", "this engine reports no pending prefix
 * changes") is the destination.
 */
export const COMMAND_REGISTRY: readonly CommandDefinition[] = [
  {
    name: "compact",
    aliases: [],
    params: { kind: "none" },
    action: { kind: "local", localAction: "compaction" },
    availability: { kind: "always" },
  },
  {
    name: "context",
    aliases: [],
    params: { kind: "none" },
    action: { kind: "local", localAction: "context-page" },
    availability: { kind: "always" },
  },
  {
    name: "context-limit",
    aliases: [],
    params: { kind: "accepted" },
    action: { kind: "local", localAction: "context-limit" },
    availability: { kind: "always" },
  },
  {
    name: "context-pending",
    aliases: [],
    params: { kind: "accepted" },
    action: { kind: "local", localAction: "context-pending" },
    availability: { kind: "always" },
  },
  {
    name: "help",
    aliases: [],
    params: { kind: "none" },
    action: { kind: "local", localAction: "command-list" },
    availability: { kind: "always" },
  },
  {
    name: "reload",
    aliases: [],
    params: { kind: "none" },
    action: { kind: "engine" },
    availability: { kind: "advertised", name: "reload" },
  },
  {
    name: "usage",
    aliases: [],
    params: { kind: "none" },
    action: { kind: "local", localAction: "usage-section" },
    availability: { kind: "always" },
  },
];

/**
 * The page a local action opens, or `null` when it opens none.
 *
 * The single place that knows which command sends the reader where, so a
 * submit path reads this instead of keeping its own copy of the mapping. The
 * rows above are ordered by name; this is ordered by what the reader sees, which
 * is why it is a function and not a field on every row.
 *
 * `null` is "this action does not move the page". For the two context commands
 * that is the point of them: one changes a setting and the other reports what a
 * backend knows, and neither is a destination the reader can be sent to.
 *
 * @param action the local action a matched row carries
 * @returns the destination, or `null` for an action that stays in the page
 */
export function pageTargetOf(action: LocalCommandAction): CommandPageTarget | null {
  switch (action) {
    case "context-page":
      return { pageId: "context", section: null };
    case "usage-section":
      return { pageId: "context", section: "usage" };
    case "compaction":
    case "command-list":
    case "context-limit":
    case "context-pending":
      return null;
  }
}

/**
 * The context-window policy, as values.
 *
 * What `/context-limit` means is decided here and nowhere else: the grammar hands
 * over the words, this section says whether they name a window, whether that
 * window may be applied, and what a bare request means. The engine's own text
 * interface decides the same questions in its own module, and the rules below are
 * copied from it deliberately rather than approximated: a page that applied
 * 20,000 tokens where the engine refuses anything under 30,000 would let a reader
 * make a conversation unusable from its own composer.
 *
 * Three rules, in the order they are applied:
 *
 * 1. **Words, not prose.** A value is an integer with optional `_` or `,`
 *    separators and an optional `k`/`m` suffix, so `1_000_000`, `1,000,000`,
 *    `1m` and `128k` all name a window. The separators are stripped wherever they
 *    appear rather than validated as grouping, which is the engine's own reading:
 *    `2,00k` is 200k here and 200k there.
 * 2. **A floor, unless overridden.** Below {@link MIN_CONTEXT_WINDOW_TOKENS} the
 *    request is refused with a reason; the override flag is the reader saying
 *    they meant it, and it is also the only way past the model's own default.
 * 3. **No words means reset.** A bare `/context-limit` restores the model
 *    catalogue's default window -- a fact the caller has to supply, so a caller
 *    without one is refused rather than guessed at.
 *
 * Nothing here writes anything: the change leaves as a value and the layer that
 * owns the engine and the store performs it.
 */
export const MIN_CONTEXT_WINDOW_TOKENS = 30_000;

/** The one word that lifts the floor and the model ceiling. */
export const CONTEXT_LIMIT_OVERRIDE_FLAG = "--override";

/** What one argument list asked for: a window, or a reset to the model's own. */
export type ContextLimitAsk =
  | { readonly kind: "set"; readonly tokens: number; readonly override: boolean }
  | { readonly kind: "reset"; readonly override: boolean };

/**
 * Why an argument list names no request at all.
 *
 * Grammar-level refusals carry data rather than sentences: the display layer owns
 * the wording, and a code it cannot translate is a missing key rather than a
 * silent nothing. `invalid-value` keeps the word the reader typed, because the
 * sentence that helps them quotes it back.
 */
export type ContextLimitArgumentRefusal =
  | { readonly kind: "invalid-value"; readonly raw: string }
  | { readonly kind: "unknown-option"; readonly option: string }
  | { readonly kind: "too-many-values" };

/** One argument list, read. */
export type ContextLimitReading = ContextLimitAsk | ContextLimitArgumentRefusal;

/**
 * Read one token count, or `null` when the word is not one.
 *
 * The four accepted spellings are the engine interface's own, and everything else
 * is refused rather than coerced: `parseInt("128k tokens")` would give 128, which
 * is a window nobody asked for.
 *
 * @param raw one word from the argument list
 * @returns the token count it names, or `null` when it names none
 */
export function parseContextWindowTokens(raw: string): number | null {
  const cleaned = raw.trim().replace(/_/g, "").replace(/,/g, "");
  const match = /^(\d+)([kKmM]?)$/.exec(cleaned);

  if (match === null) return null;

  const base = Number.parseInt(match[1] ?? "", 10);

  if (!Number.isSafeInteger(base)) return null;

  const suffix = (match[2] ?? "").toLowerCase();
  const multiplier = suffix === "m" ? 1_000_000 : suffix === "k" ? 1_000 : 1;
  const tokens = base * multiplier;

  return Number.isSafeInteger(tokens) ? tokens : null;
}

/**
 * Read the words after `/context-limit`.
 *
 * Order matters, and it is the engine's order: an unknown option is named before
 * the values are counted, so `--force 200k` reports the option rather than a
 * count, and the override flag on its own is a reset that carries the flag.
 *
 * @param params the argument words, already split
 * @returns the request they name, or the reason they name none
 */
export function parseContextLimitArgs(params: readonly string[]): ContextLimitReading {
  const values: string[] = [];
  let override = false;

  for (const word of params) {
    if (word === CONTEXT_LIMIT_OVERRIDE_FLAG) {
      override = true;
    } else if (word.startsWith("--")) {
      return { kind: "unknown-option", option: word };
    } else {
      values.push(word);
    }
  }

  if (values.length > 1) return { kind: "too-many-values" };
  if (values.length === 0) return { kind: "reset", override };

  const raw = values[0] ?? "";
  const tokens = parseContextWindowTokens(raw);

  // Zero is a number and a window no conversation can be answered at, so it is
  // refused with the word the reader typed rather than applied as a ceiling.
  return tokens === null || tokens <= 0
    ? { kind: "invalid-value", raw }
    : { kind: "set", tokens, override };
}

/**
 * What the caller knows about this conversation's model.
 *
 * The default window is the model catalogue's own answer for the model in use,
 * and it is the caller's fact: this layer has never seen a model catalogue, a
 * model listing or an agent record. Absent is a real state -- a model nobody
 * knows -- and in it both the reset and the ceiling are refused instead of
 * invented, because a reset to a window nobody can name is a write the reader
 * did not ask for.
 */
export interface ContextLimitModelFacts {
  readonly defaultWindow?: number;
}

/** Why a well formed request was not applied. */
export type ContextLimitRefusal =
  | ContextLimitArgumentRefusal
  | { readonly kind: "below-minimum"; readonly tokens: number }
  | {
      readonly kind: "above-model-default";
      readonly tokens: number;
      readonly defaultWindow: number;
    }
  | { readonly kind: "no-default-window" };

/**
 * What a caller should do with one request.
 *
 * `applied` is the change to perform. `reset` says the window is the model's
 * default rather than one the reader typed, which is the difference the receipt
 * has to state, and `override` says the reader lifted the ceilings themselves.
 * `refused` is the reason the reader must be shown.
 */
export type ContextLimitVerdict =
  | {
      readonly kind: "applied";
      readonly tokens: number;
      readonly reset: boolean;
      readonly override: boolean;
    }
  | { readonly kind: "refused"; readonly refusal: ContextLimitRefusal };

/**
 * Decide one request against what the caller knows about the model.
 *
 * The two refusals that depend on an override are the engine's own rules: a reset
 * is validated by nothing, because the default it restores is already the number
 * the catalogue states.
 *
 * @param reading what the argument list asked for
 * @param facts the model's default window, when the caller knows it
 * @returns the change to perform, or the reason it is refused
 */
export function checkContextLimit(
  reading: ContextLimitReading,
  facts: ContextLimitModelFacts,
): ContextLimitVerdict {
  if (
    reading.kind === "invalid-value" ||
    reading.kind === "unknown-option" ||
    reading.kind === "too-many-values"
  ) {
    return { kind: "refused", refusal: reading };
  }

  if (reading.kind === "reset") {
    return facts.defaultWindow === undefined
      ? { kind: "refused", refusal: { kind: "no-default-window" } }
      : { kind: "applied", tokens: facts.defaultWindow, reset: true, override: reading.override };
  }

  if (!reading.override && reading.tokens < MIN_CONTEXT_WINDOW_TOKENS) {
    return { kind: "refused", refusal: { kind: "below-minimum", tokens: reading.tokens } };
  }

  if (
    !reading.override &&
    facts.defaultWindow !== undefined &&
    reading.tokens > facts.defaultWindow
  ) {
    return {
      kind: "refused",
      refusal: {
        kind: "above-model-default",
        tokens: reading.tokens,
        defaultWindow: facts.defaultWindow,
      },
    };
  }

  return { kind: "applied", tokens: reading.tokens, reset: false, override: reading.override };
}

/** A draft that is not command mode, so it is sent as an ordinary message. */
export interface MessageInput {
  readonly kind: "message";
}

/** An accepted command with the argument list it carries (empty in this build). */
export interface CommandInput {
  readonly kind: "command";
  readonly name: CommandName;
  readonly params: readonly string[];
  /** The row that matched, so a consumer reads the action instead of a second table. */
  readonly definition: CommandDefinition;
  /** The input exactly as typed, so a caller can compare it with the draft. */
  readonly raw: string;
}

/** A known command whose arguments this build cannot honour. Nothing runs. */
export interface InvalidParamsInput {
  readonly kind: "invalid-params";
  readonly name: CommandName;
  readonly reason: "param-not-allowed";
  readonly params: readonly string[];
  readonly raw: string;
}

/** A slash input whose word is not in the table. The text is kept for resending. */
export interface UnknownInput {
  readonly kind: "unknown";
  readonly reason: "unknown-command";
  /** The word after `/` that matched no row. */
  readonly token: string;
  readonly raw: string;
}

/** A known command the current runtime does not offer. The text is kept. */
export interface UnavailableInput {
  readonly kind: "unavailable";
  readonly name: CommandName;
  readonly reason: "command-unavailable";
  readonly raw: string;
}

/**
 * Command mode with no word yet, which is a bare `/`.
 *
 * It is the draft that discovers the list, so it must not be a message -- a
 * message would send a lone slash -- and it must not be an unknown word -- a
 * refusal would tell the reader they misspelled nothing. Nothing runs, nothing
 * is sent, and the draft stays where the reader left it.
 */
export interface IncompleteInput {
  readonly kind: "incomplete";
  readonly raw: string;
}

/** Everything one composer draft can mean. */
export type ComposerInput =
  | MessageInput
  | CommandInput
  | InvalidParamsInput
  | UnknownInput
  | UnavailableInput
  | IncompleteInput;

/**
 * A single line's first word, and what followed it.
 *
 * `null` from `readCommandToken` means "not command mode"; it is not an error,
 * because a message is the ordinary case.
 */
interface CommandToken {
  readonly token: string;
  readonly args: string;
  readonly raw: string;
}

/**
 * The first word of a command-mode draft, or `null` for a message.
 *
 * Two rules, in this order, and the order is the whole point:
 *
 * 1. The compatibility rule. Input whose trimmed form is exactly `/compact` is
 *    that command, with whatever whitespace surrounded it. The compression
 *    entry already accepted `"\n  /compact  \n"`, and a reader whose draft
 *    works today must not stop working because the command surface arrived.
 * 2. The grammar rule. Everything else is command mode only when the *first
 *    character of what was typed* is `/` and the text holds no line break. That
 *    is deliberately stricter than trimming first: `" /reload"` is a message
 *    (the reader wrote a sentence that begins with a space, not a command), and
 *    `"/reload\n\n"` is a message too (a draft with a break in it is prose, and
 *    trimming would hide the break from the rule that has to judge it).
 */
function readCommandToken(text: string): CommandToken | null {
  // Rule 1: the one historical literal, matched the way the old parser matched
  // it so the existing entry point keeps every input it used to accept.
  if (parseCompactionEntry(text) === "prepare") {
    return { token: "compact", args: "", raw: text };
  }

  // Rule 2: no trimming before this line. A leading space or a line break is
  // exactly the difference between "a command" and "a draft that starts with a
  // slash", and both have to be visible here.
  if (!text.startsWith("/")) return null;

  if (/[\r\n]/.test(text)) return null;

  const end = text.search(/\s/);
  const head = end === -1 ? text : text.slice(0, end);
  const token = head.slice(1);
  const args = end === -1 ? "" : text.slice(end).trim();

  // A bare `/` is the discovery draft, not a path and not a typo. It stays in
  // command mode with an empty word so the menu opens and the submit path can
  // refuse to send it.
  if (token === "") return { token, args, raw: text };

  // A slash inside the first word is a path. `/tmp`, a single word with no
  // inner slash, stays in command mode: it is a word nobody registered, and the
  // reader gets the unknown-command answer plus the explicit plain send.
  if (token.includes("/")) return null;

  // A command name starts with a letter. A numeric first word such as `/123`
  // and anything else a name cannot contain (a dot, a query mark, an
  // underscore) says the reader is writing a token-shaped message rather than
  // a command, so `/2024`, `/notes.txt` and `/compact?` are sent, not refused.
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(token)) return null;

  return { token, args, raw: text };
}

/** Index canonical names and aliases onto their rows; the first row wins a collision. */
function commandIndex(
  registry: readonly CommandDefinition[],
): ReadonlyMap<string, CommandDefinition> {
  const index = new Map<string, CommandDefinition>();

  for (const definition of registry) {
    for (const word of [definition.name, ...definition.aliases]) {
      if (!index.has(word)) index.set(word, definition);
    }
  }

  return index;
}

/**
 * The argument spelling of a command, when the engine's own text interface spells
 * one that way.
 *
 * `/context limit 200k` and `/context-limit 200k` must be the same command, and
 * only one of the two is a row: the menu offers the hyphenated name, because a
 * list that also offered `/context limit ...` would describe one action twice,
 * while accepting a spelling the menu never shows costs the reader nothing.
 * Routing happens here, once, so a reader who learned the command from the
 * engine's documentation is not told the word does not exist -- and so no second
 * table entry, alias or description has to be kept in step with the first.
 *
 * Only the first word is considered. A flag cannot collide with a command name,
 * because a name carries no leading hyphen, and a word that names no row is left
 * where it is: `/context page` stays an argument of `/context`, which refuses it.
 *
 * @param definition the row the typed word matched
 * @param params the argument words that followed it
 * @param index the table, indexed by canonical name and alias
 * @returns the row to run and the words that row receives
 */
function routeArgumentSpelling(
  definition: CommandDefinition,
  params: readonly string[],
  index: ReadonlyMap<string, CommandDefinition>,
): { readonly definition: CommandDefinition; readonly params: readonly string[] } {
  if (definition.name !== "context" || params.length === 0) return { definition, params };

  const candidate = index.get(`context-${params[0] ?? ""}`);

  return candidate === undefined
    ? { definition, params }
    : { definition: candidate, params: params.slice(1) };
}

/** Split the text after a command name into argument words. */
function paramsOf(args: string): readonly string[] {
  return args === "" ? [] : args.split(/\s+/);
}

/** Whether the runtime's answer satisfies one requirement. */
function requirementMet(
  requirement: CommandAvailabilityRequirement,
  availability: CommandAvailability,
): boolean {
  if (requirement.kind === "always") return true;

  const advertised = availability.advertised;

  return advertised !== null && advertised.includes(requirement.name);
}

/**
 * Read a draft as far as the grammar and the table can.
 *
 * Availability is not consulted here, so this is the function a grammar test
 * wants. The submit path wants `resolveComposerInput`, which adds the one check
 * that depends on the runtime.
 *
 * @param text the draft as the reader wrote it
 * @param registry the table to route through; a test passes its own
 * @returns the reading, with refusals as codes rather than sentences
 */
export function parseComposerInput(
  text: string,
  registry: readonly CommandDefinition[] = COMMAND_REGISTRY,
): ComposerInput {
  const reading = readCommandToken(text);

  if (reading === null) return { kind: "message" };

  // No word yet: the menu is what this draft asks for, and there is nothing to
  // route, run or send.
  if (reading.token === "") return { kind: "incomplete", raw: reading.raw };

  const index = commandIndex(registry);
  const matched = index.get(reading.token);

  if (matched === undefined) {
    return {
      kind: "unknown",
      reason: "unknown-command",
      token: reading.token,
      raw: reading.raw,
    };
  }

  const routed = routeArgumentSpelling(matched, paramsOf(reading.args), index);
  const { definition, params } = routed;

  // Arguments are checked before availability so "this command takes none" is a
  // property of the grammar, not of whether the runtime happens to advertise it.
  if (definition.params.kind === "none" && params.length > 0) {
    return {
      kind: "invalid-params",
      reason: "param-not-allowed",
      name: definition.name,
      params,
      raw: reading.raw,
    };
  }

  return {
    kind: "command",
    name: definition.name,
    params,
    definition,
    raw: reading.raw,
  };
}

/**
 * Read a draft the way the submit path must: grammar, then arguments, then
 * availability.
 *
 * Only an otherwise runnable command can become unavailable. A refusal keeps
 * its own reason, because "drop the argument" and "this runtime cannot do it"
 * lead the reader to different actions.
 *
 * @param text the draft as the reader wrote it
 * @param availability what the current runtime advertised
 * @param registry the table to route through; a test passes its own
 * @returns the reading the submit path acts on
 */
export function resolveComposerInput(
  text: string,
  availability: CommandAvailability,
  registry: readonly CommandDefinition[] = COMMAND_REGISTRY,
): ComposerInput {
  const reading = parseComposerInput(text, registry);

  if (reading.kind !== "command") return reading;

  if (isCommandAvailable(reading.name, availability, registry)) return reading;

  return {
    kind: "unavailable",
    reason: "command-unavailable",
    name: reading.name,
    raw: reading.raw,
  };
}

/**
 * Whether one command may run against this availability.
 *
 * A host asks this again before it executes anything: the advertisement can
 * change between the menu render and the click, and a page that ran a command
 * from a stale menu would send a request the runtime has already said it cannot
 * honour.
 *
 * @param name canonical command name
 * @param availability what the current runtime advertised
 * @param registry the table to route through; a test passes its own
 * @returns whether the requirement is met
 */
export function isCommandAvailable(
  name: CommandName,
  availability: CommandAvailability,
  registry: readonly CommandDefinition[] = COMMAND_REGISTRY,
): boolean {
  const definition = registry.find((entry) => entry.name === name);

  if (definition === undefined) return false;

  return requirementMet(definition.availability, availability);
}

/**
 * The rows the menu may offer for this availability, in table order.
 *
 * A local command is offered even before any status arrives, because the page
 * can run it without the engine's help. An engine command is offered only after
 * an explicit advertisement names it.
 *
 * @param availability what the current runtime advertised
 * @param registry the table to route through; a test passes its own
 * @returns the offerable rows
 */
export function availableCommands(
  availability: CommandAvailability,
  registry: readonly CommandDefinition[] = COMMAND_REGISTRY,
): readonly CommandDefinition[] {
  return registry.filter((definition) => requirementMet(definition.availability, availability));
}

/**
 * The rows a partially typed command could still become.
 *
 * The prefix may arrive with or without the leading slash and with trailing
 * text, so `/re`, `re` and `/re ` all mean the same menu. Matching ignores case
 * the way a menu should -- the reader may have caps lock on -- while routing
 * stays exact, because choosing a candidate inserts its canonical spelling and
 * a reader who types `/RELOAD` and presses Enter gets the unknown answer rather
 * than a command they did not spell.
 *
 * Availability is applied first, so a hidden command never shows in the menu and
 * a submitted-but-hidden word keeps its specific "unavailable" answer.
 *
 * @param prefix the draft, or just the word after the slash
 * @param availability what the current runtime advertised
 * @param registry the table to route through; a test passes its own
 * @returns matching rows in table order
 */
export function matchCommands(
  prefix: string,
  availability: CommandAvailability,
  registry: readonly CommandDefinition[] = COMMAND_REGISTRY,
): readonly CommandDefinition[] {
  // A command line that already carries arguments is finished, not half-typed.
  // Every row the menu could offer would be written in place of the whole draft,
  // and the arguments would go with it -- so there is no candidate to offer.
  // The submit path is what judges the line, and refusing it keeps the text.
  if (hasCommandArgs(prefix)) return [];

  const wanted = normalizePrefix(prefix);

  return availableCommands(availability, registry).filter((definition) =>
    wantsWord(definition, wanted),
  );
}

/** Reduce a draft to the lowercase word a menu should match against. */
function normalizePrefix(prefix: string): string {
  const trimmed = prefix.trim();
  const word = trimmed.startsWith("/") ? trimmed.slice(1) : trimmed;
  const end = word.search(/\s/);

  return (end === -1 ? word : word.slice(0, end)).toLowerCase();
}

/** Whether a row's canonical name or one of its aliases starts with the word. */
function wantsWord(definition: CommandDefinition, wanted: string): boolean {
  if (wanted === "") return true;

  return [definition.name, ...definition.aliases].some((word) =>
    word.toLowerCase().startsWith(wanted),
  );
}

/**
 * Whether this draft is in command mode at all.
 *
 * The menu uses this to open and close; it is derived from the same token reader
 * the parser uses, so "the menu is open" and "the submit path would read a
 * slash word" cannot disagree. Note that command mode includes drafts that are
 * refused (unknown, bad arguments): the box is still a command box there, and
 * the refusal is what the reader needs to see.
 *
 * @param text the draft as the reader wrote it
 * @returns whether the draft is a single line that starts with a slash word
 */
export function isCommandPrefix(text: string): boolean {
  return readCommandToken(text) !== null;
}

/**
 * Whether this draft is a command *word still being typed*, which is the only
 * state the completion list may open in.
 *
 * The difference from {@link isCommandPrefix} is the difference between "the
 * box is a command box" and "there is a word to complete". A command line with
 * arguments -- or a word the reader has already finished with a space -- is a
 * finished line: the menu has nothing to add to it, and any candidate it did
 * offer would be written over the text, taking the arguments with it. Command
 * mode therefore stays true for those drafts (the submit path still refuses
 * them), while completion turns off.
 *
 * @param text the draft as the reader wrote it
 * @returns whether the draft is a single word that is still growing
 */
export function isCommandCompletion(text: string): boolean {
  return readCommandToken(text) !== null && !/\s/.test(text);
}

/**
 * Whether the reader has typed past the command name.
 *
 * The name itself is the word before the first whitespace; everything after it,
 * once trimmed, is the argument list. A trailing space is not an argument, so
 * `/compact ` still counts as a bare command and stays executable.
 *
 * @param text the draft as the reader wrote it
 * @returns whether the draft carries arguments the menu must not overwrite
 */
export function hasCommandArgs(text: string): boolean {
  const reading = readCommandToken(text);

  return reading !== null && reading.args !== "";
}
