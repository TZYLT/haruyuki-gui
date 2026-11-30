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
 *   - Everything after the first run of whitespace is the argument list. Every
 *     command delivered here refuses arguments, and a refused argument is not a
 *     message: nothing runs and the draft stays where it is.
 *   - Availability is consulted last. "This command takes no arguments" is
 *     therefore answered the same way whether or not the runtime advertises the
 *     command, and an unknown advertisement never hides a local action.
 */

import type { PageId } from "./contract.js";
import { parseCompactionEntry } from "./pages/compaction-entry.js";

/** The commands this build offers, named by their canonical spelling. */
export type CommandName = "compact" | "context" | "help" | "reload" | "usage";

/**
 * What a local command runs.
 *
 * `compaction` is the existing compression panel; `command-list` is the list the
 * completion menu and the help command share; `context-page` opens the context
 * and cost page and `usage-section` opens it at its usage section. Local means
 * the page can act without asking the engine, so no advertisement can hide it --
 * and, for the two reading commands, nothing is sent: the reader asked to look
 * at a page, not to say something in the conversation.
 */
export type LocalCommandAction = "compaction" | "command-list" | "context-page" | "usage-section";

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
 * One member today, and the union exists so a later accepted argument is an
 * addition here rather than a second reading in a consumer.
 */
export type CommandParamsRule = { readonly kind: "none" };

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
 * still being designed belongs in nobody's menu.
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
      return null;
  }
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

  const definition = commandIndex(registry).get(reading.token);

  if (definition === undefined) {
    return {
      kind: "unknown",
      reason: "unknown-command",
      token: reading.token,
      raw: reading.raw,
    };
  }

  const params = paramsOf(reading.args);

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
