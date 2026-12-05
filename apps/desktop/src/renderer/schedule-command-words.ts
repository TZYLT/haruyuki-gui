/**
 * The `/schedule` family's words on the desktop: the line reader and the task
 * resolution every id-or-name word needs.
 *
 * ## Why the reading is separate from the section
 *
 * The command tree owns which paths exist; the section beside this file owns the
 * page transport and the receipts. Between them sits this module: one plan per
 * wired word, one sentence for every refused line, and the resolution rule the
 * engine's own `/schedule` parser applies -- an exact id, then the short id the
 * row prints, then an exact name, with an ambiguous answer refused rather than
 * guessed. None of it needs a bridge, a claim or a render, so it is pinned by
 * tests of its own.
 *
 * ## Why `add` forwards the line rather than re-parsing it
 *
 * The create grammar is the engine client's, and the page's create form already
 * sends the reader's line to it. Re-stating the flags here would be a second
 * grammar that could disagree with the one the engine validates; the line is
 * forwarded with its quoting intact, and the refusal the grammar produces is what
 * the receipt prints.
 *
 * ## Why `--all` is a plan rather than a filter
 *
 * The page's schedule route answers for one verified claim, so this shell cannot
 * widen a listing to every agent. The plan records that the reader asked, and the
 * section refuses with a sentence naming the limit, instead of silently returning
 * one agent's tasks as if that were every agent's.
 */

/** The canonical paths this section wires, in the tree's spellings. */
export const SCHEDULE_COMMAND_PATHS = Object.freeze({
  hub: "schedule",
  list: "schedule list",
  show: "schedule show",
  add: "schedule add",
  run: "schedule run",
  pause: "schedule pause",
  resume: "schedule resume",
  delete: "schedule delete",
  logs: "schedule logs",
} as const);

/** The one word a task-addressed path needs, for the usage line. */
const TASK_REF = "<id|name>";

/** The usage line each path repeats when its window refuses a line. */
export const SCHEDULE_COMMAND_USAGE = Object.freeze({
  [SCHEDULE_COMMAND_PATHS.hub]: "usage: /schedule list|show|add|run|pause|resume|delete|logs",
  [SCHEDULE_COMMAND_PATHS.list]: "usage: /schedule list [--all]",
  [SCHEDULE_COMMAND_PATHS.show]: `usage: /schedule show ${TASK_REF}`,
  [SCHEDULE_COMMAND_PATHS.add]: "usage: /schedule add [--cron <expr> --prompt <text> ...]",
  [SCHEDULE_COMMAND_PATHS.run]: `usage: /schedule run ${TASK_REF}`,
  [SCHEDULE_COMMAND_PATHS.pause]: `usage: /schedule pause ${TASK_REF}`,
  [SCHEDULE_COMMAND_PATHS.resume]: `usage: /schedule resume ${TASK_REF}`,
  [SCHEDULE_COMMAND_PATHS.delete]: `usage: /schedule delete ${TASK_REF}`,
  [SCHEDULE_COMMAND_PATHS.logs]: `usage: /schedule logs ${TASK_REF}`,
} as const);

/** One wired path's plan. */
export type ScheduleCommandPlan =
  | { readonly kind: "hub" }
  | { readonly kind: "list"; readonly allAgents: boolean }
  | { readonly kind: "show"; readonly ref: string }
  | { readonly kind: "add"; readonly line: string }
  | { readonly kind: "run"; readonly ref: string }
  | { readonly kind: "pause"; readonly ref: string }
  | { readonly kind: "resume"; readonly ref: string }
  | { readonly kind: "delete"; readonly ref: string }
  | { readonly kind: "logs"; readonly ref: string };

/** What reading one line came to. */
export type ScheduleCommandReading =
  | { readonly ok: true; readonly plan: ScheduleCommandPlan }
  | { readonly ok: false; readonly reason: string };

/** @param path one canonical path @returns its usage line */
export function scheduleUsageOf(path: string): string {
  const usage = (SCHEDULE_COMMAND_USAGE as Readonly<Record<string, string>>)[path];

  return usage ?? `usage: /${path}`;
}

/** @param raw the arguments a path was given @returns its tokens */
function tokensOf(raw: string): readonly string[] {
  const trimmed = raw.trim();

  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

/**
 * Read one task-addressed line: the whole argument is the task reference.
 *
 * The reference is the rest of the line rather than its first word, because a
 * task's name may contain spaces and a reader who typed that name means it. An
 * id never contains one, so the wider reading accepts both without changing how
 * an id resolves.
 *
 * @param raw everything after the path @param path the path being read
 * @returns the reference, or the usage line the line is refused with
 */
function readTaskRef(
  raw: string,
  path: string,
): { readonly ok: true; readonly ref: string } | { readonly ok: false; readonly reason: string } {
  const ref = raw.trim();

  return ref === ""
    ? { ok: false, reason: scheduleUsageOf(path) }
    : { ok: true, ref: ref.replace(/\s+/gu, " ") };
}

/**
 * Read one wired path's arguments.
 *
 * @param path one canonical path from {@link SCHEDULE_COMMAND_PATHS}
 * @param raw everything the reader typed after the path
 * @returns the plan, or the sentence the line is refused with
 */
export function readScheduleCommandArguments(path: string, raw: string): ScheduleCommandReading {
  const words = tokensOf(raw);

  switch (path) {
    case SCHEDULE_COMMAND_PATHS.hub:
      return words.length === 0
        ? { ok: true, plan: { kind: "hub" } }
        : { ok: false, reason: scheduleUsageOf(path) };
    case SCHEDULE_COMMAND_PATHS.list: {
      const allAgents = words.includes("--all");
      const refused = words.some((word) => word !== "--all");

      return refused || words.length > 1
        ? { ok: false, reason: scheduleUsageOf(path) }
        : { ok: true, plan: { kind: "list", allAgents } };
    }
    case SCHEDULE_COMMAND_PATHS.add: {
      const line = raw.trim();

      if (line === "") {
        return {
          ok: false,
          reason: `${scheduleUsageOf(path)} -- the create grammar needs its flags.`,
        };
      }

      return { ok: true, plan: { kind: "add", line } };
    }
    case SCHEDULE_COMMAND_PATHS.show:
    case SCHEDULE_COMMAND_PATHS.run:
    case SCHEDULE_COMMAND_PATHS.pause:
    case SCHEDULE_COMMAND_PATHS.resume:
    case SCHEDULE_COMMAND_PATHS.delete:
    case SCHEDULE_COMMAND_PATHS.logs: {
      const read = readTaskRef(raw, path);

      if (!read.ok) return read;

      const kind = path.slice("schedule ".length) as
        "show" | "run" | "pause" | "resume" | "delete" | "logs";

      return { ok: true, plan: { kind, ref: read.ref } };
    }
    default:
      return { ok: false, reason: scheduleUsageOf(path) };
  }
}

/* ------------------------------------------------------------------------- */
/* Resolving an id or a name                                                 */
/* ------------------------------------------------------------------------- */

/** The shortest id prefix the engine's own rows print, restated here. */
const SHORT_ID_CHARS = 8;

/** @param id a task id @returns the id the engine's rows print */
export function scheduleShortId(id: string): string {
  return id.length > SHORT_ID_CHARS ? id.slice(0, SHORT_ID_CHARS) : id;
}

/** The one field resolution needs; a page row satisfies it. */
export interface ScheduleTaskRefRow {
  readonly id: string;
  readonly name: string;
}

/** What resolving one reference came to. */
export type ScheduleTaskResolution<T extends ScheduleTaskRefRow> =
  { readonly ok: true; readonly task: T } | { readonly ok: false; readonly reason: string };

/**
 * Resolve one `id|name` reference against the rows the engine listed.
 *
 * The order and the ambiguity sentences are the engine's own `/schedule` parser:
 * an exact id wins; then the eight-character id the rows print; then an exact
 * name, and a name two tasks share is refused with their ids rather than guessed.
 * A reference that matches nothing is a refusal, never a default task.
 *
 * @param tasks the rows the listing returned
 * @param ref what the reader typed
 * @returns the row, or the sentence the reference is refused with
 */
export function resolveScheduleTaskRef<T extends ScheduleTaskRefRow>(
  tasks: readonly T[],
  ref: string,
): ScheduleTaskResolution<T> {
  const byId = tasks.find((task) => task.id === ref);

  if (byId !== undefined) return { ok: true, task: byId };

  const byShortId = tasks.filter((task) => scheduleShortId(task.id) === ref);

  if (byShortId.length === 1) return { ok: true, task: byShortId[0] as T };

  if (byShortId.length > 1) {
    return {
      ok: false,
      reason: `"${ref}" matches ${String(byShortId.length)} tasks; use the full id: ${byShortId
        .map((task) => task.id)
        .join(", ")}`,
    };
  }

  const byName = tasks.filter((task) => task.name === ref);

  if (byName.length === 1) return { ok: true, task: byName[0] as T };

  if (byName.length > 1) {
    return {
      ok: false,
      reason: `"${ref}" matches ${String(
        byName.length,
      )} tasks; use an id: ${byName.map((task) => scheduleShortId(task.id)).join(", ")}`,
    };
  }

  return { ok: false, reason: `Task ${ref} not found` };
}
