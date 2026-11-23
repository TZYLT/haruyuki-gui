/**
 * The permission mode a shell starts an engine runtime in.
 *
 * Why this exists at all
 *   The engine's own default is `unrestricted`: it decides everything itself and
 *   never asks. A shell that omits the field therefore never sees an approval,
 *   which means an approval surface has nothing to draw no matter how correct it
 *   is. That is not a bug in the surface; it is a missing decision at the one
 *   place that decides what the engine is allowed to do without asking.
 *
 * Why one constant and not a setting
 *   A mode is a promise about what the product will let an agent do to a machine.
 *   Offering it as a preference before there is any surface explaining what each
 *   mode costs would be a control whose consequences the reader cannot see. The
 *   list is short and the choice is made once, here, where it can be reviewed.
 *
 * What the modes mean, in the engine's own terms
 *   - `unrestricted` decides everything and asks nothing. The shell cannot show
 *     an approval because none is ever sent.
 *   - `standard` allows the read-only tools it recognises and asks about
 *     everything else. A command that changes something asks.
 *   - `acceptEdits` is `standard` plus file edits without asking.
 *   - `strict` asks about everything, including reads.
 *
 * Why `standard`
 *   It is the only mode in which "the engine asked" is a fact the reader can act
 *   on without being interrupted by questions about looking at a file. Reading is
 *   what an agent does constantly; writing is what deserves a decision.
 *
 * Measured, not assumed: with `standard` a read-only shell command is allowed
 * without asking (the engine attributes that to its own read-only auto-allow),
 * while a command that writes asks. A demonstration that expects an approval must
 * therefore not use a read-only command, or it will wait forever for a prompt the
 * engine correctly decided not to send.
 */

/** The permission modes the engine accepts, as the wire spells them. */
export type PermissionMode = "standard" | "acceptEdits" | "unrestricted" | "strict";

/**
 * The mode every shell starts a runtime in.
 *
 * Changing this changes what an agent may do to the machine without asking, so it
 * is a product decision rather than a tuning knob.
 */
export const DEFAULT_PERMISSION_MODE: PermissionMode = "standard";

/**
 * The field name the runtime-start command reads the mode from.
 *
 * It is a top-level field of that command, beside the scope ids, and **not** part
 * of `body`: `body` is the engine's domain payload, while the mode is a property
 * of the runtime scope being started. Sent in the wrong place it is silently
 * ignored, which would look exactly like `unrestricted` - nothing asks, and
 * nothing says why.
 */
export const PERMISSION_MODE_FIELD = "mode";

/**
 * Refuse a mode the engine would reject, before a runtime start depends on it.
 *
 * The type already says which four strings are legal; this exists for the values
 * that arrive as plain strings - a stored preference, a test fixture, a future
 * setting - where the type is not doing the checking.
 *
 * @param value anything claiming to be a permission mode
 * @returns the value, when it is one of the four the engine accepts
 */
export function asPermissionMode(value: unknown): PermissionMode | null {
  switch (value) {
    case "standard":
    case "acceptEdits":
    case "unrestricted":
    case "strict":
      return value;
    default:
      return null;
  }
}
