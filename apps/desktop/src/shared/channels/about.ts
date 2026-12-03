/**
 * The about window's channels.
 *
 * The update check and the two read-only routes the window draws with. They are
 * declared here so the allowlist has one spelling of each to carry.
 */

/**
 * The about window's three channels: check for an update, read the read-only
 * facts, open one of the three legal documents shipped in the package.
 *
 * Named here, next to the rest, because the allowlist below is the one list the
 * preload compares against. `update.check` has a registrar already; the two
 * `about.*` names are allowed ahead of their handlers so the allowlist is
 * written once rather than twice. An allowed name with no handler is a rejected
 * `invoke`, which is loud -- unlike a name missing from this list, which is
 * indistinguishable from a channel nobody answers.
 */
export const UPDATE_CHECK_CHANNEL = "bridge:control.update.check" as const;
export const ABOUT_INFO_CHANNEL = "bridge:control.about.info" as const;
export const ABOUT_OPEN_CHANNEL = "bridge:control.about.open" as const;
export const ABOUT_REVEAL_CHANNEL = "bridge:control.about.reveal" as const;
