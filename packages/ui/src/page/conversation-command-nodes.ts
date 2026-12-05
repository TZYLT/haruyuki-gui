/**
 * The shape of one command word, and the two builders every family table uses.
 *
 * What this module is
 *   The node types, the `command` builder and the flat flag list, split out of
 *   the catalogue so a family's words can live in a file of their own without
 *   importing the catalogue back. Nothing here reads a line, runs a word or holds
 *   data: it is the declaration shape plus the two helpers that keep a table a
 *   table.
 *
 * Why the types are not declared beside the tree
 *   `conversation-command-catalog.ts` composes the tables into one tree and
 *   re-exports these names, so a consumer keeps importing from the catalogue.
 *   The family tables import them from here instead, which is what makes the
 *   dependency one-way: family tables -> this module, catalogue -> family tables.
 */

/** Why a declared path cannot run, when the reason is a property of this build. */
export type ConversationCommandBarrier =
  "not-wired" | "shell-only" | "host-native" | "backend-only" | "unproven-backend";

/** What a bare invocation of a node means. */
export type ConversationCommandDefaultAction =
  | { readonly kind: "self" }
  | { readonly kind: "help" }
  | { readonly kind: "subcommand"; readonly path: string };

/**
 * How one declared flag reads the word after it.
 *
 * A `boolean` consumes nothing; every other kind consumes exactly one token and
 * judges it here, so a malformed value is refused at the same edge that names
 * the flag instead of being forwarded for an action to reinterpret.
 */
export type ConversationCommandOptionValue =
  | { readonly kind: "boolean" }
  | { readonly kind: "integer"; readonly minimum?: number; readonly maximum?: number }
  | { readonly kind: "enum"; readonly values: readonly string[] }
  | { readonly kind: "date" }
  | { readonly kind: "text" };

/**
 * One flag a command node declares, with the typed value it consumes.
 *
 * This is the declaration both the menu and the action layer read; the node's
 * plain `options` list is derived from these specs rather than written twice, so
 * a flag cannot be offered by one reader and unknown to the other.
 */
export interface ConversationCommandOptionSpec {
  /** The accepted spelling, leading dashes included. */
  readonly flag: string;
  /** What follows the flag, and how it is judged. */
  readonly value: ConversationCommandOptionValue;
}

/** The positional window of a node that declares typed flags. */
export interface ConversationCommandPositionalSpec {
  /** Words that must be present before the path means anything. */
  readonly required?: number;
  /** Most non-flag words accepted; absent means the rest of the line is text. */
  readonly maximum?: number;
}

/** One word of the command tree. */
export interface ConversationCommandNode {
  /** The canonical word typed at this level, without a slash. */
  readonly segment: string;
  /** One-line description, shown by the menu and by help. */
  readonly detail: string;
  /** Presentation order among siblings; absent sorts last. */
  readonly order?: number;
  /** Syntax hint for the argument window, without the path in front of it. */
  readonly usage?: string;
  /** Enumerated values and flags offered at the argument window. */
  readonly options?: readonly string[];
  /** The typed reading of those flags; absent keeps `options` a plain word set. */
  readonly optionSpecs?: readonly ConversationCommandOptionSpec[];
  /** The positional window those specs are read against. */
  readonly positionals?: ConversationCommandPositionalSpec;
  /** The rest of the line is free text, so no further word is completed. */
  readonly textArg?: boolean;
  /** The fixed words that may follow, in menu order. */
  readonly children?: readonly ConversationCommandNode[];
  /** What a bare invocation means; required for every node with children. */
  readonly defaultAction?: ConversationCommandDefaultAction;
  /** Accepted as input, never offered by a menu, help or a usage line. */
  readonly hidden?: boolean;
  /** Why this node cannot run in this build. */
  readonly barrier?: ConversationCommandBarrier;
  /** The surviving path a hidden compatibility word points at. */
  readonly replacement?: string;
}

/** Build one node, so a family table stays a table. */
export function command(
  segment: string,
  detail: string,
  extra: Omit<ConversationCommandNode, "segment" | "detail"> = {},
): ConversationCommandNode {
  return { segment, detail, ...extra };
}

/** The flat word list a menu offers, derived from the typed declarations. */
export function optionFlags(specs: readonly ConversationCommandOptionSpec[]): readonly string[] {
  return specs.map(({ flag }) => flag);
}
