/**
 * The `status` message the panel accepts, and the one reader that narrows it.
 *
 * Why this is its own module
 *   The bridge file is at the size this repository allows a file, and the status
 *   family is a closed shape with its own narrowing rules: the failure arm, and
 *   the `/clear` proof the host now publishes beside it. Keeping the reader here
 *   lets the bridge switch on the kind and hand the body over, instead of growing
 *   one more branch inside a function that already routes six families.
 *
 * Why the clear proof travels with the status
 *   Whether `/clear` may run the host's create-and-open path is a fact about the
 *   live connection -- the backend word and the engine build -- and neither is
 *   observable from a browser document. The host decides it and publishes the
 *   verdict; this module carries it without interpreting it, because the sentence
 *   a refused reader sees already exists for this command.
 */

import { narrowStatusFailure, type StatusFailure } from "./errors/fault.js";

/** The `status` message this panel accepts from its host. */
export interface StatusMessage {
  readonly kind: "status";
  readonly phase: string;
  /** Why the phase is `failed`. Absent for every other phase. */
  readonly failure?: StatusFailure;
  /**
   * Whether `/clear` may run the host's create-and-open path right now.
   *
   * Absent is "no answer yet", which is not permission: the command stays
   * unavailable until the host publishes a verdict.
   */
  readonly clear?: {
    readonly support: "supported" | "unsupported";
    readonly reason: string | null;
  };
}

/**
 * Read the clear proof, when the host published one.
 *
 * @param value the message's `clear` member, unvalidated
 * @returns the verdict, `undefined` when the member is absent, or `null` when it
 *   is present and unreadable
 */
function narrowClear(value: unknown): StatusMessage["clear"] | undefined | null {
  if (value === undefined) return undefined;
  if (typeof value !== "object" || value === null) return null;

  const record = value as Record<string, unknown>;
  const support = record["support"];
  const reason = record["reason"];

  if (support !== "supported" && support !== "unsupported") return null;
  if (reason !== null && typeof reason !== "string") return null;

  return { support, reason };
}

/**
 * Narrow one `status` message.
 *
 * A phase this build cannot name, a `failed` phase with no readable failure, or a
 * present-but-unreadable clear proof is refused rather than half-applied: the
 * page would otherwise draw a heading with nothing under it, or offer a command
 * whose evidence nobody could read.
 *
 * @param raw the message body, unvalidated
 * @returns the message, or `null` when this build cannot read it
 */
export function readStatusMessage(raw: Record<string, unknown>): StatusMessage | null {
  const phase = raw["phase"];

  if (typeof phase !== "string" || phase.length === 0) return null;

  const failure = narrowStatusFailure(raw["failure"]);

  if (phase === "failed" && failure === undefined) return null;

  const clear = narrowClear(raw["clear"]);

  if (clear === null) return null;

  return {
    kind: "status",
    phase,
    ...(failure === undefined ? {} : { failure }),
    ...(clear === undefined ? {} : { clear }),
  };
}
