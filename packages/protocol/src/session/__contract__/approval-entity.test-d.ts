/**
 * The approval entity as a compile-time tripwire.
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
 * To see it fail: delete `toolCallId` from `ApprovalEntity` and run the package
 * typecheck; restore it and the typecheck is green again.
 */

import type { ApprovalEntity, ApprovalSuggestion } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/**
 * Every field the entity publishes, spelled out in one place.
 *
 * Seven fields are the entity as it stood before the approval bar needed the
 * engine's own options; the last three are what the engine sends and the entity
 * used to drop. None of the seven may go: callers read all of them, and
 * `requestId` is what deduplicates an arrival across three paths.
 */
type EntityKeys =
  | "agentId"
  | "blockedPath"
  | "conversationId"
  | "input"
  | "requestedAt"
  | "requestId"
  | "state"
  | "suggestions"
  | "toolCallId"
  | "toolName";

type EntityExact = Expect<Equal<keyof ApprovalEntity, EntityKeys>>;

/** The tool call the request belongs to: a nullable id, never a sentinel string. */
type ToolCallIdShape = Expect<Equal<ApprovalEntity["toolCallId"], string | null>>;

/** The engine's options are always a list when read, never `null` and never absent. */
type SuggestionsShape = Expect<Equal<ApprovalEntity["suggestions"], readonly ApprovalSuggestion[]>>;

/** Not `readonly ApprovalSuggestion[] | null`: "no options" is an empty list. */
type SuggestionsNeverNull = Expect<
  Equal<Exclude<ApprovalEntity["suggestions"], readonly ApprovalSuggestion[]>, never>
>;

/** The blocked path is a nullable string, whatever the common case is. */
type BlockedPathShape = Expect<Equal<ApprovalEntity["blockedPath"], string | null>>;

/** One option is exactly two strings: the value to send back and the engine's wording. */
type SuggestionKeys = Expect<Equal<keyof ApprovalSuggestion, "id" | "text">>;

type SuggestionId = Expect<Equal<ApprovalSuggestion["id"], string>>;

type SuggestionText = Expect<Equal<ApprovalSuggestion["text"], string>>;

/** The three states survive: an entity still outlives its wait. */
type StateShape = Expect<Equal<ApprovalEntity["state"], "pending" | "decided" | "expired">>;

/** Tool arguments stay an open record, not a widened `unknown`. */
type InputShape = Expect<Equal<ApprovalEntity["input"], Readonly<Record<string, unknown>>>>;

/** The arrival stamp stays a finite number, or null when no arrival stated one. */
type RequestedAtShape = Expect<Equal<ApprovalEntity["requestedAt"], number | null>>;

export type ApprovalEntityTripwire =
  | EntityExact
  | ToolCallIdShape
  | SuggestionsShape
  | SuggestionsNeverNull
  | BlockedPathShape
  | SuggestionKeys
  | SuggestionId
  | SuggestionText
  | StateShape
  | InputShape
  | RequestedAtShape;
