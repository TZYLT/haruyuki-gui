/**
 * The page contract as a compile-time tripwire.
 *
 * This file has no runtime test and is not collected by the test runner: it is
 * read by `tsc`, and its only job is to fail the build when the *shape* of the
 * contract changes. A checklist in a document goes stale silently; a type
 * assertion does not -- adding, removing or renaming a field makes the `Equal`
 * below resolve to `false`, and `Expect<false>` is a compile error.
 *
 * Deliberately not asserted here: the meaning of a field, the behaviour behind a
 * callback, or anything a host decides. Those are review questions; this file
 * answers only "is the surface still the signed one?".
 *
 * To see it fail, delete one field from `PageProps` in `../types.ts` and run the
 * package typecheck; restore it and the typecheck is green again.
 */

import type { PageDefinition, PageProps, PageRequirement } from "../types.js";

/** True only when the two types are identical, not merely assignable either way. */
type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

/** Fails the build unless its argument is `true`. */
type Expect<T extends true> = T;

/** Every key `PageProps` exposes, spelled out in one place. */
type PagePropsKeys =
  "active" | "close" | "instanceId" | "openPage" | "params" | "setBadge" | "setTitle" | "visible";

type PropsExact = Expect<Equal<keyof PageProps, PagePropsKeys>>;

/** Every key `PageDefinition` accepts from a page. */
type PageDefinitionKeys =
  "allowMultiple" | "component" | "icon" | "id" | "instanceKey" | "requires" | "titleKey";

type DefinitionExact = Expect<Equal<keyof PageDefinition, PageDefinitionKeys>>;

/** The requirement vocabulary a host either satisfies or does not. */
type RequirementsExact = Expect<
  Equal<PageRequirement, "terminal" | "file-tree" | "dock-split" | "popout">
>;

/** The badge is one number or nothing: a host draws one indicator, not three. */
type BadgeArity = Expect<Equal<Parameters<PageProps["setBadge"]>, [count: number | null]>>;

/** `openPage` answers with the new instance's id, and takes params but no placement. */
type OpenPageArity = Expect<
  Equal<Parameters<PageProps["openPage"]>, [pageId: string, params?: Record<string, unknown>]>
>;

type OpenPageReturns = Expect<Equal<ReturnType<PageProps["openPage"]>, string>>;

/**
 * Keep the aliases reachable: `export type` makes each one part of the module's
 * surface, which is what stops an editor or a future refactor from deleting an
 * assertion as "unused".
 */
export type ContractTripwire =
  PropsExact | DefinitionExact | RequirementsExact | BadgeArity | OpenPageArity | OpenPageReturns;
