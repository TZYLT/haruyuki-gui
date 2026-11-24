/**
 * Whether a bind asks the engine to hand back the approvals it is still holding.
 *
 * Why the field exists at all
 *   The engine keeps a turn's pending approval requests while a client is away,
 *   but it does not push them at whatever connection comes next: a bind that does
 *   not ask for them is answered with an empty approval set. A shell that reloaded,
 *   restarted or reconnected therefore drew a turn that was visibly waiting for an
 *   answer and offered nothing to answer with, and no error said why. The engine's
 *   documented way to restore them is this flag on the bind itself.
 *
 * Why it is a constant and not a setting
 *   There is no second sensible value. `false` restores nothing, so a preference
 *   built on it would be a control whose only effect is to leave the reader stuck
 *   on a turn the engine has already stopped on their behalf; and the flag is not a
 *   permission decision - the engine's permission mode decides what may be asked,
 *   not whether an answer already owed to the reader is shown.
 *
 * Why it is exported rather than written in each shell
 *   Two shells bind runtimes through the same call, and the field has one correct
 *   value. Two copies of `true` would be two answers to the same question, and the
 *   one that drifts is the one nobody is looking at.
 */

/**
 * The value both shells send on the runtime-start payload.
 *
 * Read as "ask the engine for the approvals it is still holding": on a fresh
 * runtime there is nothing to restore and the flag is inert, so it is sent on
 * every bind rather than only on the ones a reconnect is suspected of following.
 */
export const RECOVER_APPROVALS_ON_BIND = true as const;
