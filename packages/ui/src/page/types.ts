/**
 * The page contract: what a page is, what it is handed, and what it may ask for.
 *
 * This is the seam between "a page" and "the thing that mounts it". The module is
 * type-only so a renderer can depend on it without pulling a host, a dock or a
 * page implementation into the graph, and so a page author can read this file
 * alone to learn the whole contract.
 *
 * What is deliberately absent: anything about *where* a page is placed. A dock has
 * zones, edges, a minimum width and a pinned flag; a panel host has none of those.
 * A host extends `PageDefinition` with its own placement fields, so a page never
 * has to know which host is drawing it -- and a page that named a zone would be
 * describing a container it cannot see.
 */

import type { ComponentType } from "react";

import type { MessageKey } from "../i18n/index.js";
import type { IconName } from "../icons/index.js";

/**
 * What every page component receives.
 *
 * `P` is the page's own params shape. It is persisted in the host's layout
 * document and handed back on restore, which is why `params` is `Partial` on
 * purpose: a document written by an older or newer version may omit a key this
 * page needs or carry one it no longer knows, and a page has to render anyway
 * rather than crash on a missing field.
 */
export type PageProps<P extends object = Record<string, unknown>> = {
  /** The identity of this instance; it is the only id a page may use for itself. */
  readonly instanceId: string;
  /** Persisted params read back from the host's document; tolerate missing keys. */
  readonly params: Readonly<Partial<P>>;
  /** This instance is the front one in its container. */
  readonly active: boolean;
  /**
   * This instance is on screen: its container is neither hidden nor collapsed.
   *
   * Distinct from `active` because a page can be on screen without being in
   * front (two split panes are both visible, one is active). A page that pauses
   * expensive work should ask `visible`; a page that wants focus-like behaviour
   * should ask `active`.
   */
  readonly visible: boolean;
  /** Override the title the container shows for this instance. */
  setTitle(title: string): void;
  /**
   * Publish one indicator on this instance, or clear it with `null`.
   *
   * One number rather than one per concern: a host draws exactly one badge, so
   * handing it three counters (streaming, approvals, unread) published data it
   * could not render faithfully. The page folds its own state into one count.
   */
  setBadge(count: number | null): void;
  /**
   * Ask the host to show another page, and receive the new instance's id.
   *
   * Where it lands is the host's rule -- the same page opened from a rail and
   * from a link should not have to know whether that means "same group", "a new
   * panel" or "the main area".
   */
  openPage(pageId: string, params?: Record<string, unknown>): string;
  /** Ask the host to close this instance. Whether that is allowed is the host's call. */
  close(): void;
};

/**
 * A capability a host either has or does not.
 *
 * Availability, not a runtime switch: a host that cannot satisfy a requirement
 * does not register the page at all, so the page's entry points never appear and
 * no page has to render a disabled state for a capability its host lacks.
 */
export type PageRequirement = "terminal" | "file-tree" | "dock-split" | "popout";

/**
 * What a page declares at registration time.
 *
 * The fields are readonly because an entry is a contract, not mutable
 * configuration: a definition edited after registration would disagree with the
 * layout the host already built from it.
 */
export type PageDefinition<P extends object = Record<string, unknown>> = {
  /** Stable identity; the host's document persists this, never the title. */
  readonly id: string;
  /** Default title; a page may override it at runtime through `setTitle`. */
  readonly titleKey: MessageKey;
  /** A name from the icon layer's closed union, never a library export. */
  readonly icon: IconName;
  readonly component: ComponentType<PageProps<P>>;
  /** Whether this page may be open more than once. Defaults to true. */
  readonly allowMultiple?: boolean;
  /**
   * The instance key for a set of params, or `null` when those params cannot
   * identify one instance.
   *
   * A host uses the key to focus an instance that is already open instead of
   * opening a second copy. `null` therefore means "these params name no
   * instance", and a page that can return `null` also declares
   * `allowMultiple: false`, so the two statements cannot contradict each other.
   */
  readonly instanceKey?: (params: Partial<P>) => string | null;
  /** Host capabilities this page needs. Defaults to none. */
  readonly requires?: readonly PageRequirement[];
};

/**
 * What a host's own definition type adds to the shared one.
 *
 * The host passes it as the registry's type argument, so `get`/`list` return the
 * placement fields the host needs while a page still only ever sees
 * `PageDefinition`.
 */
export type PageExtension = object;

/**
 * The registry pages register into and the host reads pages from.
 *
 * Registration order is the order `list()` returns: a page picker that lists the
 * pages reads that order, so it is part of the behaviour rather than an accident
 * of `Map` iteration.
 *
 * `get`/`list` hand back the erased definition rather than the `P` that
 * `register` received: a lookup by id cannot know which params shape was
 * registered. The shape is still enforced where it matters -- at the page's own
 * definition site and inside its component -- and the host passes the persisted
 * params through untouched.
 */
export type PageRegistry<E extends object = object> = {
  /**
   * Register one page.
   *
   * The host's own fields are `Partial` here because the host may default them:
   * a page author supplies what the page is, and the host fills in how it is
   * placed. What a lookup returns is the completed entry.
   */
  register<P extends object>(definition: PageDefinition<P> & Partial<E>): void;
  get(id: string): (PageDefinition & E) | undefined;
  list(): readonly (PageDefinition & E)[];
  has(id: string): boolean;
};

/**
 * A host's own rules for its definition type.
 *
 * `fill` supplies the host's defaults so readers never repeat them, and `check`
 * runs after the fill so it can validate a field the host also defaults. Both
 * are optional so the shared registry is usable on its own.
 */
export type PageRegistryHooks<E extends object> = {
  readonly check?: (
    definition: PageDefinition & E,
    known: ReadonlyMap<string, PageDefinition & E>,
  ) => void;
  readonly fill?: (definition: PageDefinition & Partial<E>) => Partial<E>;
};
