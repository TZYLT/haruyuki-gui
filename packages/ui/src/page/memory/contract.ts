/**
 * The memory page's shared primitives: the scope a reading belongs to, and the
 * failure a read or request reports.
 *
 * ## Why these three live in their own module
 *
 * They are the vocabulary every other module of this page speaks -- the state
 * module, the version readers' answers, the lifecycle verbs and the injection --
 * so the obvious place for them is beside the injection. Keeping them there
 * would make the version module import the injection module that imports the
 * version module back: a cycle the ownership gates reject, and one that makes
 * import order decide whether a type exists.
 *
 * This module therefore depends on nothing in this directory. A module that only
 * needs a scope or a failure imports it from here, and the injection re-exports
 * the names so a host that imports them from the page's public surface keeps
 * working.
 */

/**
 * The home, agent and connection one reading belongs to.
 *
 * `generation` is the host's connection generation, bumped on every reconnect.
 * A reconnect keeps the same home and agent, so neither identifier can tell an
 * old answer from a new one; the generation is what does.
 */
export interface MemoryScope {
  /** The home directory the memory folder lives under. */
  readonly homeId: string;
  /** The agent whose memory folder is read; `""` when no agent is selected. */
  readonly agentId: string;
  /** The host's connection generation. */
  readonly generation: number;
}

/**
 * Why a read or a request failed.
 *
 * A closed set, not a free string: the page branches its heading on the kind,
 * and a host that had to invent a kind would be writing copy. `message` carries
 * the engine's own text unchanged -- the page relays it rather than replacing
 * it -- and is `""` when the engine named no reason.
 */
export type MemoryFailureKind =
  "permission-denied" | "not-found" | "unsupported" | "transport" | "scope-mismatch" | "engine";

/** One failed read or refused request, with the engine's sentence kept intact. */
export interface MemoryFailure {
  /** A stable classification the host assigned; the page branches on it. */
  readonly kind: MemoryFailureKind;
  /** The engine's text, or `""` when it named none. */
  readonly message: string;
}
