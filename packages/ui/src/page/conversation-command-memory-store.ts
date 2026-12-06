/**
 * The memory store's two words: `/memory memfs …` and `/memory remote …`.
 *
 * ## Why these two words share one table
 *
 * They are one store seen from two sides — the filesystem-backed memory and the
 * Git remote it can be pushed to — so their words, their refusals and the
 * sentences they answer with are one table rather than two that drift. A shell
 * hands this module the line a reader typed and a receipt from the lifecycle
 * wire, and prints what comes back; it decides nothing about wording itself.
 *
 * ## Why a bare word is a usage answer
 *
 * Both nodes are families of words, not actions: `memfs` with no verb and
 * `remote` with no verb name nothing that could run. The tree hands both to a
 * shell as a command with no arguments, so this module answers the usage line
 * there — a refusal that keeps the reader's line, never a send.
 *
 * ## Why the confirmation sentences come from the memory page
 *
 * A shell that asked its own question would be a second wording beside the page
 * that performs the same five writes. The page's own copy table
 * (`./memory/copy.ts`) is the one place those sentences live, so the question
 * this module builds is the page's title and body, word for word, with the facts
 * the page draws in its confirmation block appended.
 *
 * ## Why "off" is a receipt and never a folder reading
 *
 * After a disable the engine still answers a listing that reports the store as
 * enabled: the kept `.git` directory looks initialized to it. The state this
 * module prints comes from the disable receipt's own facts — what the engine
 * said it kept — and the receipt says so in as many words, so a reader is not
 * told "on" by an operation that just turned the store off.
 *
 * ## What a shell still owns
 *
 * The wire. This module reads the line and words the answer; the desktop renderer
 * sends it through `memory-transport`, the VS Code host through the memory
 * page's own lifecycle link. Neither shell may print an outcome it did not
 * receive: every receipt below is built from a settled answer.
 */

import { createMemoryTranslator } from "./memory/copy.js";
import type { MemoryLifecycleOutcome, MemoryResetPlanView } from "./memory/lifecycle.js";

/** The canonical path of the store-lifecycle word, as the command tree spells it. */
export const MEMORY_MEMFS_COMMAND_PATH = "memory memfs";

/** The canonical path of the remote word, as the command tree spells it. */
export const MEMORY_REMOTE_COMMAND_PATH = "memory remote";

/** Both paths, in the menu order the tree offers them. */
export const MEMORY_STORE_COMMAND_PATHS: readonly string[] = Object.freeze([
  MEMORY_MEMFS_COMMAND_PATH,
  MEMORY_REMOTE_COMMAND_PATH,
]);

/** The four verbs `/memory memfs` accepts, in help order. */
export const MEMORY_MEMFS_WORDS = ["enable", "disable", "sync", "reset"] as const;

/** The four verbs `/memory remote` accepts, in help order. */
export const MEMORY_REMOTE_WORDS = ["set", "unset", "status", "push"] as const;

/** One verb of `/memory memfs`. */
export type MemoryMemfsWord = (typeof MEMORY_MEMFS_WORDS)[number];

/** One verb of `/memory remote`. */
export type MemoryRemoteWord = (typeof MEMORY_REMOTE_WORDS)[number];

/** The line a bare or unreadable `/memory memfs` is answered with. */
export const MEMORY_MEMFS_USAGE = "usage: /memory memfs <enable|disable|sync|reset>";

/** The line a bare or unreadable `/memory remote` is answered with. */
export const MEMORY_REMOTE_USAGE = "usage: /memory remote <set <url>|unset|status|push>";

/** The sentence `/memory remote unset` and `push` answer when nothing is stored. */
export const MEMORY_REMOTE_NOT_STORED =
  "no memory remote is stored for this agent, so nothing was sent. Store one with /memory remote set <url>.";

/**
 * One store action a reader's line asked for.
 *
 * The verbs are the page's own lifecycle operations, so a shell can delegate by
 * this tag rather than re-reading the words.
 */
export type MemoryStorePlan =
  | { readonly kind: "enable" }
  | { readonly kind: "disable" }
  | { readonly kind: "sync" }
  | { readonly kind: "reset" }
  | { readonly kind: "remote-set"; readonly url: string }
  | { readonly kind: "remote-unset" }
  | { readonly kind: "remote-status" }
  | { readonly kind: "remote-push" };

/** What one line meant, or the sentence it is refused with. */
export type MemoryStoreCommandReading =
  | { readonly ok: true; readonly plan: MemoryStorePlan }
  | { readonly ok: false; readonly reason: string };

/**
 * Split one line's arguments into words.
 *
 * @param raw everything the reader typed after the path
 * @returns the non-empty words, in the order typed
 */
function tokensOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/**
 * Whether a typed verb belongs to the store-lifecycle word.
 *
 * @param word the token to test
 * @returns whether it is one of the four verbs
 */
export function isMemoryMemfsWord(word: string): word is MemoryMemfsWord {
  return (MEMORY_MEMFS_WORDS as readonly string[]).includes(word);
}

/**
 * Whether a typed verb belongs to the remote word.
 *
 * @param word the token to test
 * @returns whether it is one of the four verbs
 */
export function isMemoryRemoteWord(word: string): word is MemoryRemoteWord {
  return (MEMORY_REMOTE_WORDS as readonly string[]).includes(word);
}

/**
 * The reading for one bare word, which names no action.
 *
 * @param path either canonical path
 * @returns the refusal carrying that word's usage line
 */
function usageOf(path: string): MemoryStoreCommandReading {
  return {
    ok: false,
    reason: path === MEMORY_REMOTE_COMMAND_PATH ? MEMORY_REMOTE_USAGE : MEMORY_MEMFS_USAGE,
  };
}

/**
 * Read the sentence an unknown verb is refused with.
 *
 * @param path the word the verb followed
 * @param word the verb nobody declared
 * @returns the refusal naming the accepted verbs
 */
function unknownWord(path: string, word: string): MemoryStoreCommandReading {
  const usage = path === MEMORY_REMOTE_COMMAND_PATH ? MEMORY_REMOTE_USAGE : MEMORY_MEMFS_USAGE;

  return { ok: false, reason: `unknown ${path} action: ${word}. ${usage}` };
}

/**
 * Read one `/memory memfs` or `/memory remote` line.
 *
 * The two words are closed windows: a verb outside the four is refused by name,
 * and a verb that takes no argument refuses one it was given. `remote set` is the
 * only verb that carries text, and it carries exactly one URL — a second token
 * is refused rather than joined, because a joined URL is not the one the reader
 * named.
 *
 * @param path either canonical path from {@link MEMORY_STORE_COMMAND_PATHS}
 * @param raw everything the reader typed after the path
 * @returns the plan, or the sentence the line is refused with
 */
export function readMemoryStoreCommandArguments(
  path: string,
  raw: string,
): MemoryStoreCommandReading {
  const words = tokensOf(raw);

  if (path !== MEMORY_MEMFS_COMMAND_PATH && path !== MEMORY_REMOTE_COMMAND_PATH) {
    return { ok: false, reason: `this word is not one of the memory store's two paths: ${path}.` };
  }

  const [first] = words;

  // A bare family word names no verb, and a family word with several tokens has
  // not named one either: both are answered with the line, not with a guess.
  if (first === undefined || words.length > 2) return usageOf(path);

  if (path === MEMORY_MEMFS_COMMAND_PATH) {
    if (words.length > 1) return usageOf(path);
    if (!isMemoryMemfsWord(first)) return unknownWord(path, first);

    return { ok: true, plan: { kind: first } };
  }

  if (!isMemoryRemoteWord(first)) return unknownWord(path, first);

  if (first === "set") {
    const url = words[1];

    return url === undefined ? usageOf(path) : { ok: true, plan: { kind: "remote-set", url } };
  }

  if (words.length > 1) return usageOf(path);

  switch (first) {
    case "unset":
      return { ok: true, plan: { kind: "remote-unset" } };
    case "status":
      return { ok: true, plan: { kind: "remote-status" } };
    case "push":
      return { ok: true, plan: { kind: "remote-push" } };
  }
}

/**
 * The label one plan is printed under.
 *
 * @param plan one planned action
 * @returns the canonical path with its verb, as a receipt names it
 */
export function memoryStoreCommandLabel(plan: MemoryStorePlan): string {
  switch (plan.kind) {
    case "remote-set":
    case "remote-unset":
    case "remote-status":
    case "remote-push":
      return `${MEMORY_REMOTE_COMMAND_PATH} ${plan.kind.slice("remote-".length)}`;
    default:
      return `${MEMORY_MEMFS_COMMAND_PATH} ${plan.kind}`;
  }
}

/** The five verbs the memory page asks its own confirmation for. */
export const MEMORY_STORE_CONFIRMED_KINDS = [
  "disable",
  "reset",
  "remote-set",
  "remote-unset",
  "remote-push",
] as const;

/**
 * Whether a plan is one the page would ask its confirmation for.
 *
 * The set is the page's own armed set: enabling, validating and reading the
 * remote are done from a control a reader pressed; these five change or replace
 * something, so they ask first. The shells ask in their own chrome; the words
 * that ask are decided here so both ask for exactly the same ones.
 *
 * @param plan one planned action
 * @returns whether it needs the reader's confirmation before anything is sent
 */
export function memoryStorePlanNeedsConfirmation(plan: MemoryStorePlan): boolean {
  return (MEMORY_STORE_CONFIRMED_KINDS as readonly string[]).includes(plan.kind);
}

/** What a confirmation needs to name, beyond the verb. */
export interface MemoryStoreConfirmationFacts {
  /** The URL a `remote set` would store. */
  readonly url?: string | null;
  /** What a reset would replace, read before the question. */
  readonly resetPlan?: MemoryResetPlanView | null;
}

/**
 * The question a five-verb confirmation asks, in the page's own words.
 *
 * The title and the body are the page's copy keys, so a reader who has seen the
 * page recognises the question; the facts below them are the rows the page draws
 * in its confirmation block. A `remote unset` or `push` question names the
 * stored target, which the caller reads first — a question that hides which
 * remote it would push to is not the question the page asks.
 *
 * @param plan one planned action from {@link MEMORY_STORE_CONFIRMED_KINDS}
 * @param facts the URL or the plan the question has to name
 * @returns the question, one paragraph per block
 */
export function memoryStoreConfirmationOf(
  plan: MemoryStorePlan,
  facts: MemoryStoreConfirmationFacts = {},
): string {
  const t = createMemoryTranslator();
  const target = facts.url ?? null;

  switch (plan.kind) {
    case "disable":
      return [
        t("page.memory.lifecycleConfirmDisableTitle"),
        t("page.memory.lifecycleConfirmDisableBody"),
      ].join("\n\n");
    case "reset": {
      const view = facts.resetPlan ?? null;
      const rows: string[] = [];

      if (view !== null) {
        rows.push(
          `${t("page.memory.lifecyclePlanAgent")}: ${view.agentId}`,
          `${t("page.memory.lifecyclePlanFiles")}: ${
            view.files === null ? t("page.memory.lifecycleNotReported") : String(view.files)
          }`,
          `${t("page.memory.lifecyclePlanRepo")}: ${
            view.repoPresent
              ? t("page.memory.lifecyclePlanRepoPresent")
              : t("page.memory.lifecyclePlanRepoAbsent")
          }`,
          `${t("page.memory.lifecyclePlanBackupRoot")}: ${view.backupRoot}`,
        );
      }

      return [
        t("page.memory.lifecycleConfirmResetTitle"),
        t("page.memory.lifecycleConfirmResetBody"),
        ...(rows.length === 0 ? [] : [rows.join("\n")]),
      ].join("\n\n");
    }
    case "remote-set":
      return [
        t("page.memory.lifecycleConfirmRemoteSetTitle"),
        t("page.memory.lifecycleConfirmRemoteSetBody"),
        `${t("page.memory.lifecycleRemoteTarget")}: ${target ?? t("page.memory.lifecycleRemoteNone")}`,
      ].join("\n\n");
    case "remote-unset":
      return [
        t("page.memory.lifecycleConfirmRemoteUnsetTitle"),
        t("page.memory.lifecycleConfirmRemoteUnsetBody"),
        `${t("page.memory.lifecycleRemoteTarget")}: ${target ?? t("page.memory.lifecycleRemoteNone")}`,
      ].join("\n\n");
    case "remote-push":
      return [
        t("page.memory.lifecycleConfirmRemotePushTitle"),
        t("page.memory.lifecycleConfirmRemotePushBody"),
        `${t("page.memory.lifecycleRemoteTarget")}: ${target ?? t("page.memory.lifecycleRemoteNone")}`,
      ].join("\n\n");
    default:
      // The five confirmed verbs are the arms above; a read never reaches here.
      return memoryStoreCommandLabel(plan);
  }
}

/**
 * The receipt for a confirmation the reader dismissed.
 *
 * @param plan the action that was not sent
 * @param scope the agent and conversation the action would have acted on
 * @returns the sentence saying nothing was sent
 */
export function memoryStoreDeclinedReceipt(plan: MemoryStorePlan, scope: string): string {
  return `nothing was sent: the confirmation for ${memoryStoreCommandLabel(
    plan,
  )} on ${scope} was dismissed.`;
}

/**
 * Indent one block of engine text under a label.
 *
 * @param lines the label line, then the engine's own lines
 * @returns the block, one indented line per line of text
 */
function blockOf(lines: readonly string[]): string {
  return lines.map((line) => `  ${line}`).join("\n");
}

/**
 * The receipt for one settled lifecycle answer.
 *
 * Every fact below is read from the answer — never from a listing, a settings
 * read or a file on disk — so a reader is told what the engine reported and
 * nothing this shell guessed. A reset prints the copy the host verified and, when
 * the engine named one, its own backup path; a push prints the engine's answer
 * and its own output.
 *
 * @param plan the action the receipt answers
 * @param outcome the settled facts the wire reported
 * @param scope the agent and conversation the action ran on
 * @returns the receipt text
 */
export function memoryStoreReceipt(
  plan: MemoryStorePlan,
  outcome: MemoryLifecycleOutcome,
  scope: string,
): string {
  const label = memoryStoreCommandLabel(plan);
  const head = `${label} for ${scope}`;

  switch (outcome.kind) {
    case "enabled":
      return blockOf([
        `${head}: the engine enabled the memory store.`,
        `memory directory: ${outcome.memoryDirectory ?? "not reported"}`,
      ]);
    case "disabled":
      return blockOf([
        `${head}: the memory store is off, as this disable answer reported.`,
        `files kept: ${String(outcome.filesKept)}`,
        `git history kept: ${outcome.gitHistoryKept ? "kept" : "not kept"}`,
        `commits kept: ${outcome.commitsKept === null ? "not reported" : String(outcome.commitsKept)}`,
        ...outcome.unavailable.map((entry) => `stops: ${entry.feature} (${entry.reason})`),
        "a folder listing can still report the kept repository as initialized; that reading is not used to decide this state.",
      ]);
    case "synced":
      return blockOf([
        `${head}: the repository was checked; this is its position.`,
        `repository: ${outcome.repoPresent ? "present" : "not present"}`,
        `initialized: ${outcome.initialized ? "yes" : "no"}`,
        `head: ${outcome.head ?? "none"}`,
        `branch: ${outcome.branch ?? "none"}`,
        `uncommitted files: ${String(outcome.dirtyFiles)}`,
        `commits: ${String(outcome.commits)}`,
        ...outcome.problems.map((problem) => `problem: ${problem}`),
      ]);
    case "reset":
      return blockOf([
        `${head}: the store was replaced after the backup was read back.`,
        `backup: ${outcome.backupPath ?? "not reported"}`,
        ...(outcome.engineBackupPath === null
          ? []
          : [`engine backup: ${outcome.engineBackupPath}`]),
        `files copied: ${String(outcome.filesCopied)}`,
        `files replaced: ${String(outcome.filesRemoved)}`,
        `initialized: ${outcome.initialized ? "yes" : "no"}`,
      ]);
    case "remote":
      return blockOf([
        `${head}: the remote state was read from the engine.`,
        `remote: ${outcome.url ?? "none stored"}`,
        `repository: ${outcome.repoPresent ? "present" : "not present"}`,
        ...(outcome.pushLog === ""
          ? []
          : ["push log:", ...outcome.pushLog.split("\n").map((line) => `  ${line}`)]),
      ]);
    case "remote-set":
      return blockOf([
        `${head}: the engine stored the remote; nothing was pushed.`,
        `remote: ${outcome.url ?? "not reported"}`,
      ]);
    case "remote-unset":
      return blockOf([
        `${head}: ${
          outcome.cleared ? "the stored remote was cleared." : "no stored remote was cleared."
        }`,
        `previous remote: ${outcome.previousUrl ?? "none stored"}`,
      ]);
    case "remote-push":
      return blockOf([
        `${head}: the engine's push answer is below.`,
        `result: ${outcome.ok ? "the push was accepted" : "the push ran and the remote rejected it"}`,
        `branch: ${outcome.branch ?? "not reported"}`,
        `remote: ${outcome.url ?? "not reported"}`,
        "output:",
        ...outcome.output.split("\n").map((line) => `  ${line}`),
      ]);
    default:
      // The page's outcome union cannot reach here; keeping the sentence honest
      // costs one arm and never prints a fact this module did not read.
      return `${head}: the engine answered with something this build cannot read.`;
  }
}
