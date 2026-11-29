/**
 * What a reload reply means, decided once for both sides of the panel channel.
 *
 * Why this is shared
 *   The document that pressed reload correlates its own reply, and the extension
 *   host mirrors the same attempt to every other document showing the binding.
 *   Both used to decide separately, and they disagreed: the host called every
 *   failure a refusal while the page called a timeout unknown. A reader looking
 *   at two documents of one conversation could see a refusal in one and an
 *   unknown in the other for the same command. One table, one answer.
 *
 * Why the mapping is not "failure means refused"
 *   A command that was written and then lost its link may have run. Reporting it
 *   as refused claims an effect did not happen, which is the one claim a reader
 *   would act on -- retrying a reload that already replaced the conversation is
 *   the example this action exists for. So the transport-shaped outcomes
 *   (`TIMEOUT`, `MALFORMED_RESPONSE`, `NOT_CONNECTED`) are `unknown`, and only an
 *   answer that proves nothing ran is a refusal.
 *
 * Why type-only imports
 *   The browser bundle uses this module. Importing any runtime value from the
 *   core package would pull Node code into the page; the `CommandReply` import is
 *   erased at build time, so the page only receives the three small functions.
 */

import type { CommandErrorCode, CommandReply } from "@haruyuki/core";

/** The three outcomes a reload action can have, shared by both panes. */
export type ReloadOutcome =
  | { readonly kind: "completed"; readonly output: string | null }
  | { readonly kind: "refused"; readonly reason: string | null }
  | { readonly kind: "unknown" };

/**
 * The failure codes that prove nothing ran.
 *
 * `REJECTED` is the engine's own decision, `UNKNOWN_COMMAND` and
 * `COMMAND_UNKNOWN_CAPABILITY` arrive before any write, `AUTH_FAILED` is refused
 * at the door, and the remaining `COMMAND_*` codes are this shell's own
 * pre-flight refusals. `SEND_FAILED` means the write itself threw: nothing left
 * this process.
 */
const PROVEN_NOT_RUN: ReadonlySet<CommandErrorCode> = new Set<CommandErrorCode>([
  "REJECTED",
  "UNKNOWN_COMMAND",
  "AUTH_FAILED",
  "SEND_FAILED",
  "COMMAND_UNKNOWN_CAPABILITY",
  "COMMAND_CAPABILITY_UNAVAILABLE",
  "COMMAND_SCOPE_REQUIRED",
  "COMMAND_BAD_PAYLOAD",
  "COMMAND_CHANNEL_UNAVAILABLE",
]);

/**
 * Read one reply as a reload outcome.
 *
 * @param reply the command layer's answer, or `null` when no answer arrived in
 *   the caller's budget
 * @returns the outcome both the sender's draft and the host's mirror publish
 */
export function classifyReloadReply(reply: CommandReply | null): ReloadOutcome {
  if (reply === null) return { kind: "unknown" };

  if (reply.ok) {
    if (reply.completion !== "answered") {
      // Written, not answered: the wire accepted the command and the engine never
      // confirmed what it did, which is exactly "unknown".
      return { kind: "unknown" };
    }

    const output = (reply.data as { readonly output?: unknown } | null | undefined)?.["output"];

    return { kind: "completed", output: typeof output === "string" ? output : null };
  }

  if (!PROVEN_NOT_RUN.has(reply.code)) return { kind: "unknown" };

  // The engine's own words first: they are written for the reader. `detail` is
  // this side's diagnostic sentence and is only a fallback.
  const engineText = reply.engineText;
  const reason =
    typeof engineText === "string" && engineText !== "" ? engineText : (reply.detail ?? null);

  return { kind: "refused", reason };
}

/**
 * The reason a refused outcome carries, for a caller that wants one sentence.
 *
 * @param outcome any outcome
 * @returns the refusal's reason, or `null` for the other two arms
 */
export function refusalReasonOf(outcome: ReloadOutcome): string | null {
  return outcome.kind === "refused" ? outcome.reason : null;
}
