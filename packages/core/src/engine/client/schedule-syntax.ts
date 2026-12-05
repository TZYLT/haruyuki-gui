/**
 * The one grammar for `/schedule add` flags.
 *
 * ## Why this module exists
 *
 * The flag table, the required groups and the validation live once. A page that
 * draws the command options, a wizard that fills a missing flag, and the action
 * layer that builds the create request all read this module; adding a flag in one
 * place and forgetting the others is the drift this module exists to prevent. The
 * command catalog is generated from the list exported here rather than retyped.
 *
 * ## Where the pieces are
 *
 * This entry re-exports two layers, so a caller keeps importing one path:
 *
 * - `schedule-syntax-grammar.ts` - the vocabulary, structured error codes, the
 *   draft shape, and the value validators (cron dialect, IANA zones via `Intl`,
 *   interval conversion, `--at` instants).
 * - `schedule-syntax-parse.ts` - the tokenizer and `parseScheduleAdd`.
 *
 * ## What "pure" means here
 *
 * `parseScheduleAdd` reads no clock, writes nothing and registers nothing. The
 * one time-dependent form (`--at "in 45m"`) takes the current instant as an
 * input, so a caller can test it with a fixed clock. An invalid line returns a
 * structured error and has no other effect.
 *
 * ## The grammar, in the engine's own terms
 *
 * The whole line is the text after `add`. Flags may appear in any order, values
 * may be quoted, and a text value keeps consuming words until the next
 * flag-shaped token. A token that is exactly `--` is literal text, not a flag:
 * free text such as `--prompt use -- here` keeps it verbatim. A misspelled flag
 * (`--cronn`) is still rejected by name, because it is flag-shaped and unknown.
 *
 * Required flags mirror the engine's one-step form: when (`--cron`/`--every`/
 * `--at`), payload (`--prompt`/`--command`), `--target`, `--permission` and
 * `--catch-up`/`--no-catch-up`; a `--target new` additionally needs
 * `--visible`/`--hidden`. A missing group is reported as a whole, so a wizard can
 * ask for every missing answer at once.
 *
 * The `--at` forms are deliberately narrower than the command line engine's: an
 * explicit RFC 3339 instant or `in <n>m|h`. A bare clock time is refused
 * (`at-needs-zone`) rather than silently interpreted in whichever process zone
 * happens to be current. That refusal is the same rule the timezone validator
 * follows: no silent fallback.
 */

/** The module's own name, for logs and for the barrel-ownership gate. */
export const SCHEDULE_SYNTAX_MODULE_NAME = "@haruyuki/core/engine/client/schedule-syntax" as const;

/* Grammar: vocabulary, error/result types and value validation. */
export {
  SCHEDULE_ADD_FLAG_NAMES,
  SCHEDULE_ADD_REQUIRED_FLAGS,
  SCHEDULE_ADD_VISIBILITY_FLAGS,
  isValidCronExpression,
  isValidScheduleTimeZone,
} from "./schedule-syntax-grammar.js";
export type {
  ScheduleAddDraft,
  ScheduleAddParseOptions,
  ScheduleAddParseResult,
  ScheduleAddSchedule,
  ScheduleSyntaxError,
  ScheduleSyntaxErrorCode,
} from "./schedule-syntax-grammar.js";

/* Scanner: tokenize, scan and validate one add line. */
export { parseScheduleAdd } from "./schedule-syntax-parse.js";
