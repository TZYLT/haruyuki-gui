/**
 * The subagent entity as a compile-time tripwire.
 *
 * Same contract as the frame body's tripwire: this file has no runtime test and
 * is not collected by the test runner (its name is not `*.test.ts`). It is read
 * by `tsc`, and its only job is to fail the build when the entity's *shape*
 * changes. Adding, removing or renaming a field makes `Equal` resolve to
 * `false`, and `Expect<false>` is a compile error - which is the difference
 * between a signed surface and a checklist nobody reads.
 *
 * The field names are written out as a union literal here, not derived from the
 * entity with `keyof typeof` or `Pick`: a check that reads its expectation from
 * the value under test agrees with itself no matter what that value becomes.
 * This list is the expectation, and the entity has to match it.
 *
 * To see it fail: delete `description` from `SubagentEntity` and run the package
 * typecheck; restore it and the typecheck is green again.
 */

import type { SubagentEntity } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/**
 * Every field the entity publishes, spelled out in one place.
 *
 * Five fields are the run as it was already folded: an id, its parent, its
 * conversation and the two numbers. `type` and `description` are what the engine
 * sends on every snapshot and the fold used to drop. `status` and `error` close
 * the set. None of the nine may go: a page reads all of them, and `subagentId`
 * is what keys the row.
 */
type EntityKeys =
  | "conversationId"
  | "description"
  | "durationMs"
  | "error"
  | "parentAgentId"
  | "status"
  | "subagentId"
  | "totalTokens"
  | "type";

type EntityExact = Expect<Equal<keyof SubagentEntity, EntityKeys>>;

/** The key the row is filed under stays a string, never nullable. */
type SubagentIdShape = Expect<Equal<SubagentEntity["subagentId"], string>>;

/** A parent is optional, so the id is nullable rather than a sentinel string. */
type ParentAgentIdShape = Expect<Equal<SubagentEntity["parentAgentId"], string | null>>;

/** A run that has not been attached to a conversation yet still exists. */
type ConversationIdShape = Expect<Equal<SubagentEntity["conversationId"], string | null>>;

/** The engine's type is a nullable string: absent is a fact, not an empty string. */
type TypeShape = Expect<Equal<SubagentEntity["type"], string | null>>;

/** The engine's description is a nullable string, on the same rule as `type`. */
type DescriptionShape = Expect<Equal<SubagentEntity["description"], string | null>>;

/** The four states survive: an unknown status is dropped at the fold, not widened here. */
type StatusShape = Expect<
  Equal<SubagentEntity["status"], "pending" | "running" | "completed" | "error">
>;

/** The totals are finite numbers, or null when the row carried no readable one. */
type TotalTokensShape = Expect<Equal<SubagentEntity["totalTokens"], number | null>>;

type DurationMsShape = Expect<Equal<SubagentEntity["durationMs"], number | null>>;

/** A failure reason is nullable: a run that did not fail has none. */
type ErrorShape = Expect<Equal<SubagentEntity["error"], string | null>>;

export type SubagentEntityTripwire =
  | EntityExact
  | SubagentIdShape
  | ParentAgentIdShape
  | ConversationIdShape
  | TypeShape
  | DescriptionShape
  | StatusShape
  | TotalTokensShape
  | DurationMsShape
  | ErrorShape;
