/**
 * Frozen migration and completion samples for the shared conversation input.
 *
 * Test-only by design: this module is not re-exported from the package entry
 * point and imports no production module. The companion test is the only reader
 * today; the command tree lives in the parity fixture.
 *
 * The tables are the terminal build's retired-name map (44 moved, 7 removed)
 * and the completion samples that pin the matching and insertion rules. Each
 * moved target keeps the exact instruction the terminal prints, so the canonical
 * path is derived by the same rule the terminal uses: the literal words before
 * the first placeholder.
 */

export interface MovedCommand {
  /** The retired spelling, including its slash. */
  readonly oldName: string;
  /** The instruction the terminal prints for the old spelling. */
  readonly target: string;
  /** Canonical path the target names. */
  readonly path: readonly string[];
}

export interface RemovedCommand {
  readonly oldName: string;
  /** The surviving command the terminal names instead. */
  readonly replacement: string;
}

/**
 * Split a moved target into the canonical path it names.
 *
 * The target is terminal output, not a canonical spelling: it may end in a
 * placeholder (`<name>`, `<save|load|...>`) or a parenthetical second target.
 * The canonical path is the literal words before the first placeholder.
 */
export function canonicalPathOf(target: string): readonly string[] {
  const [command, ...rest] = target.trim().split(/\s+/);

  if (command === undefined || !command.startsWith("/")) return [];

  const path = [command.slice(1)];
  for (const word of rest) {
    if (word.startsWith("<") || word.startsWith("[") || word.startsWith("(")) break;
    path.push(word);
  }
  return path;
}

// ── Retired top-level names ─────────────────────────────────────────

const MOVED_SEEDS: readonly (readonly [string, string])[] = [
  // moved into /agent
  ["/agents", "/agent list"],
  ["/pin", "/agent pin"],
  ["/unpin", "/agent unpin"],
  ["/pinned", "/agent pinned"],
  ["/rename", "/agent rename <name> (or /session rename <name>)"],
  ["/description", "/agent describe <text>"],
  ["/system", "/agent system"],
  ["/personality", "/agent personality"],
  ["/toolset", "/agent toolset"],
  ["/subagents", "/agent subagents"],
  ["/ade", "/agent ade"],
  ["/profile", "/agent profile <save|load|delete|usage> [name]"],
  // moved into /session
  ["/logout", "/session logout"],
  // moved into /memory
  ["/memfs", "/memory memfs"],
  ["/memory-repository", "/memory remote"],
  ["/palace", "/memory palace"],
  ["/init", "/memory init"],
  ["/sleeptime", "/memory config"],
  // moved into /messages
  ["/message-history", "/messages history"],
  ["/clear-messages", "/messages clear"],
  // moved into /skill
  ["/skills", "/skill list"],
  ["/skill-creator", "/skill skill-creator"],
  // moved into /context
  ["/context-limit", "/context limit"],
  ["/context-pending", "/context pending"],
  ["/compaction", "/compact config"],
  // moved into /config
  ["/experiments", "/config experiments"],
  ["/mods", "/config mods"],
  ["/statusline", "/config statusline"],
  ["/title", "/config title"],
  ["/terminal", "/config terminal"],
  ["/font-width", "/config font-width"],
  ["/console-font", "/config console-font"],
  ["/stream", "/config stream"],
  ["/reasoning-tab", "/config reasoning-tab"],
  ["/system-reminders", "/config system-reminders"],
  ["/mcp", "/config mcp"],
  ["/hooks", "/config hooks"],
  ["/secret", "/config secret"],
  ["/connect", "/config connect"],
  // moved into /maintenance
  ["/feedback", "/maintenance feedback"],
  ["/bg", "/maintenance bg"],
  ["/workflows", "/maintenance workflows"],
  ["/install-github-app", "/maintenance install-github-app"],
  // listed under /topic, which is a command rather than a hub
  ["/topics", "/topic list"],
];

const REMOVED_SEEDS: readonly (readonly [string, string])[] = [
  ["/chdir", "/cd <path>"],
  ["/reflection", "/reflect"],
  ["/set-max-context", "/context limit"],
  ["/profiles", "/agent pinned"],
  ["/link", "/agent toolset"],
  ["/unlink", "/agent toolset"],
  ["/conversations", "/resume"],
];

export const MOVED_COMMANDS: readonly MovedCommand[] = MOVED_SEEDS.map(([oldName, target]) => ({
  oldName,
  target,
  path: canonicalPathOf(target),
}));

export const REMOVED_COMMANDS: readonly RemovedCommand[] = REMOVED_SEEDS.map(
  ([oldName, replacement]) => ({ oldName, replacement }),
);

/** Every retired token without its slash; reserved against mod names. */
export const RETIRED_NAMES: readonly string[] = [
  ...MOVED_COMMANDS.map((moved) => moved.oldName),
  ...REMOVED_COMMANDS.map((removed) => removed.oldName),
].map((name) => name.slice(1));

// ── Completion samples ─────────────────────────────────────────────

export type CompletionRuleId =
  | "root-includes"
  | "nested-prefix"
  | "replace-before-cursor"
  | "tab-or-click-fills-word-and-space"
  | "escape-keeps-draft"
  | "composition-suspends"
  | "enter-fills-then-runs";

export interface CompletionRule {
  readonly id: CompletionRuleId;
  readonly rule: string;
  readonly source: string;
}

export const COMPLETION_RULES: readonly CompletionRule[] = [
  {
    id: "root-includes",
    rule: "The command-name level keeps a candidate when the typed word appears anywhere in the name, case-insensitively.",
    source: "command-completion.ts:213-238",
  },
  {
    id: "nested-prefix",
    rule: "Every level after the command name keeps a candidate only when its name starts with the typed word.",
    source: "command-completion.ts:292-298",
  },
  {
    id: "replace-before-cursor",
    rule: "Accepting a candidate replaces only the partial word before the cursor and leaves the text after it untouched.",
    source: "command-completion.ts:315-323",
  },
  {
    id: "tab-or-click-fills-word-and-space",
    rule: "Tab and a row click fill the candidate word plus the separating space that opens the next level.",
    source: "SlashCommandAutocomplete.tsx:310-317,396-401",
  },
  {
    id: "escape-keeps-draft",
    rule: "Esc closes the candidate list and keeps the draft; the next edit reopens it.",
    source: "SlashCommandAutocomplete.tsx:293-299",
  },
  {
    id: "composition-suspends",
    rule: "While an IME composition is open, candidate keys and submit stand down and resume when it ends.",
    source: "composer IME guard; the terminal has no composition path",
  },
  {
    id: "enter-fills-then-runs",
    rule: "Enter fills the highlighted word when it is incomplete, and submits only when the word is already typed.",
    source: "SlashCommandAutocomplete.tsx:331-340",
  },
];

export interface RootMatchCase {
  readonly id: string;
  readonly query: string;
  readonly expected: readonly string[];
}

/** Root matching uses substring; expected values are in frozen root order. */
export const ROOT_MATCH_CASES: readonly RootMatchCase[] = [
  { id: "root-mid-word", query: "rea", expected: ["/dream"] },
  { id: "root-includes-any-position", query: "ea", expected: ["/dream", "/search", "/clear"] },
  {
    id: "root-includes-vs-prefix",
    query: "re",
    expected: ["/dream", "/reflect", "/reload", "/recompile", "/resume", "/recall"],
  },
];

export interface NestedMatchCase {
  readonly id: string;
  readonly hub: string;
  readonly query: string;
  readonly expected: readonly string[];
}

/** Deeper levels match by prefix, so a mid-word hit at a root would be a miss here. */
export const NESTED_MATCH_CASES: readonly NestedMatchCase[] = [
  { id: "nested-prefix-hit", hub: "/config", query: "con", expected: ["connect", "console-font"] },
  { id: "nested-prefix-rejects-mid-word", hub: "/config", query: "ea", expected: [] },
];

export interface ReplaceCase {
  readonly id: string;
  readonly input: string;
  readonly replaceStart: number;
  readonly replaceEnd: number;
  readonly value: string;
  readonly applied: string;
  readonly filled: string;
  readonly alreadyTyped: boolean;
  readonly enter: "fill" | "submit";
}

export const REPLACE_CASES: readonly ReplaceCase[] = [
  {
    id: "replace-keeps-tail-after-space",
    input: "/agent pi old name",
    replaceStart: 7,
    replaceEnd: 9,
    value: "pin",
    applied: "/agent pin old name",
    filled: "/agent pin old name",
    alreadyTyped: false,
    enter: "fill",
  },
  {
    id: "fill-adds-separator-inside-word",
    input: "/agent piold",
    replaceStart: 7,
    replaceEnd: 9,
    value: "pin",
    applied: "/agent pinold",
    filled: "/agent pin old",
    alreadyTyped: false,
    enter: "fill",
  },
  {
    id: "complete-word-submits-without-change",
    input: "/agent pin",
    replaceStart: 7,
    replaceEnd: 10,
    value: "pin",
    applied: "/agent pin",
    filled: "/agent pin ",
    alreadyTyped: true,
    enter: "submit",
  },
  {
    id: "free-text-tail-stays",
    input: "/context limit 200k and more",
    replaceStart: 15,
    replaceEnd: 19,
    value: "200k",
    applied: "/context limit 200k and more",
    filled: "/context limit 200k and more",
    alreadyTyped: true,
    enter: "submit",
  },
];

export interface DismissCase {
  readonly id: string;
  readonly draft: string;
  readonly dismissed: string;
}

export const DISMISS_CASES: readonly DismissCase[] = [
  { id: "dismiss-keeps-draft", draft: "/agent pi", dismissed: "/agent pi" },
];

export interface CompositionCase {
  readonly id: string;
  readonly composing: boolean;
  readonly keysActive: boolean;
}

export const COMPOSITION_CASES: readonly CompositionCase[] = [
  { id: "composition-suspends-keys", composing: true, keysActive: false },
  { id: "composition-end-resumes", composing: false, keysActive: true },
];

/** Root candidates: substring match against the name without its slash. */
export function rootCandidates(query: string, names: readonly string[]): readonly string[] {
  const needle = query.toLowerCase();
  return names.filter((name) => name.slice(1).toLowerCase().includes(needle));
}

/** Deeper candidates: prefix match against the declared word. */
export function nestedCandidates(query: string, names: readonly string[]): readonly string[] {
  const prefix = query.toLowerCase();
  return names.filter((name) => name.toLowerCase().startsWith(prefix));
}

/** The text an accepted candidate produces, without adding a separator. */
export function applyCompletion(
  input: string,
  replaceStart: number,
  replaceEnd: number,
  value: string,
): string {
  return `${input.slice(0, replaceStart)}${value}${input.slice(replaceEnd)}`;
}

/** Tab and click fill: the word plus one separating space when the tail lacks it. */
export function fillCompletion(
  input: string,
  replaceStart: number,
  replaceEnd: number,
  value: string,
): string {
  const tail = input.slice(replaceEnd);
  const separator = /^\s/.test(tail) ? "" : " ";
  return `${input.slice(0, replaceStart)}${value}${separator}${tail}`;
}

/** Whether accepting the candidate would leave the draft exactly as typed. */
export function isAlreadyTyped(
  input: string,
  replaceStart: number,
  replaceEnd: number,
  value: string,
): boolean {
  return applyCompletion(input, replaceStart, replaceEnd, value) === input;
}

/** Enter fills while the word is incomplete, and submits once it is complete. */
export function enterAction(
  input: string,
  replaceStart: number,
  replaceEnd: number,
  value: string,
): "fill" | "submit" {
  return isAlreadyTyped(input, replaceStart, replaceEnd, value) ? "submit" : "fill";
}

/** Esc closes the list; the draft is returned unchanged. */
export function dismissCompletion(draft: string): string {
  return draft;
}

/** Candidate keys and submit are suspended while an IME composition is open. */
export function completionKeysActive(isComposing: boolean): boolean {
  return !isComposing;
}
