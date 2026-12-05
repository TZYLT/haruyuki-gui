/**
 * The command tree: one description of the slash commands this build offers, and
 * the reading of a draft against it.
 *
 * What lives where
 *   The canonical words, their nesting, their argument windows and the two retired
 *   tables are data, and they live in `conversation-command-catalog.ts`. This
 *   module is the reading: it indexes that table, answers what may follow a token,
 *   and decides what a finished draft means. Nothing here restates a command word.
 *
 * Why one tree
 *   Three consumers ask about the same words. The candidate list asks "what may
 *   follow this token", the help surface asks "what are the paths and why is one
 *   unusable", and the submit path asks "what does this line mean". Answered in
 *   three places the answers drift -- a menu that offers a path the submit path
 *   refuses, help that lists a subcommand completion never inserts -- and the
 *   drift is visible to the reader. So the tree is data, and each consumer reads
 *   it through one of the three entry points below.
 *
 * The grammar
 *   Command mode is a single line that starts with `/`; this module asks the
 *   existing grammar module for that answer instead of repeating it
 *   (`isCommandPrefix`). A path is the canonical words after the slash, space
 *   separated: `agent rename`, `context limit`, `dream note remove`. Those strings
 *   are what a dispatcher switches on -- the reader returns the path, never the
 *   typed spelling, so a migrated word and its canonical form produce one path.
 *
 *   Arguments are everything after the longest path the tree recognises. They are
 *   split on whitespace for validation, while `rawArgs` keeps the line exactly as
 *   typed, because free text (a description, a path, a topic title) must reach the
 *   action with its own spaces intact.
 *
 * Two sources of unavailability, kept apart
 *   The tree states what this *build* cannot do, and it is the only place that
 *   does: a terminal-only word, a host-chrome action, a hidden compatibility
 *   spelling whose backend equivalence is unproven, a canonical path whose action
 *   is not connected yet. Those are design decisions, not runtime facts, so they
 *   do not belong in a callback that varies per session. A path that a shell
 *   already performs -- the usage reading, the context pages, reload, compact,
 *   settings, help -- therefore carries no barrier at all.
 *
 *   Everything else -- capability missing, permission refused, link down, backend
 *   mismatch -- arrives through `readiness`, keyed by the same path string. The
 *   contract is strict: a host that cannot perform a path must answer with a
 *   reason, because `undefined` means "no objection from the runtime". Reasons
 *   travel as given; this module never invents a sentence.
 *
 * GUI exceptions, declared in the catalog rather than implied
 *   - Retired spellings migrate directly: a moved word runs its canonical target
 *     with the arguments typed. The one ambiguous word, `/rename`, becomes a
 *     choice between renaming the current agent and the current conversation, and
 *     the name is handed over untouched.
 *   - Only canonical paths are offered. A retired or internal spelling resolves
 *     and is absent from the menu, help and the usage lines.
 *   - A bare family hub opens what the host already has: `/agent` and `/skill`
 *     their lists, `/context` the current context view, and `/session`,
 *     `/messages` and `/config` their subcommand help.
 *   - A path whose action is not wired stays visible with its reason, and still
 *     completes down to its argument level.
 *   - `/clear` and `/messages clear` stay in a hidden compatibility table and are
 *     answered as unavailable: whether they equal `/new` differs by backend and
 *     the evidence is not in hand. `/new` is the word the menu shows.
 *
 * What this module does not do
 *   No React, no transport, no storage, no copy, no mutation. A candidate is a
 *   word, a stable id and the range it would replace; the composer applies the
 *   edit and owns the caret. Nothing here runs a command or reads a session.
 */

import {
  CONVERSATION_COMMAND_TREE,
  INTERNAL_COMMAND_PATHS,
  LEGACY_COMMAND_PATHS,
  REMOVED_COMMAND_PATHS,
  isReservedConversationCommandName,
  type ConversationCommandBarrier,
  type ConversationCommandDefaultAction,
  type ConversationCommandNode,
} from "./conversation-command-catalog.js";
import { isCommandPrefix } from "./conversation-commands.js";

export type {
  ConversationCommandBarrier,
  ConversationCommandDefaultAction,
  ConversationCommandNode,
} from "./conversation-command-catalog.js";

export {
  CONVERSATION_COMMAND_TREE,
  LEGACY_COMMAND_PATHS,
  REMOVED_COMMAND_PATHS,
} from "./conversation-command-catalog.js";

/**
 * One word the reader can accept, and the range accepting it would rewrite.
 *
 * The range is a *token* boundary, not a caret position: replacing only the text
 * before the caret would leave the rest of the word behind when the caret sits
 * inside it, and replacing the whole line would swallow the tokens after it.
 * `insertText` is the word alone -- the separator that opens the next level is the
 * composer's decision, because an insertion at the end of a line and one in the
 * middle of a finished sentence want different ones.
 */
export interface ConversationCommandCandidate {
  /** Stable identifier of the node, independent of the typed spelling. */
  readonly id: string;
  /** What the menu prints: the slash form at the root, the bare word below it. */
  readonly label: string;
  /** One line of help, already written. */
  readonly detail?: string;
  /** Why this word cannot run, when the runtime or this build says it cannot. */
  readonly unavailableReason?: string;
  /** The text an accept writes in place of the range. */
  readonly insertText: string;
  /** Start of the token the accept replaces. */
  readonly replaceStart: number;
  /** End of the token the accept replaces, caret side included. */
  readonly replaceEnd: number;
  /** Whether the token already is this word, so enter can run instead of fill. */
  readonly exact: boolean;
}

export interface RuntimeCommandWord {
  readonly id: string;
  readonly description: string;
  readonly usage: string | null;
}

/**
 * What one draft means, as far as the tree and the runtime can say.
 *
 * `path` is the canonical form a dispatcher switches on. `reason` and `usage` are
 * codes and syntax rather than sentences: the display layer owns the wording, and
 * a code it cannot translate is a missing key rather than a silent nothing.
 */
export type ConversationCommandReading =
  | { kind: "message" }
  | { kind: "incomplete" }
  | { kind: "unknown"; token: string }
  | { kind: "invalid"; path: string; usage: string }
  | { kind: "unavailable"; path: string; reason: string; replacement?: string }
  | { kind: "rename-choice"; name: string }
  | { kind: "command"; path: string; args: readonly string[]; rawArgs: string };

/**
 * The reason codes this module produces.
 *
 * Strings rather than prose, so one code maps to one sentence per language and a
 * missing translation is visible. Runtime reasons passed through `readiness` are
 * the host's own vocabulary; these six are the ones the tree itself can state.
 */
export const COMMAND_UNAVAILABLE_REASONS = {
  /** A canonical path whose action this build has not connected. */
  notWired: "not-wired",
  /** Terminal appearance or control: the shell draws it, not the command face. */
  shellOnly: "shell-only",
  /** The host's own chrome performs it: tabs, closing a view, exiting. */
  hostNative: "host-native",
  /** No local task exists for it; the backend it would talk to is not this one. */
  backendOnly: "backend-only",
  /** Hidden compatibility whose backend equivalence is unproven. */
  unprovenBackend: "unproven-backend",
  /** Retired outright; `replacement` names the surviving path. */
  removed: "removed",
} as const;

/**
 * The `/compact` usage line, short form.
 *
 * The frozen command's own copy explains the picker, the compression rate and the
 * confirmation step; the reading only has to name the accepted spellings, because
 * the full explanation belongs to the help surface that shows it. What this string
 * must not do is offer a spelling the parser refuses.
 */
export const COMPACT_COMMAND_USAGE = "/compact [n] | /compact help";

/**
 * Whether `/compact`'s arguments are the frozen command's own accepted set.
 *
 * The frozen parser answers three shapes: no argument (summarize, then pick), the
 * word `help`, and one block number. Everything else is refused there and is
 * refused here, including the cloud backend's mode words, which the local
 * accession path does not take, and a bare `0`, which is not a block number. The
 * `config` child never reaches this check: it is a path, not an argument.
 */
function compactArgsValid(args: readonly string[]): boolean {
  if (args.length === 0) return true;
  if (args.length > 1) return false;

  const word = args[0];
  if (word === "help") return true;
  if (word === undefined || !/^\d+$/.test(word)) return false;

  return Number.parseInt(word, 10) >= 1;
}

/** One indexed node: its path, and the nearest barrier above or at it. */
interface IndexedCommand {
  readonly node: ConversationCommandNode;
  /** Canonical words joined by single spaces, without a leading slash. */
  readonly path: string;
  /** The nearest declared barrier from the root down to this node. */
  readonly barrier?: ConversationCommandBarrier;
}

/**
 * Every node by canonical path.
 *
 * A path is the dispatch key: two spellings that mean the same action -- a retired
 * word and its canonical target, `/memory recall` and the recall family -- share a
 * subtree but not the string, and the string is what a host switches on.
 */
function indexTree(roots: readonly ConversationCommandNode[]): ReadonlyMap<string, IndexedCommand> {
  const index = new Map<string, IndexedCommand>();

  const visit = (
    nodes: readonly ConversationCommandNode[],
    prefix: string,
    inherited: ConversationCommandBarrier | undefined,
  ): void => {
    for (const node of nodes) {
      const path = prefix === "" ? node.segment : `${prefix} ${node.segment}`;
      const barrier = node.barrier ?? inherited;
      index.set(path, barrier === undefined ? { node, path } : { node, path, barrier });
      if (node.children !== undefined) visit(node.children, path, barrier);
    }
  };

  visit(roots, "", undefined);
  return index;
}

const PATH_INDEX: ReadonlyMap<string, IndexedCommand> = indexTree(CONVERSATION_COMMAND_TREE);

/** One whitespace-delimited token of a draft, with its offsets in the draft. */
interface DraftToken {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

/** Split a draft into tokens; the text itself is never rewritten. */
function tokenize(text: string): readonly DraftToken[] {
  const tokens: DraftToken[] = [];
  const pattern = /\S+/g;
  let match = pattern.exec(text);

  while (match !== null) {
    tokens.push({ start: match.index, end: match.index + match[0].length, text: match[0] });
    match = pattern.exec(text);
  }

  return tokens;
}

/** The token the caret sits in or at the right edge of, if any. */
function tokenAt(tokens: readonly DraftToken[], caret: number): DraftToken | undefined {
  return tokens.find((token) => caret > token.start && caret <= token.end);
}

/** The path a first word names: canonical, migrated or internal; `undefined` otherwise. */
function resolveStartPath(word: string): string | undefined {
  if (PATH_INDEX.has(word)) return word;

  const target = LEGACY_COMMAND_PATHS[word] ?? INTERNAL_COMMAND_PATHS[word];

  return target !== undefined && PATH_INDEX.has(target) ? target : undefined;
}

/**
 * The words that may follow the token being typed.
 *
 * `readiness` is asked once per candidate, with that candidate's path, so a
 * candidate carries the exact reason the runtime has for refusing it. Returning
 * `undefined` means no objection: the caller offers the word. The tree's own
 * barrier is asked second, because a scope decision in this build outranks a host
 * that merely has nothing to say.
 *
 * A draft that is not command mode yields no candidates. An empty draft is not
 * command mode either: a host that opens the list explicitly knows it is offering
 * commands, and computes the synthetic slash itself rather than asking a plain
 * `""` to mean `/`.
 *
 * @param text the draft as the reader wrote it, caret included
 * @param caret the insertion point, in UTF-16 offsets into `text`
 * @param readiness the runtime's reason a path cannot run, or `undefined`
 * @returns the candidates for the token under the caret, in menu order
 */
export function completeConversationCommand(
  text: string,
  caret: number,
  readiness: (path: string) => string | undefined,
  runtime: readonly RuntimeCommandWord[] = [],
): readonly ConversationCommandCandidate[] {
  const end = Math.max(0, Math.min(caret, text.length));

  // Command mode is the existing grammar module's answer, so "the menu is open"
  // and "the submit path would read a command" cannot disagree about a draft.
  if (!text.slice(0, end).startsWith("/")) return [];
  if (!isCommandPrefix(text)) return [];

  const tokens = tokenize(text);
  const first = tokens[0];
  if (first === undefined) return [];

  const current = tokenAt(tokens, end);
  const boundary = current?.start ?? end;
  const settled = tokens.filter((token) => token.end <= boundary);

  if (settled.length === 0) return rootCandidates(text, end, first, readiness, runtime);

  const commandWord = settled[0];
  if (commandWord === undefined) return [];

  const startPath = resolveStartPath(commandWord.text.slice(1));
  if (startPath === undefined) return [];

  let indexed = PATH_INDEX.get(startPath);
  if (indexed === undefined) return [];

  let freeText = false;
  const consumed = new Set<string>();

  for (const word of settled.slice(1)) {
    // Once a word has been taken as free text, a later word that happens to name a
    // child is still part of that text: `/dream note buy remove` writes a note, it
    // does not reach the `remove` player.
    if (!freeText) {
      const child = PATH_INDEX.get(`${indexed.path} ${word.text}`);
      if (child !== undefined) {
        indexed = child;
        continue;
      }
    }

    if (indexed.node.options?.includes(word.text) === true) {
      consumed.add(word.text);
      continue;
    }

    if (indexed.node.textArg === true) {
      freeText = true;
      continue;
    }

    // A word the tree does not recognise here: the submit path refuses the line,
    // so the menu has nothing to add to it.
    return [];
  }

  const replaceStart = current?.start ?? end;
  const replaceEnd = current?.end ?? end;
  const tokenText = current === undefined ? "" : text.slice(current.start, current.end);
  const query = current === undefined ? "" : text.slice(current.start, Math.min(end, current.end));
  const needle = query.toLowerCase();
  const parentId = indexed.path.replace(/ /g, ".");
  const candidates: ConversationCommandCandidate[] = [];

  if (!freeText) {
    for (const child of indexed.node.children ?? []) {
      if (child.hidden === true) continue;
      if (needle !== "" && !child.segment.toLowerCase().startsWith(needle)) continue;

      const path = `${indexed.path} ${child.segment}`;
      const reason = readiness(path) ?? child.barrier ?? indexed.barrier;

      candidates.push({
        id: `${parentId}.${child.segment}`,
        label: child.segment,
        detail: child.detail,
        ...(reason === undefined ? {} : { unavailableReason: reason }),
        insertText: child.segment,
        replaceStart,
        replaceEnd,
        exact: tokenText === child.segment,
      });
    }
  }

  for (const option of indexed.node.options ?? []) {
    if (consumed.has(option)) continue;
    if (needle !== "" && !option.toLowerCase().startsWith(needle)) continue;

    // An option belongs to the command that receives it, so the readiness of that
    // command is what answers for it.
    const reason = readiness(indexed.path) ?? indexed.barrier;

    candidates.push({
      id: `${parentId}.${option}`,
      label: option,
      ...(reason === undefined ? {} : { unavailableReason: reason }),
      insertText: option,
      replaceStart,
      replaceEnd,
      exact: tokenText === option,
    });
  }

  return candidates;
}

/**
 * The candidate list while the command word itself is being typed.
 *
 * The first level keeps the historical containment match -- `rea` finds `/recall`
 * -- because there the reader is guessing at a word they half remember. Every
 * level below matches the typed prefix, because there the word is not a guess: it
 * is one of a declared set, and a containment match would offer `note` for `te`.
 */
function rootCandidates(
  text: string,
  caret: number,
  first: DraftToken,
  readiness: (path: string) => string | undefined,
  runtime: readonly RuntimeCommandWord[],
): readonly ConversationCommandCandidate[] {
  const needle = text.slice(1, Math.min(caret, first.end)).toLowerCase();
  const candidates: ConversationCommandCandidate[] = [];

  for (const node of CONVERSATION_COMMAND_TREE) {
    if (node.hidden === true) continue;
    if (needle !== "" && !node.segment.toLowerCase().includes(needle)) continue;

    const insert = `/${node.segment}`;
    const action = node.defaultAction;
    const reason =
      readiness(action?.kind === "subcommand" ? action.path : node.segment) ?? node.barrier;

    candidates.push({
      id: node.segment,
      label: insert,
      detail: node.detail,
      ...(reason === undefined ? {} : { unavailableReason: reason }),
      insertText: insert,
      replaceStart: 0,
      replaceEnd: first.end,
      exact: first.text === insert,
    });
  }

  for (const word of runtime) {
    if (isReservedConversationCommandName(word.id) || !word.id.toLowerCase().includes(needle)) {
      continue;
    }
    const insert = `/${word.id}`;
    const reason = readiness(word.id);
    candidates.push({
      id: word.id,
      label: insert,
      detail: word.usage ? `${word.description} · ${word.usage}` : word.description,
      ...(reason === undefined ? {} : { unavailableReason: reason }),
      insertText: insert,
      replaceStart: 0,
      replaceEnd: first.end,
      exact: first.text === insert,
    });
  }

  return candidates;
}

/**
 * What one draft means: the canonical path it names, the arguments after it, or
 * the reason nothing will run.
 *
 * The path is the longest run of declared words from the first one down. Anything
 * after it is an argument, including words that would be subcommands elsewhere --
 * a `/cd` target and a `/describe` sentence are text, not paths -- so the dispatch
 * key never grows from data the tree did not declare.
 *
 * @param text the draft as the reader wrote it
 * @param readiness the runtime's reason a path cannot run, or `undefined`
 * @returns the reading the submit path acts on
 */
export function readConversationCommand(
  text: string,
  readiness: (path: string) => string | undefined,
  runtime: readonly RuntimeCommandWord[] = [],
  verifiedClear = false,
): ConversationCommandReading {
  if (!isCommandPrefix(text)) return { kind: "message" };

  const trimmed = text.trim();
  const tokens = tokenize(trimmed);
  const first = tokens[0];

  if (first === undefined || first.text === "/") return { kind: "incomplete" };

  const word = first.text.slice(1);

  // The one retired spelling that is a question rather than a redirect: the
  // reader has to say which thing they are renaming before anything can run.
  if (word === "rename") return readRename(tokens, trimmed, readiness);

  const startPath = resolveStartPath(word);

  if (startPath === undefined) {
    const replacement = Object.hasOwn(REMOVED_COMMAND_PATHS, word)
      ? REMOVED_COMMAND_PATHS[word]
      : undefined;
    if (replacement !== undefined) {
      return {
        kind: "unavailable",
        path: word,
        reason: COMMAND_UNAVAILABLE_REASONS.removed,
        replacement,
      };
    }

    if (!isReservedConversationCommandName(word) && runtime.some((mod) => mod.id === word)) {
      const reason = readiness(word);
      return reason === undefined
        ? {
            kind: "command",
            path: word,
            args: tokens.slice(1).map((token) => token.text),
            rawArgs: trimmed.slice(first.end).trimStart(),
          }
        : { kind: "unavailable", path: word, reason };
    }
    return { kind: "unknown", token: word };
  }

  return readFromPath(startPath, tokens, 1, trimmed, readiness, verifiedClear);
}

/** The reading for `/rename`: an explicit target, or the choice itself. */
function readRename(
  tokens: readonly DraftToken[],
  trimmed: string,
  readiness: (path: string) => string | undefined,
): ConversationCommandReading {
  const second = tokens[1];

  if (second === undefined) return { kind: "invalid", path: "rename", usage: "/rename <name>" };

  if (second.text === "agent") return readFromPath("agent rename", tokens, 2, trimmed, readiness);

  if (second.text === "convo" || second.text === "conversation") {
    return readFromPath("session rename", tokens, 2, trimmed, readiness);
  }

  return { kind: "rename-choice", name: trimmed.slice(second.start) };
}

/**
 * Read a draft from a canonical path onward: extend the path, then judge the
 * build's barrier, the argument syntax and the runtime, in that order.
 *
 * The order is deliberate. A path this build cannot run is answered as such
 * before its argument syntax is judged, because "this word belongs to the
 * terminal" is the fact the reader needs, and a usage line for a word that will
 * never run is noise. The barrier is also what a bare default costs: a family
 * whose only meaning is help -- rendering the paths and their reasons -- stays
 * runnable even when none of its actions are, because help needs no action.
 */
function readFromPath(
  startPath: string,
  tokens: readonly DraftToken[],
  from: number,
  trimmed: string,
  readiness: (path: string) => string | undefined,
  verifiedClear = false,
): ConversationCommandReading {
  let indexed = PATH_INDEX.get(startPath);
  if (indexed === undefined) return { kind: "unknown", token: startPath };

  let index = from;

  while (index < tokens.length) {
    const token = tokens[index];
    if (token === undefined) break;

    const child = PATH_INDEX.get(`${indexed.path} ${token.text}`);
    if (child === undefined) break;

    indexed = child;
    index += 1;
  }

  let path = indexed.path;
  let node = indexed.node;
  let barrier = indexed.barrier;

  const firstArgument = tokens[index];
  const rawArgs = firstArgument === undefined ? "" : trimmed.slice(firstArgument.start).trim();
  const args = rawArgs === "" ? [] : rawArgs.split(/\s+/);
  const bare = args.length === 0;

  // A bare node whose declared default is one of its own children runs that child:
  // the reader asked for the family's ordinary behaviour, and the path that
  // carries it is the child's.
  if (bare && node.defaultAction?.kind === "subcommand") {
    const target = PATH_INDEX.get(node.defaultAction.path);
    if (target !== undefined) {
      path = target.path;
      node = target.node;
      barrier = target.barrier;
    }
  }

  const asksForHelp = bare && node.defaultAction?.kind === "help";

  if (barrier !== undefined && !asksForHelp && !(path === "clear" && verifiedClear)) {
    return unavailableReading(path, barrier, node);
  }

  // The one command whose accepted arguments are narrower than "free text": its
  // own frozen parser takes a block number or the word `help`, and anything else
  // is an error there rather than a note to the action.
  if (path === "compact" && !compactArgsValid(args)) {
    return { kind: "invalid", path, usage: COMPACT_COMMAND_USAGE };
  }

  if (argsRefused(node, args)) return { kind: "invalid", path, usage: usageOf(path, node) };

  if (!asksForHelp) {
    const reason = readiness(path);
    if (reason !== undefined) return { kind: "unavailable", path, reason };
  }

  return { kind: "command", path, args, rawArgs };
}

/** The refusal reading for a barred node, carrying a replacement when it has one. */
function unavailableReading(
  path: string,
  barrier: ConversationCommandBarrier,
  node: ConversationCommandNode,
): ConversationCommandReading {
  if (node.replacement !== undefined) {
    return { kind: "unavailable", path, reason: barrier, replacement: node.replacement };
  }

  return { kind: "unavailable", path, reason: barrier };
}

/**
 * Whether the argument list breaks the node's own window.
 *
 * Only what the tree can answer is answered here: a node that takes nothing, a
 * flag nobody declared, a flag repeated. Whether `128k` is an acceptable window is
 * the action's question -- it depends on the model catalogue -- so this layer
 * hands the words over rather than judging them twice.
 *
 * On a node that takes free text, a word nobody declared is the caller's text,
 * even when it starts with `--`: a question, a title or a sentence may contain
 * one, and the action that receives the line is the layer that can tell a flag
 * from prose. A declared flag is still recognised and still refused when it
 * repeats, because that is this layer's own window.
 */
function argsRefused(node: ConversationCommandNode, args: readonly string[]): boolean {
  if (args.length === 0) return false;

  const options = node.options ?? [];
  const freeText = node.textArg === true;

  if (!freeText && options.length === 0) return true;

  const seen = new Set<string>();

  for (const word of args) {
    if (options.includes(word)) {
      if (seen.has(word)) return true;
      seen.add(word);
      continue;
    }

    // Anything else is a word this node did not declare: free text on a node that
    // takes text, and a refusal on one whose window is a closed set.
    if (!freeText) return true;
  }

  return false;
}

/** The usage line for a path, built from the tree so it cannot go stale. */
function usageOf(path: string, node: ConversationCommandNode): string {
  const base = `/${path}`;
  if (node.usage !== undefined) return `${base} ${node.usage}`;

  const words = (node.children ?? [])
    .filter((child) => child.hidden !== true)
    .map((child) => child.segment);

  return words.length === 0 ? base : `${base} <${words.join("|")}>`;
}

/** One canonical row of the tree, for a help surface that renders the whole list. */
export interface ConversationCommandEntry {
  /** Canonical path a dispatcher switches on, without a leading slash. */
  readonly path: string;
  /** One line of help. */
  readonly detail: string;
  /** The full usage line, path included. */
  readonly usage: string;
  /** Enumerated values and flags accepted after the path. */
  readonly options: readonly string[];
  /** What a bare invocation means, when it means something of its own. */
  readonly defaultAction?: ConversationCommandDefaultAction;
  /** Why the path cannot run in this build, when that is a scope decision. */
  readonly unavailableReason?: string;
}

/**
 * Every offered path, parents before children, in menu order.
 *
 * Hidden words are absent: a retired spelling, a terminal-only leaf and a hidden
 * compatibility command are accepted as input but must not be taught as commands.
 * A path whose action is not wired stays here with its reason, because a reader
 * looking for it deserves to find out why it does nothing yet.
 *
 * @returns the canonical rows the help surface renders
 */
export function listConversationCommands(): readonly ConversationCommandEntry[] {
  const rows: ConversationCommandEntry[] = [];

  const visit = (
    nodes: readonly ConversationCommandNode[],
    prefix: string,
    inherited: ConversationCommandBarrier | undefined,
  ): void => {
    for (const node of nodes) {
      if (node.hidden === true) continue;

      const path = prefix === "" ? node.segment : `${prefix} ${node.segment}`;
      const barrier = node.barrier ?? inherited;

      rows.push({
        path,
        detail: node.detail,
        usage: usageOf(path, node),
        options: node.options ?? [],
        ...(node.defaultAction === undefined ? {} : { defaultAction: node.defaultAction }),
        ...(barrier === undefined ? {} : { unavailableReason: barrier }),
      });

      if (node.children !== undefined) visit(node.children, path, barrier);
    }
  };

  visit(CONVERSATION_COMMAND_TREE, "", undefined);
  return rows;
}
