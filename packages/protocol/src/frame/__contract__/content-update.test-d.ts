/**
 * The live-content frame body as a compile-time tripwire.
 *
 * Same contract as the page contract's snapshot: this file has no runtime test
 * and is not collected by the test runner. It is read by `tsc`, and its only job
 * is to fail the build when the frame's *shape* changes. Adding, removing or
 * renaming a field makes `Equal` resolve to `false`, and `Expect<false>` is a
 * compile error -- which is the difference between a signed surface and a
 * checklist nobody reads.
 *
 * To see it fail: delete `complete` from `ContentUpdateBody` and run the package
 * typecheck; restore it and the typecheck is green again.
 */

import type { Block } from "../../content/types.js";
import type { ContentUpdateBody } from "../content-update.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** Every field the frame body carries, spelled out in one place. */
type BodyKeys = "complete" | "conversationId" | "correction" | "messageId" | "removes" | "upserts";

type BodyExact = Expect<Equal<keyof ContentUpdateBody, BodyKeys>>;

/** `upserts` is a list of blocks, and `removes` is a list of ids: both are read-only. */
type UpsertsReadonly = Expect<Equal<ContentUpdateBody["upserts"], readonly Block[]>>;

type RemovesReadonly = Expect<Equal<ContentUpdateBody["removes"], readonly string[]>>;

/** `complete` is a boolean, not a three-state. */
type CompleteBoolean = Expect<Equal<ContentUpdateBody["complete"], boolean>>;

/**
 * `correction` is optional, and the only value it can hold is `true`.
 *
 * Read through `NonNullable` rather than compared with `true | undefined`: this
 * package builds under `exactOptionalPropertyTypes`, where an optional member's
 * read type carries the absence explicitly, so the plain comparison would be
 * asserting a spelling rather than the property that matters -- that a body which
 * does not correct anything simply has no key.
 */
type CorrectionOnlyTrue = Expect<Equal<NonNullable<ContentUpdateBody["correction"]>, true>>;

export type ContentUpdateTripwire =
  BodyExact | UpsertsReadonly | RemovesReadonly | CompleteBoolean | CorrectionOnlyTrue;
