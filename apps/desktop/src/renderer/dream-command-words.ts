/**
 * The `/dream` family's words, read into the plans the desktop section runs.
 *
 * ## Why the words are read here
 *
 * The command tree owns which paths exist and which carry a barrier; the section
 * beside this file owns the transport and the receipts. What sits between them is
 * this reading: one plan per wired path, and one sentence for every line the
 * family refuses. Keeping it here means the syntax can be pinned without a bridge,
 * a claim or a React render, and the section never re-splits a line a second time.
 *
 * ## Where the words come from
 *
 * The spellings and the argument windows are the catalogue's declarations:
 * `status`, `run [--budget <tokens>]`, `on`, `off`, `note <text>`,
 * `note remove <id>` and `notes [clear]`. `run` accepts both `--budget N` and
 * `--budget=N`, because the terminal family accepts both and a reader who learned
 * one spelling should not be refused by this shell.
 *
 * ## Why a refusal keeps the line
 *
 * The submit path clears the reader's words only for a completed run, so every
 * sentence here names what the line needs. A note that is too long is refused
 * with its own length and the limit rather than truncated: a shortened note would
 * be a different instruction the reader never wrote.
 */

/**
 * The longest note text this reader forwards, in characters.
 *
 * Restated rather than imported: the page's contract owns this bound, and the
 * renderer may not reach into the page's directory for it. The route checks the
 * same bound again and the engine is the authority, so a drift fails a test here
 * instead of sending a note the queue would refuse.
 */
const DREAM_NOTE_LIMIT_CHARS = 2_000;

/** The canonical paths this section wires, in the tree's spellings. */
export const DREAM_COMMAND_PATHS = Object.freeze({
  status: "dream status",
  run: "dream run",
  on: "dream on",
  off: "dream off",
  note: "dream note",
  noteRemove: "dream note remove",
  notes: "dream notes",
} as const);

/** The usage line each path repeats when its window refuses a line. */
export const DREAM_COMMAND_USAGE = Object.freeze({
  [DREAM_COMMAND_PATHS.status]: "usage: /dream status",
  [DREAM_COMMAND_PATHS.run]: "usage: /dream run [--budget <tokens>]",
  [DREAM_COMMAND_PATHS.on]: "usage: /dream on",
  [DREAM_COMMAND_PATHS.off]: "usage: /dream off",
  [DREAM_COMMAND_PATHS.note]: "usage: /dream note <text>",
  [DREAM_COMMAND_PATHS.noteRemove]: "usage: /dream note remove <id>",
  [DREAM_COMMAND_PATHS.notes]: "usage: /dream notes [clear]",
} as const);

/** One wired path's plan. */
export type DreamCommandPlan =
  | { readonly kind: "status" }
  | { readonly kind: "run"; readonly budgetTokens: number | null }
  | { readonly kind: "enable" }
  | { readonly kind: "disable" }
  | { readonly kind: "notes" }
  | { readonly kind: "notes-clear" }
  | { readonly kind: "note-add"; readonly text: string }
  | { readonly kind: "note-remove"; readonly id: string };

/** What reading one line came to. */
export type DreamCommandReading =
  | { readonly ok: true; readonly plan: DreamCommandPlan }
  | { readonly ok: false; readonly reason: string };

/** @param path one canonical path @returns its usage line */
export function dreamUsageOf(path: string): string {
  const usage = (DREAM_COMMAND_USAGE as Readonly<Record<string, string>>)[path];

  return usage ?? `usage: /${path}`;
}

/** @param raw the arguments a path was given @returns its tokens */
function tokensOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/** @param value a budget token @returns the positive whole number, or `null` */
function budgetOf(value: string): number | null {
  if (!/^\d+$/u.test(value)) return null;

  const parsed = Number.parseInt(value, 10);

  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Read a `/dream run` line's flags.
 *
 * The window is the tree's: a declared flag consumes one value, an undeclared word
 * is a refusal rather than the engine's text, and a repeated flag is refused the
 * way the tree's own argument reader refuses one.
 *
 * @param words the tokens after the path
 * @returns the budget (or `null` for the engine's own), or the reason it refused
 */
function readRunArguments(
  words: readonly string[],
): { readonly ok: true; readonly budgetTokens: number | null } | { readonly ok: false } {
  let budgetTokens: number | null = null;
  let given = false;

  for (let index = 0; index < words.length; index += 1) {
    const word = words[index] ?? "";

    if (word === "--budget") {
      if (given) return { ok: false };
      given = true;

      const value = words[index + 1];
      const parsed = value === undefined ? null : budgetOf(value);

      if (parsed === null) return { ok: false };

      budgetTokens = parsed;
      index += 1;
      continue;
    }

    if (word.startsWith("--budget=")) {
      if (given) return { ok: false };
      given = true;

      const parsed = budgetOf(word.slice("--budget=".length));

      if (parsed === null) return { ok: false };

      budgetTokens = parsed;
      continue;
    }

    return { ok: false };
  }

  return { ok: true, budgetTokens };
}

/**
 * Read one wired path's arguments.
 *
 * The path is the canonical one the tree resolved, so a retired spelling or a
 * migrated word reaches the same plan. A path this section does not wire is
 * answered with the family's usage rather than a plan the runner cannot perform.
 *
 * @param path one canonical path from {@link DREAM_COMMAND_PATHS}
 * @param raw everything the reader typed after the path
 * @returns the plan, or the sentence the line is refused with
 */
export function readDreamCommandArguments(path: string, raw: string): DreamCommandReading {
  const words = tokensOf(raw);
  const usage = dreamUsageOf(path);
  const closed = (plan: DreamCommandPlan): DreamCommandReading =>
    words.length === 0 ? { ok: true, plan } : { ok: false, reason: usage };

  switch (path) {
    case DREAM_COMMAND_PATHS.status:
      return closed({ kind: "status" });
    case DREAM_COMMAND_PATHS.on:
      return closed({ kind: "enable" });
    case DREAM_COMMAND_PATHS.off:
      return closed({ kind: "disable" });
    case DREAM_COMMAND_PATHS.notes: {
      if (words.length === 0) return { ok: true, plan: { kind: "notes" } };
      if (words.length === 1 && words[0] === "clear") {
        return { ok: true, plan: { kind: "notes-clear" } };
      }

      return { ok: false, reason: usage };
    }
    case DREAM_COMMAND_PATHS.run: {
      const read = readRunArguments(words);

      return read.ok
        ? { ok: true, plan: { kind: "run", budgetTokens: read.budgetTokens } }
        : {
            ok: false,
            reason: usage,
          };
    }
    case DREAM_COMMAND_PATHS.note: {
      // `remove` is reserved only in front: a note may mention the word.
      if (words[0] === "remove") {
        const id = words.slice(1).join(" ").trim();

        return id === ""
          ? { ok: false, reason: dreamUsageOf(DREAM_COMMAND_PATHS.noteRemove) }
          : { ok: true, plan: { kind: "note-remove", id } };
      }

      const text = words.join(" ").trim();

      if (text === "") return { ok: false, reason: usage };

      if (text.length > DREAM_NOTE_LIMIT_CHARS) {
        return {
          ok: false,
          reason: `the dream note is ${String(
            text.length,
          )} characters; the limit is ${String(DREAM_NOTE_LIMIT_CHARS)}. Nothing was saved.`,
        };
      }

      return { ok: true, plan: { kind: "note-add", text } };
    }
    case DREAM_COMMAND_PATHS.noteRemove: {
      const id = words.join(" ").trim();

      return id === ""
        ? { ok: false, reason: usage }
        : { ok: true, plan: { kind: "note-remove", id } };
    }
    default:
      return { ok: false, reason: usage };
  }
}
